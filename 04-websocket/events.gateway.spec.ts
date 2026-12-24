import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { INestApplication } from '@nestjs/common'
import { WsAdapter } from '@nestjs/platform-ws'
import { Test } from '@nestjs/testing'
import request from 'supertest'
import { WebSocket, type RawData } from 'ws'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { ExamEvent, ExamEventInput } from '@shared/events/exam-events'
import { EXAM_STATUS_CHANGED, ExamEventEmitter } from '@shared/events/exam-events'
import { AppModule } from './app.module'
import { EVENTS_PATH, EventsGateway } from './events.gateway'
import { PROTOCOL_ERROR, SUBSCRIBE, SUBSCRIBED, type ServerMessage } from './protocol'

// Porta de teste; não colide com a 3030 de produção — mesma convenção do spec
// do gRPC (3110 contra 3010) e do GraphQL (3120 contra 3020).
const PORT = 3130
const WS_URL = `ws://127.0.0.1:${PORT}${EVENTS_PATH}`
const HTTP_URL = `http://127.0.0.1:${PORT}`

// Exames do seed, escolhidos pelo paciente a que cada um pertence. O seed faz
// o índice do paciente ser `i % 20`, com `i` começando em 0, então EXM-00021 e
// EXM-00041 são do mesmo paciente de EXM-00001.
const OF_PATIENT_1 = ['EXM-00001', 'EXM-00021', 'EXM-00041', 'EXM-00061'] as const
const OF_PATIENT_2 = 'EXM-00002'
const OF_PATIENT_3 = 'EXM-00003'
const PATIENT_1 = 'PAT-0001'
const PATIENT_3 = 'PAT-0003'

/** A transição que os testes publicam direto no emissor.
 *
 *  `from`/`to` são literais e não saem do estado atual do repositório: o que
 *  se testa aqui é o ROTEAMENTO do evento até o cliente, e um evento montado a
 *  partir do estado corrente faria cada teste depender da ordem em que os
 *  outros rodaram. A legalidade da transição é assunto do nível 3 e está
 *  testada lá — e o caminho inteiro (PATCH -> emissor -> gateway -> cliente)
 *  tem o seu próprio teste, o primeiro deste arquivo. */
const transition = (examId: string): ExamEventInput => ({
  type: EXAM_STATUS_CHANGED,
  examId,
  from: 'requested',
  to: 'collected',
})

/** Caixa de entrada de um cliente: guarda tudo que chegou e entrega por
 *  índice, esperando pela mensagem se ela ainda não veio.
 *
 *  É o que substitui o `setTimeout` como mecanismo de espera. Um teste de
 *  WebSocket que espera "tempo suficiente" passa ou falha conforme a carga da
 *  máquina; este espera pelo evento, e a rede de segurança é o timeout do
 *  próprio vitest. Guardar TUDO (e não só a próxima mensagem) é o que permite
 *  afirmar que algo NÃO chegou: assere-se o índice em que a mensagem seguinte
 *  caiu. */
class Inbox {
  private readonly messages: ServerMessage[] = []
  private readonly waiting = new Map<number, (message: ServerMessage) => void>()

  constructor(socket: WebSocket) {
    socket.on('message', (raw: RawData) => {
      const message = JSON.parse(raw.toString()) as ServerMessage
      const index = this.messages.push(message) - 1
      const waiter = this.waiting.get(index)
      this.waiting.delete(index)
      waiter?.(message)
    })
  }

  get all(): ServerMessage[] {
    return [...this.messages]
  }

  get count(): number {
    return this.messages.length
  }

  at(index: number): Promise<ServerMessage> {
    const already = this.messages[index]
    if (already !== undefined) return Promise.resolve(already)
    return new Promise((resolve) => this.waiting.set(index, resolve))
  }
}

interface Client {
  socket: WebSocket
  inbox: Inbox
  /** Resolve quando o SERVIDOR viu a conexão fechar.
   *
   *  O `close` do cliente não serve para isso: ele é emitido quando o cliente
   *  recebe o close frame de volta, e o servidor só emite o dele depois de
   *  receber o FIN que o cliente manda em seguida. Asserir a contagem de
   *  listeners logo após o `close` do cliente é uma corrida — e seria
   *  exatamente o teste intermitente que este repositório não tem. */
  closedOnServer: Promise<void>
}

describe('WebSocket events gateway', () => {
  let app: INestApplication
  let events: ExamEventEmitter
  let gateway: EventsGateway
  const opened: Client[] = []

  // Um único servidor para o arquivo, como os specs do gRPC e do GraphQL: há
  // porta fixa envolvida, e abrir/fechar a 3130 uma vez por teste é fonte de
  // EADDRINUSE sem contrapartida. O preço é que o `ExamRepository` e o
  // `ExamEventEmitter` são compartilhados pelo describe inteiro — por isso
  // nenhuma asserção fixa um número de `sequence` literal: elas comparam com o
  // evento que o próprio `emit` devolveu.
  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile()
    app = moduleRef.createNestApplication()
    app.useWebSocketAdapter(new WsAdapter(app))
    // `listen` de verdade: o upgrade do WebSocket só existe num servidor HTTP
    // que está escutando. Um `init()` daria testes verdes sobre um gateway que
    // nunca aceitou uma conexão.
    await app.listen(PORT)

    // Do container, e não um `new`: estes são os MESMOS objetos que o gateway e
    // o controller receberam por injeção. Um emissor construído aqui ficaria
    // eternamente com zero eventos, e todos os testes negativos deste arquivo
    // passariam por acidente.
    events = moduleRef.get(ExamEventEmitter)
    gateway = moduleRef.get(EventsGateway)
  })

  afterEach(async () => {
    const toClose = [...opened]
    opened.length = 0
    await Promise.all(toClose.map(disconnect))

    // A versão deste arquivo inteiro do teste de vazamento: qualquer teste que
    // deixe para trás uma inscrição (de cliente ou de sonda) fica vermelho
    // aqui, e não três testes depois.
    expect(events.listenerCount).toBe(0)
    expect(gateway.subscriptionCount).toBe(0)
  })

  afterAll(async () => {
    await app.close()
  })

  async function connect(): Promise<Client> {
    // Registrado ANTES de abrir o socket, e por isso os testes conectam um
    // cliente de cada vez: `once` casa com a próxima conexão que o servidor
    // aceitar. O listener do Nest foi registrado antes deste (no boot), então o
    // `handleDisconnect` dele roda antes do `resolve` abaixo.
    const closedOnServer = new Promise<void>((resolve) => {
      gateway.server.once('connection', (socket: WebSocket) => {
        socket.once('close', () => resolve())
      })
    })

    const socket = new WebSocket(WS_URL)
    const inbox = new Inbox(socket)
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve())
      socket.once('error', reject)
    })

    const client: Client = { socket, inbox, closedOnServer }
    opened.push(client)
    return client
  }

  async function disconnect(client: Client): Promise<void> {
    client.socket.close()
    await client.closedOnServer
  }

  /** Manda `subscribe` e devolve a confirmação. O waiter é registrado antes do
   *  `send`, senão a resposta pode chegar antes de alguém esperar por ela. */
  function subscribe(client: Client, patientId?: string): Promise<ServerMessage> {
    const confirmation = client.inbox.at(client.inbox.count)
    client.socket.send(
      JSON.stringify(patientId === undefined ? { type: SUBSCRIBE } : { type: SUBSCRIBE, patientId }),
    )
    return confirmation
  }

  // O teste que prova que o caminho inteiro existe: PATCH no nível 3 ->
  // emissor -> gateway -> socket. Um suite verde não é prova de que o servidor
  // funciona (este repositório já teve 27 testes verdes com o servidor
  // respondendo 500 em tudo); este teste é a parte dessa prova que cabe num
  // spec.
  it('pushes an event produced by a real level 3 transition on the same server', async () => {
    const client = await connect()
    expect(await subscribe(client)).toEqual({ type: SUBSCRIBED })

    // Sonda no emissor, para comparar o que chegou ao cliente com o que foi
    // publicado — inclusive a `sequence`, que o PATCH não devolve.
    const published: ExamEvent[] = []
    const stopProbe = events.subscribe((event) => published.push(event))

    try {
      const response = await request(HTTP_URL)
        .patch(`/exams/${OF_PATIENT_1[0]}/status`)
        .send({ status: 'collected' })
      expect(response.status).toBe(200)
      expect(response.body.status).toBe('collected')

      const delivered = await client.inbox.at(1)

      // As duas asserções importam. A primeira fixa a FORMA do que vai no fio:
      // um gateway que mandasse o evento embrulhado em `{ event, data }`, que é
      // o formato que o adapter do Nest usa por padrão, fica vermelho aqui.
      expect(delivered).toEqual({
        type: EXAM_STATUS_CHANGED,
        examId: OF_PATIENT_1[0],
        from: 'requested',
        to: 'collected',
        sequence: published[0].sequence,
      })
      // A segunda fixa que é o MESMO evento, e não um parecido.
      expect(delivered).toEqual(published[0])
      expect(published).toHaveLength(1)
    } finally {
      stopProbe()
    }
  })

  it('keeps a client filtered by patient from seeing another patient events', async () => {
    const filtered = await connect()
    const unfiltered = await connect()
    expect(await subscribe(filtered, PATIENT_1)).toEqual({
      type: SUBSCRIBED,
      patientId: PATIENT_1,
    })
    expect(await subscribe(unfiltered)).toEqual({ type: SUBSCRIBED })

    const mine = events.emit(transition(OF_PATIENT_1[1]))
    const other = events.emit(transition(OF_PATIENT_2))
    const mineAgain = events.emit(transition(OF_PATIENT_1[2]))

    // O TERCEIRO evento é o que prova a ausência do segundo, sem esperar por
    // tempo nenhum: se o filtro não existisse, o que estaria no índice 2 do
    // cliente filtrado seria o evento do outro paciente.
    expect(await filtered.inbox.at(2)).toEqual(mineAgain)
    expect(filtered.inbox.all).toEqual([{ type: SUBSCRIBED, patientId: PATIENT_1 }, mine, mineAgain])

    // E o cliente sem filtro recebe os três, inclusive os dois que o outro
    // recebeu: o filtro é por cliente, não um descarte global.
    expect(await unfiltered.inbox.at(3)).toEqual(mineAgain)
    expect(unfiltered.inbox.all).toEqual([{ type: SUBSCRIBED }, mine, other, mineAgain])
  })

  // Não é um defeito a consertar: é a propriedade do estilo, e metade da
  // ressalva que o README vai carregar. Quem não estava conectado não recebe, e
  // nada no servidor guarda o que ele perdeu.
  it('does not deliver an event emitted before the client connected', async () => {
    const missed = events.emit(transition(OF_PATIENT_1[3]))

    const client = await connect()
    expect(await subscribe(client)).toEqual({ type: SUBSCRIBED })

    const afterwards = events.emit(transition(OF_PATIENT_2))

    expect(await client.inbox.at(1)).toEqual(afterwards)
    expect(client.inbox.all).toEqual([{ type: SUBSCRIBED }, afterwards])

    // A `sequence` é o que torna a perda VISÍVEL para o cliente: ele recebe a
    // de número n+1 sem nunca ter visto a de número n, e é com isso que um
    // cliente que reconectou descobre que perdeu alguma coisa. Sem esta
    // asserção, o teste passaria igual se `missed` nunca tivesse sido emitido.
    expect(afterwards.sequence).toBe(missed.sequence + 1)
  })

  // O defeito mais comum desta classe de código: um listener por conexão que
  // ninguém cancela. Nada quebra, nada aparece no log, e o servidor fica um
  // pouco mais lento a cada reconexão.
  it('cancels the subscription on disconnect, over repeated connection cycles', async () => {
    const before = events.listenerCount

    for (let cycle = 0; cycle < 5; cycle += 1) {
      const client = await connect()
      await subscribe(client)

      // Sem este par de asserções o teste passaria com um gateway que nunca se
      // inscreve em nada — o jeito mais fácil de ter contagem estável.
      expect(events.listenerCount).toBe(before + 1)
      expect(gateway.subscriptionCount).toBe(1)

      await disconnect(client)

      expect(events.listenerCount).toBe(before)
      expect(gateway.subscriptionCount).toBe(0)
    }
  })

  it('answers a malformed message with an error and keeps the connection usable', async () => {
    const client = await connect()

    // Cada entrada é uma forma diferente de estar errado, com a recusa que lhe
    // corresponde. A razão é asserida junto: um gateway que recusasse tudo com
    // a mesma mensagem passaria num teste que só conferisse `type: 'error'`.
    const malformed: ReadonlyArray<readonly [string, string]> = [
      ['not json at all', 'message is not valid JSON'],
      ['[]', 'message is not a JSON object'],
      ['null', 'message is not a JSON object'],
      ['42', 'message is not a JSON object'],
      ['{}', 'unknown message type: undefined'],
      ['{"type":"unsubscribe"}', 'unknown message type: unsubscribe'],
      ['{"type":"subscribe","patientId":7}', 'patientId must be a non-empty string, got: number'],
      ['{"type":"subscribe","patientId":null}', 'patientId must be a non-empty string, got: null'],
      ['{"type":"subscribe","patientId":""}', 'patientId must be a non-empty string, got: '],
    ]

    for (const [index, [message, reason]] of malformed.entries()) {
      const reply = client.inbox.at(index)
      client.socket.send(message)
      expect(await reply).toEqual({ type: PROTOCOL_ERROR, reason })
    }

    // A conexão continua a MESMA e continua servindo: recusar a mensagem não é
    // recusar o cliente.
    expect(client.socket.readyState).toBe(WebSocket.OPEN)
    expect(await subscribe(client)).toEqual({ type: SUBSCRIBED })
    const event = events.emit(transition(OF_PATIENT_3))
    expect(await client.inbox.at(malformed.length + 1)).toEqual(event)

    // E nenhuma recusa deixou inscrição pendurada: existe só a que o
    // `subscribe` acima criou.
    expect(gateway.subscriptionCount).toBe(1)
    expect(events.listenerCount).toBe(1)

    // O servidor também continua de pé para quem chegar depois.
    const later = await connect()
    expect(await subscribe(later)).toEqual({ type: SUBSCRIBED })
  })

  it('replaces the subscription when the client subscribes again, instead of stacking it', async () => {
    const client = await connect()

    expect(await subscribe(client)).toEqual({ type: SUBSCRIBED })
    expect(events.listenerCount).toBe(1)

    expect(await subscribe(client, PATIENT_3)).toEqual({ type: SUBSCRIBED, patientId: PATIENT_3 })
    // A segunda inscrição SUBSTITUI. Com duas, o cliente receberia cada evento
    // duas vezes e o emissor ficaria com um listener a mais por mensagem
    // recebida — o mesmo vazamento do disconnect, por outra porta.
    expect(events.listenerCount).toBe(1)
    expect(gateway.subscriptionCount).toBe(1)

    const filteredOut = events.emit(transition(OF_PATIENT_1[0]))
    const mine = events.emit(transition(OF_PATIENT_3))

    expect(await client.inbox.at(2)).toEqual(mine)
    expect(client.inbox.all).toEqual([
      { type: SUBSCRIBED },
      { type: SUBSCRIBED, patientId: PATIENT_3 },
      mine,
    ])
    // O evento do paciente antigo foi emitido de verdade — e não chegou.
    expect(mine.sequence).toBe(filteredOut.sequence + 1)
  })
})

describe('04-websocket determinism', () => {
  // `setTimeout`/`setInterval` entram na lista junto com o relógio: no código
  // porque o gateway não tem nada a agendar, e nos testes porque esperar por
  // tempo é o que transforma um teste de WebSocket em teste intermitente. A
  // rede de segurança é o timeout do vitest, que não precisa ser escrito.
  const FORBIDDEN = [
    /Date\.now/,
    /new Date\(/,
    /Date\.parse/,
    /Math\.random/,
    /setTimeout\(/,
    /setInterval\(/,
    // Acrescentados depois de uma revisao apontar que a rede tinha furo: estes
    // tres nao estavam cobertos e sao exatamente os que alguem alcanca ao
    // querer "so medir o tempo direito".
    /performance\.now/,
    /process\.hrtime/,
  ]

  const SOURCES = [
    'protocol.ts',
    'events.gateway.ts',
    'app.module.ts',
    'main.ts',
    'events.gateway.spec.ts',
  ]

  it('has no clock, no randomness and no timed waiting in any source of 04-websocket', () => {
    const files = readdirSync(__dirname).filter((name) => name.endsWith('.ts'))

    // Sem isto, apagar os arquivos faria o teste passar com a lista vazia — o
    // modo de falha que já produziu guardas verdes neste repositório.
    for (const name of SOURCES) expect(files).toContain(name)

    const offenders = files.flatMap((name) => {
      const source = readFileSync(join(__dirname, name), 'utf8')
      return FORBIDDEN.filter((pattern) => pattern.test(source)).map(
        (pattern) => `${name} matches /${pattern.source}/`,
      )
    })

    expect(offenders).toEqual([])
  })
})
