import type { INestApplication } from '@nestjs/common'
import { WsAdapter } from '@nestjs/platform-ws'
import { Test } from '@nestjs/testing'
import request from 'supertest'
import { readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { WebSocket, type RawData } from 'ws'
import type { Exam, ExamStatus } from '@shared/domain'
import { EXAM_STATUSES } from '@shared/domain'
import type { ExamEvent } from '@shared/events/exam-events'
import type { ExamFilter } from '@shared/repositories'
import { ExamRepository } from '@shared/repositories'
import { TRANSITIONS, type ExamWithLinks } from '../../01-rest/nivel-3/hateoas'
import { AppModule } from '../../04-websocket/app.module'
import { EVENTS_PATH } from '../../04-websocket/events.gateway'
import {
  PROTOCOL_ERROR,
  SUBSCRIBE,
  SUBSCRIBED,
  type ServerMessage,
} from '../../04-websocket/protocol'

// ---------------------------------------------------------------------------
// O MODELO DE TEMPO — leia isto antes de qualquer número
//
// Não existe relógio nesta medição: nenhuma leitura de `Date`, nenhum
// temporizador — nem como mecanismo de espera, nem como régua. O plano (seção
// "O problema do tempo") proíbe os dois usos, e `measure.spec.ts` varre este
// diretório inteiro recusando qualquer um deles. Os nomes proibidos não são
// citados aqui justamente porque a varredura é textual e inclui este arquivo.
//
// A unidade é o CICLO, e um ciclo tem duas fases, nesta ordem:
//
//   fase A — os clientes de polling que estão de vez neste ciclo perguntam
//            `GET /exams/:id`;
//   fase B — o mundo muda: se há uma transição agendada para este ciclo, ela
//            é aplicada por `PATCH /exams/:id/status`, o que emite o evento,
//            o que entrega a mensagem aos clientes conectados.
//
// A ORDEM DAS FASES É A ÚNICA SUPOSIÇÃO DO MODELO, e ela não é neutra: ela
// coloca a mudança imediatamente DEPOIS da pergunta daquele ciclo. É o que
// faz o melhor caso do polling ser UM ciclo de atraso, nunca zero. A ordem
// inversa daria atraso zero para um cliente de intervalo 1 — mas isso seria
// a coincidência de ter perguntado no instante certo, não uma propriedade do
// estilo. O `phaseSweep` mede o custo dessa escolha variando o deslocamento
// do cliente dentro do intervalo, em vez de argumentar sobre ele.
//
// "Atraso zero" do push também não é uma afirmação sobre tempo. Quer dizer:
// a descoberta não foi agendada pelo cliente. O evento sai dentro do próprio
// `PATCH` e chega antes de o ciclo terminar — nenhuma pergunta foi feita e
// nenhum ciclo de polling foi gasto. Quanto isso custa em MILISSEGUNDOS esta
// medição não responde, e não finge responder: isso é o benchmark de k6.
// ---------------------------------------------------------------------------

/** O exame medido. Precisa começar no PRIMEIRO estado da máquina de estados,
 *  senão a sequência de transições medida é um pedaço do ciclo de vida e não
 *  o ciclo de vida. `EXM-00001` é `requested` no seed (o seed faz
 *  `EXAM_STATUSES[i % 4]`, com `i` começando em 0) e pertence a `PAT-0001`.
 *
 *  O status inicial NÃO é constante aqui: ele é lido do servidor antes da
 *  medição começar, e é dele que a sequência de transições é derivada. Uma
 *  cópia escrita à mão seria mais uma coisa que um leitor teria de acreditar. */
const TARGET_EXAM_ID = 'EXM-00001'

/** O comprimento da linha do tempo, em ciclos.
 *
 *  24 não é um número redondo escolhido por gosto: é múltiplo de TODOS os
 *  intervalos varridos (1, 2, 3, 4, 6, 8 e 12), então cada cliente faz
 *  exatamente `CYCLES / intervalo` perguntas e a varredura é comparável sem
 *  sobra. `assertIntervalsDivideTheTimeline` recusa a medição se alguém
 *  acrescentar um intervalo que não divide. */
const CYCLES = 24

/** Em que ciclo a primeira transição acontece, e de quantos em quantos ciclos
 *  as seguintes vêm. O par é o que define a "taxa de mudança" contra a qual a
 *  taxa de polling é comparada — e é a outra metade do parâmetro livre: o que
 *  importa é a RAZÃO entre intervalo de polling e intervalo entre mudanças,
 *  não o intervalo sozinho. */
const FIRST_TRANSITION_CYCLE = 1
const CYCLES_BETWEEN_TRANSITIONS = 4

/** Os intervalos de polling varridos. O parâmetro livre deste benchmark é o
 *  intervalo, e quem escolhe o intervalo escolhe o resultado — por isso a
 *  varredura inteira é publicada, e não um ponto. */
const POLL_INTERVALS = [1, 2, 3, 4, 6, 8, 12] as const

/** O intervalo da manchete: 1, o polling MAIS RÁPIDO que este modelo permite.
 *
 *  A escolha é deliberadamente a mais favorável ao polling. Qualquer intervalo
 *  maior melhoraria a comparação para o push, e a conclusão ficaria devendo a
 *  pergunta "e se ele perguntasse mais vezes?". No intervalo 1 essa pergunta
 *  não tem para onde ir. */
const HEADLINE_INTERVAL = 1

/** O intervalo em que a varredura de fase roda. Precisa ser > 1: com
 *  intervalo 1 não existe liberdade de fase (todo ciclo é ciclo de pergunta) e
 *  o atraso é sempre exatamente 1. */
const PHASE_SWEEP_INTERVAL = 4

/** O tipo de mensagem que o aparato de medição usa como barreira. NÃO é do
 *  protocolo: o gateway a recusa com `error` e não toca na inscrição. Ver
 *  `PushClient.receive` para por que uma barreira existe. */
const BARRIER_TYPE = 'barrier'

/** Quantos clientes a parte (c) do plano compara. */
const CLIENT_COUNTS = [1, 5, 10] as const
const MAX_CLIENTS = CLIENT_COUNTS[CLIENT_COUNTS.length - 1]

// ---------------------------------------------------------------------------
// A sequência de transições — a FONTE ÚNICA dos dois lados
// ---------------------------------------------------------------------------

export interface ScheduledTransition {
  /** 1, 2, 3… Posição na sequência, para que um atraso por transição possa ser
   *  publicado sem depender da ordem do array. */
  index: number
  /** Em que ciclo ela é aplicada (fase B). */
  cycle: number
  from: ExamStatus
  to: ExamStatus
}

/** Caminha `TRANSITIONS` a partir de um status e devolve o ciclo de vida
 *  inteiro até o estado terminal.
 *
 *  `TRANSITIONS` (de `01-rest/nivel-3/hateoas.ts`) é a fonte única de quais
 *  mudanças de status são legais — o WebSocket não declara a sua cópia, e esta
 *  medição também não. Se alguém acrescentar um status ao domínio, a sequência
 *  medida cresce sozinha e os pinos do spec ficam vermelhos, que é o
 *  comportamento certo: o número publicado mudou.
 *
 *  Lança se um status se repetir. Não é paranoia: a medição identifica QUAL
 *  transição um cliente de polling descobriu pelo status que ele enxergou, e
 *  isso só é sem ambiguidade enquanto nenhum status aparecer duas vezes no
 *  caminho. Um ciclo em `TRANSITIONS` quebraria essa identificação em
 *  silêncio. */
export function transitionPath(from: ExamStatus): ExamStatus[] {
  const path: ExamStatus[] = []
  const seen = new Set<ExamStatus>([from])
  let current = from

  // Limite estrutural: um caminho sem repetição não pode ser mais longo que o
  // número de status que existem.
  for (let step = 0; step < EXAM_STATUSES.length; step += 1) {
    const allowed = TRANSITIONS[current]
    if (allowed.length === 0) return path

    // A primeira transição legal. Hoje `TRANSITIONS` tem no máximo uma por
    // status, e a asserção abaixo é o que impede esta função de escolher um
    // ramo em silêncio se isso deixar de ser verdade.
    if (allowed.length > 1) {
      throw new Error(
        `status ${current} has ${allowed.length} legal transitions: the measured sequence would be a choice, not the lifecycle`,
      )
    }

    const next = allowed[0].next
    if (seen.has(next)) {
      throw new Error(`TRANSITIONS cycles back to ${next}: the status no longer identifies a transition`)
    }
    seen.add(next)
    path.push(next)
    current = next
  }

  throw new Error(`transition path from ${from} did not reach a terminal status`)
}

/** Põe o caminho na linha do tempo. Um agendamento, não uma lista escrita à
 *  mão: os ciclos saem de `FIRST_TRANSITION_CYCLE` e
 *  `CYCLES_BETWEEN_TRANSITIONS`, que são os parâmetros declarados acima. */
export function transitionSchedule(from: ExamStatus): ScheduledTransition[] {
  const path = transitionPath(from)
  const schedule = path.map((to, position) => ({
    index: position + 1,
    cycle: FIRST_TRANSITION_CYCLE + position * CYCLES_BETWEEN_TRANSITIONS,
    from: position === 0 ? from : path[position - 1],
    to,
  }))

  const last = schedule[schedule.length - 1]
  if (last === undefined) {
    throw new Error(`exam ${TARGET_EXAM_ID} starts at a terminal status: there is nothing to discover`)
  }
  // Sem esta conferência, um cliente lento poderia nunca ver a última
  // transição por falta de linha do tempo, e o relatório publicaria um
  // "nunca descobriu" que é artefato do benchmark e não do estilo.
  const slowest = POLL_INTERVALS[POLL_INTERVALS.length - 1]
  if (last.cycle + slowest >= CYCLES) {
    throw new Error(
      `the timeline of ${CYCLES} cycles ends before a client polling every ${slowest} cycles could discover the transition applied at cycle ${last.cycle}`,
    )
  }

  return schedule
}

/** Cada intervalo varrido precisa dividir a linha do tempo, senão o último
 *  ciclo de um cliente cai fora dela e a contagem de requisições deixa de ser
 *  `CYCLES / intervalo` — a varredura passaria a comparar clientes que
 *  perguntaram números diferentes de vezes por motivo de borda. */
export function assertIntervalsDivideTheTimeline(
  cycles: number,
  intervals: readonly number[],
): void {
  const ragged = intervals.filter((interval) => cycles % interval !== 0)
  if (ragged.length > 0) {
    throw new Error(
      `poll intervals ${ragged.join(', ')} do not divide the ${cycles}-cycle timeline: the sweep rows would not be comparable`,
    )
  }
}

// ---------------------------------------------------------------------------
// As guardas. Exportadas porque uma guarda que ninguém consegue testar é uma
// convenção com nome de função — a mesma disciplina de `assertSameComposedView`
// em `benchmark/roundtrips/measure.ts`.
// ---------------------------------------------------------------------------

export const describeTransition = (transition: { from: ExamStatus; to: ExamStatus }): string =>
  `${transition.from}->${transition.to}`

/** A guarda central: os dois lados exercitaram a MESMA sequência.
 *
 *  Aqui ela é mais forte que a do benchmark de idas e voltas, e de graça: as
 *  duas medições rodam no MESMO processo, sobre o mesmo repositório e os
 *  mesmos `PATCH`. A porta 3030 serve o gateway e a superfície REST do nível 3
 *  (ver `04-websocket/app.module.ts`), então não existem "duas execuções" para
 *  divergirem. O que esta guarda confere é que cada lado OBSERVOU o que foi
 *  aplicado — um gateway que perdesse um evento, ou um `PATCH` recusado em
 *  silêncio, continuariam produzindo números plausíveis sem ela.
 *
 *  Compara strings `from->to#sequence`: a `sequence` entra porque é ela que
 *  distingue "recebeu os três eventos" de "recebeu três eventos". */
export function assertSameTransitions(side: string, expected: string[], observed: string[]): void {
  if (expected.length !== observed.length) {
    throw new Error(
      `transition mismatch on ${side}: expected ${expected.length} transitions and saw ${observed.length} ([${observed.join(', ')}])`,
    )
  }
  for (const [index, value] of expected.entries()) {
    if (observed[index] !== value) {
      throw new Error(
        `transition mismatch on ${side} at position ${index}: expected ${value} and saw ${observed[index]}`,
      )
    }
  }
}

/** O lado do polling NÃO pode ser comparado por igualdade, e esse é o achado:
 *  um cliente que pergunta mais devagar que o mundo muda não chega atrasado —
 *  ele simplesmente NÃO VÊ os estados intermediários. O que ele enxerga é uma
 *  SUBSEQUÊNCIA dos estados por que o exame passou.
 *
 *  Então a guarda é de subsequência, e ela ainda tem dentes: um cliente que
 *  reportasse um estado fora de ordem, ou um estado por que o exame nunca
 *  passou, derruba a medição. */
export function assertObservedStatusesAreASubsequence(
  states: ExamStatus[],
  observed: ExamStatus[],
): void {
  let cursor = 0
  for (const status of observed) {
    const found = states.indexOf(status, cursor)
    if (found === -1) {
      throw new Error(
        `polling observed ${status} out of order or outside the lifecycle [${states.join(', ')}]: the two sides did not see the same run`,
      )
    }
    cursor = found + 1
  }
}

/** A linha do tempo precisa terminar com todo mundo no estado final. Um
 *  cliente que acaba a medição sem ter chegado lá significa que a linha do
 *  tempo é curta demais para o intervalo dele — e o relatório publicaria um
 *  "transição não descoberta" que é limitação do benchmark, não do polling. */
export function assertReachedTheFinalState(
  clientId: string,
  finalStatus: ExamStatus,
  observed: ExamStatus[],
): void {
  const last = observed[observed.length - 1]
  if (last !== finalStatus) {
    throw new Error(
      `polling client ${clientId} ended at ${String(last)} instead of ${finalStatus}: it did not watch the run that was applied, or the timeline is too short for its interval`,
    )
  }
}

// ---------------------------------------------------------------------------
// Contagem de leituras do repositório
// ---------------------------------------------------------------------------

/** Conta leituras do `ExamRepository`, e só leituras — como o contador do
 *  benchmark de idas e voltas, e pelo mesmo motivo: instrumentar `patch` daria
 *  a impressão de uma cobertura que não existe.
 *
 *  É um contador próprio, e não o `RepositoryCallCounter` de
 *  `benchmark/roundtrips/`, por duas razões concretas: importar aquele arquivo
 *  arrastaria o módulo do GraphQL inteiro (Apollo, DataLoader) para dentro
 *  desta medição, e o que se precisa aqui não é `byMethod` — é atribuir cada
 *  leitura à FASE do ciclo em que ela aconteceu, que é o que `take()` faz. */
export class ExamReadCounter {
  private count = 0

  record(): void {
    this.count += 1
  }

  /** Devolve o que foi contado desde a última chamada e zera. É assim que a
   *  fase A (perguntas) e a fase B (transição e entrega) ficam separadas sem
   *  que o repositório saiba que fases existem. */
  take(): number {
    const taken = this.count
    this.count = 0
    return taken
  }
}

/** Wrapper por herança e não por composição, pela mesma razão de tipo do
 *  benchmark de idas e voltas: `ExamRepository` tem campos privados, então um
 *  objeto que só reimplemente os métodos públicos não é atribuível ao token de
 *  injeção. `super` faz todo o trabalho. */
export class CountingExamRepository extends ExamRepository {
  constructor(private readonly counter: ExamReadCounter) {
    super()
  }

  override get(id: string): Exam | undefined {
    this.counter.record()
    return super.get(id)
  }

  override list(filter: ExamFilter = {}): Exam[] {
    this.counter.record()
    return super.list(filter)
  }
}

// ---------------------------------------------------------------------------
// Forma do relatório
// ---------------------------------------------------------------------------

export interface PollObservation {
  cycle: number
  status: ExamStatus
  bytes: number
  /** O MESMO corpo re-serializado sem `_links`, que é a forma que o nível 2
   *  emitiria. Separa "o que o polling custa" de "o que o HATEOAS custa" — o
   *  ponto de entrada da porta 3030 serve o nível 3, e sem esta coluna o
   *  número publicado atribuiria ao polling uma conta que é de outro achado,
   *  já medido em `benchmark/payload/`. */
  bytesWithoutLinks: number
}

export interface PollingOutcome {
  /** Requisições `GET /exams/:id` efetivamente executadas. */
  requests: number
  /** A primeira pergunta, que estabelece a linha de base. Ela não revela
   *  mudança nenhuma (não havia nada antes dela), mas também não é
   *  desperdício: é como o cliente descobre onde o exame está. Fica contada à
   *  parte para que `requestsWithNothingNew` não a absorva e infle a taxa de
   *  desperdício em uma unidade. */
  baselineRequests: number
  requestsThatRevealedAChange: number
  requestsWithNothingNew: number
  wastedRequestShare: number
  bytes: number
  /** Os estados que este cliente chegou a enxergar, em ordem. Para um cliente
   *  lento, é uma subsequência própria do ciclo de vida. */
  observedStatuses: ExamStatus[]
  /** Um por transição, na ordem da sequência. `null` = este cliente nunca viu
   *  o estado que essa transição produziu, porque a seguinte chegou antes da
   *  próxima pergunta dele. */
  delayCycles: (number | null)[]
  transitionsObserved: number
  transitionsMissed: number
}

export interface PushOutcome {
  connections: number
  messages: number
  /** Só os eventos. O `subscribe` do cliente e a confirmação `subscribed` do
   *  servidor ficam separados para que nenhuma das duas contas seja uma
   *  escolha escondida. */
  eventBytes: number
  subscribeBytes: number
  subscribedBytes: number
  totalBytes: number
  delayCycles: number[]
  transitionsObserved: number
  transitionsMissed: number
}

export interface IntervalSweepRow {
  pollIntervalCycles: number
  requests: number
  requestsThatRevealedAChange: number
  requestsWithNothingNew: number
  wastedRequestShare: number
  bytes: number
  delayCycles: (number | null)[]
  transitionsObserved: number
  transitionsMissed: number
}

export interface PhaseSweepRow {
  offsetCycles: number
  requests: number
  delayCycles: (number | null)[]
}

export interface ClientSweepRow {
  clients: number
  pollingRequests: number
  pollingBytes: number
  pollingRepositoryReads: number
  pushMessages: number
  pushBytes: number
  pushRepositoryReads: number
  requestRatio: number
  byteRatio: number
}

export interface NotificationReport {
  scenario: {
    note: string
    examId: string
    patientId: string
    initialStatus: ExamStatus
    finalStatus: ExamStatus
    cycles: number
    firstTransitionCycle: number
    cyclesBetweenTransitions: number
    transitions: ScheduledTransition[]
  }
  sameTransitionsGuard: {
    note: string
    derivedFromTransitionsTable: string[]
    appliedByPatch: string[]
    observedByPush: string[]
    observedByPolling: ExamStatus[]
    pushMatches: boolean
    pollingIsASubsequence: boolean
  }
  headline: {
    note: string
    pollIntervalCycles: number
    clients: number
    polling: PollingOutcome
    push: PushOutcome
    requestRatio: number
    byteRatio: number
  }
  intervalSweep: {
    note: string
    rows: IntervalSweepRow[]
    push: { messages: number; bytes: number; delayCycles: number[]; transitionsMissed: number }
  }
  phaseSweep: {
    note: string
    pollIntervalCycles: number
    rows: PhaseSweepRow[]
    minDelayCycles: number
    maxDelayCycles: number
    meanDelayCycles: number
  }
  clientSweep: {
    note: string
    rows: ClientSweepRow[]
  }
  repositoryReads: {
    note: string
    pollingReadsPerRequest: number
    /** Medido numa execucao SEM CLIENTE NENHUM: o que o `PATCH` le por si so.
     *  Antes era derivado por uma subtracao que se cancelava, e publicava
     *  `transitions.length` como se fosse medida. */
    transitionReads: number
    transitionReadsPerTransition: number
    pushDeliveryReadsUnfiltered: number
    filterCost: {
      note: string
      clients: number
      events: number
      filteredDeliveryReads: number
      unfilteredDeliveryReads: number
      readsPerEventPerFilteredClient: number
    }
  }
  bytes: {
    note: string
    pollBodyBytesByStatus: Record<string, number>
    pollBodyBytesByStatusWithoutLinks: Record<string, number>
    /** Os mesmos bytes da manchete, com as 24 respostas projetadas sem
     *  `_links`. É o piso do polling sob o nível 2 — e o que separa o custo do
     *  polling do custo do HATEOAS, que já tem a sua própria medição. */
    headlinePollBytes: number
    headlinePollBytesWithoutLinks: number
    hateoasOverheadBytes: number
    headlineByteRatioWithoutLinks: number
    eventBytesByTransition: number[]
    subscribeBytes: number
    subscribedBytes: number
    /** O que o APARATO custou, separado de tudo que é atribuído ao push. Um
     *  benchmark que escondesse isto dentro dos bytes do push estaria medindo
     *  a própria régua. */
    measurementApparatus: {
      note: string
      barriersPerClient: number
      barrierBytesSentPerClient: number
      barrierBytesReceivedPerClient: number
    }
  }
  connectionCost: {
    note: string
    pollingHttpExchanges: number
    pushHttpExchanges: number
    transitionRequests: number
    pinnedByTest: string[]
    notPinned: string[]
  }
  environment: {
    node: string
    ws: string
    nestjsWebsockets: string
  }
}

// ---------------------------------------------------------------------------
// Infraestrutura da medição
// ---------------------------------------------------------------------------

const ROOT = join(__dirname, '..', '..')

function installedVersion(packageName: string): string {
  const packageJsonPath = join(ROOT, 'node_modules', ...packageName.split('/'), 'package.json')
  const pkg = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as { version: string }
  return pkg.version
}

const round4 = (value: number): number => Number(value.toFixed(4))

const byteLength = (value: string): number => Buffer.byteLength(value, 'utf8')

interface Booted {
  app: INestApplication
  httpUrl: string
  wsUrl: string
  counter: ExamReadCounter
}

/** Sobe o ponto de entrada da porta 3030 em processo, com o `ExamRepository`
 *  trocado pelo que conta leituras.
 *
 *  É o MESMO `AppModule` que `yarn start:websocket` sobe, com `WsAdapter` e
 *  `listen` de verdade — o upgrade do WebSocket só existe num servidor HTTP
 *  que está escutando, e um `init()` daria uma medição sobre um gateway que
 *  nunca aceitou conexão. `listen(0)` e não a 3030: o benchmark pode rodar ao
 *  lado dos testes e de um servidor de desenvolvimento. */
async function boot(): Promise<Booted> {
  const counter = new ExamReadCounter()
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(ExamRepository)
    .useValue(new CountingExamRepository(counter))
    .compile()

  // `logger: false`: a saída de `yarn benchmark:notification` é o JSON medido,
  // não o banner do Nest subindo.
  const app = moduleRef.createNestApplication({ logger: false })
  app.useWebSocketAdapter(new WsAdapter(app))
  await app.listen(0)
  const { port } = app.getHttpServer().address() as AddressInfo

  return {
    app,
    counter,
    httpUrl: `http://127.0.0.1:${port}`,
    wsUrl: `ws://127.0.0.1:${port}${EVENTS_PATH}`,
  }
}

/** A caixa de entrada de um socket: guarda tudo que chegou e entrega por
 *  índice, esperando se ainda não veio.
 *
 *  É o que substitui `setTimeout` como mecanismo de espera, e é o mesmo
 *  padrão do spec do gateway. Esperar "tempo suficiente" faria o número
 *  medido depender da carga da máquina. */
class MessageQueue {
  private readonly received: string[] = []
  private readonly waiting = new Map<number, (raw: string) => void>()

  constructor(socket: WebSocket) {
    socket.on('message', (raw: RawData) => {
      const text = raw.toString()
      const index = this.received.push(text) - 1
      const waiter = this.waiting.get(index)
      this.waiting.delete(index)
      waiter?.(text)
    })
  }

  at(index: number): Promise<string> {
    const already = this.received[index]
    if (already !== undefined) return Promise.resolve(already)
    return new Promise((resolve) => this.waiting.set(index, resolve))
  }
}

/** Um cliente de push: uma conexão, uma inscrição, N eventos. */
class PushClient {
  readonly events: ExamEvent[] = []
  readonly eventBytes: number[] = []
  readonly discoveryCycles: number[] = []
  subscribeBytes = 0
  subscribedBytes = 0
  barriers = 0
  barrierBytesSent = 0
  barrierBytesReceived = 0
  /** Primeira mensagem ainda não consumida. O índice 0 é a confirmação da
   *  inscrição, gasta no `connect`. */
  private cursor = 1

  private constructor(
    readonly id: string,
    private readonly socket: WebSocket,
    private readonly queue: MessageQueue,
  ) {}

  static async connect(url: string, id: string, patientId?: string): Promise<PushClient> {
    const socket = new WebSocket(url)
    const queue = new MessageQueue(socket)
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve())
      socket.once('error', reject)
    })

    const client = new PushClient(id, socket, queue)

    // O waiter é registrado ANTES do `send`: a confirmação pode chegar antes
    // de alguém esperar por ela.
    const confirmation = queue.at(0)
    const payload = JSON.stringify(
      patientId === undefined ? { type: SUBSCRIBE } : { type: SUBSCRIBE, patientId },
    )
    client.subscribeBytes = byteLength(payload)
    socket.send(payload)

    const raw = await confirmation
    client.subscribedBytes = byteLength(raw)
    const message = JSON.parse(raw) as ServerMessage
    if (message.type !== SUBSCRIBED) {
      throw new Error(`push client ${id} expected ${SUBSCRIBED} and got ${message.type}`)
    }
    return client
  }

  /** Espera, dentro da fase B do ciclo em que a transição foi aplicada, o
   *  evento OU a resposta de uma barreira — o que chegar primeiro.
   *
   *  POR QUE EXISTE UMA BARREIRA. Esperar pelo evento e mais nada é o óbvio,
   *  e é errado: se o gateway deixar de empurrar, o benchmark não falha, ele
   *  PENDURA. Uma guarda que não chega a rodar porque o processo travou não é
   *  guarda nenhuma, e um CI pendurado é pior que um CI vermelho. Foi
   *  verificado com uma mutação que descarta um evento no gateway.
   *
   *  COMO ELA FUNCIONA SEM RELÓGIO. A ordem das mensagens numa conexão
   *  WebSocket é garantida, então tudo que o servidor empurrou ANTES de
   *  responder à barreira chega antes da resposta dela. Se o que chega no
   *  lugar do evento é a resposta da barreira, o evento não foi entregue
   *  naquele ciclo — e a guarda tem o que recusar.
   *
   *  POR QUE A BARREIRA É UMA MENSAGEM RECUSADA. `{"type":"barrier"}` não é
   *  do protocolo: o gateway responde com `error` e NÃO TOCA na inscrição. A
   *  alternativa (reinscrever-se) também daria uma resposta, mas cancelaria e
   *  recriaria o listener a cada transição — um aparato que muda o objeto
   *  medido não é aparato, é efeito colateral que por acaso devolve número.
   *
   *  Os bytes da barreira são aparato e ficam fora de toda conta publicada do
   *  push; eles aparecem à parte, em `bytes.measurementApparatus`. */
  async receive(cycle: number): Promise<void> {
    const next = this.queue.at(this.cursor)
    const payload = JSON.stringify({ type: BARRIER_TYPE })
    this.barriers += 1
    this.barrierBytesSent += byteLength(payload)
    this.socket.send(payload)

    const raw = await next
    this.cursor += 1
    const message = JSON.parse(raw) as ServerMessage

    if (message.type === PROTOCOL_ERROR) {
      this.barrierBytesReceived += byteLength(raw)
      return
    }
    if (message.type === SUBSCRIBED) {
      throw new Error(
        `push client ${this.id} received a second ${SUBSCRIBED} mid-run: something re-subscribed it`,
      )
    }

    this.eventBytes.push(byteLength(raw))
    this.events.push(message)
    this.discoveryCycles.push(cycle)

    // A resposta da barreira vem logo atrás e precisa ser consumida, senão o
    // próximo ciclo começa com a fila desalinhada e leria a resposta de ontem
    // como o evento de hoje.
    const trailing = await this.queue.at(this.cursor)
    this.cursor += 1
    const barrier = JSON.parse(trailing) as ServerMessage
    if (barrier.type !== PROTOCOL_ERROR) {
      throw new Error(
        `push client ${this.id} expected the barrier reply after the event and got ${barrier.type}`,
      )
    }
    this.barrierBytesReceived += byteLength(trailing)
  }

  async close(): Promise<void> {
    if (this.socket.readyState === WebSocket.CLOSED) return
    await new Promise<void>((resolve) => {
      this.socket.once('close', () => resolve())
      this.socket.close()
    })
  }
}

interface PollingSpec {
  id: string
  intervalCycles: number
  offsetCycles: number
}

/** Um cliente de polling: pergunta `GET /exams/:id` nos ciclos que lhe cabem e
 *  guarda o que recebeu, pergunta a pergunta. */
class PollingClient {
  readonly polls: PollObservation[] = []

  constructor(
    readonly spec: PollingSpec,
    private readonly url: string,
    private readonly examId: string,
  ) {}

  /** O ciclo 0 é sempre pergunta, qualquer que seja o deslocamento: um cliente
   *  real lê o estado atual quando começa e só então entra no seu ritmo. O
   *  deslocamento modela onde o relógio dele cai em relação às mudanças, não
   *  se ele se deu ao trabalho de olhar ao ligar. Sem essa linha de base, um
   *  cliente deslocado começaria a medição já com a primeira transição
   *  aplicada e ela sairia do relatório como "nunca descoberta". */
  pollsOn(cycle: number): boolean {
    if (cycle === 0) return true
    if (cycle < this.spec.offsetCycles) return false
    return (cycle - this.spec.offsetCycles) % this.spec.intervalCycles === 0
  }

  async poll(cycle: number): Promise<void> {
    const response = await request(this.url).get(`/exams/${this.examId}`)
    // Um 500 silencioso viraria um corpo pequeno e um número bonito. A medição
    // precisa quebrar aqui, não publicar.
    if (response.status !== 200) {
      throw new Error(`GET /exams/${this.examId} answered ${response.status}, expected 200`)
    }
    const body = response.body as ExamWithLinks
    const { _links: _ignored, ...withoutLinks } = body
    this.polls.push({
      cycle,
      status: body.status,
      bytes: byteLength(response.text),
      bytesWithoutLinks: byteLength(JSON.stringify(withoutLinks)),
    })
  }
}

// ---------------------------------------------------------------------------
// Redução: de perguntas executadas para números publicados
// ---------------------------------------------------------------------------

/** Transforma a lista de perguntas de um cliente no que o relatório publica.
 *
 *  Pura e exportada: é onde mora a definição de "requisição que não trouxe
 *  novidade" e de "ciclos de atraso", e uma definição que só existe dentro de
 *  um `for` de 300 linhas não é testável. */
export function summarisePolling(
  polls: PollObservation[],
  transitions: ScheduledTransition[],
): PollingOutcome {
  if (polls.length === 0) throw new Error('a polling client made no request at all')

  const observedStatuses: ExamStatus[] = []
  const revealedAt = new Map<ExamStatus, number>()
  let previous: ExamStatus | undefined

  for (const poll of polls) {
    if (previous === undefined) {
      observedStatuses.push(poll.status)
    } else if (poll.status !== previous) {
      observedStatuses.push(poll.status)
      // O status identifica a transição sem ambiguidade porque
      // `transitionPath` recusa um caminho que repita status.
      revealedAt.set(poll.status, poll.cycle)
    }
    previous = poll.status
  }

  const baselineRequests = 1
  const requestsThatRevealedAChange = revealedAt.size
  const requests = polls.length

  const delayCycles = transitions.map((transition) => {
    const cycle = revealedAt.get(transition.to)
    return cycle === undefined ? null : cycle - transition.cycle
  })

  const transitionsObserved = delayCycles.filter((delay) => delay !== null).length

  return {
    requests,
    baselineRequests,
    requestsThatRevealedAChange,
    requestsWithNothingNew: requests - baselineRequests - requestsThatRevealedAChange,
    wastedRequestShare: round4((requests - baselineRequests - requestsThatRevealedAChange) / requests),
    bytes: polls.reduce((total, poll) => total + poll.bytes, 0),
    observedStatuses,
    delayCycles,
    transitionsObserved,
    transitionsMissed: transitions.length - transitionsObserved,
  }
}

/** O mesmo para o lado do push. Soma os clientes informados — é assim que a
 *  parte (c) do plano (mais de um cliente) é medida sem uma segunda execução. */
export function summarisePush(
  clients: PushClient[],
  transitions: ScheduledTransition[],
): PushOutcome {
  const messages = clients.reduce((total, client) => total + client.events.length, 0)
  const eventBytes = clients.reduce(
    (total, client) => total + client.eventBytes.reduce((sum, bytes) => sum + bytes, 0),
    0,
  )
  const subscribeBytes = clients.reduce((total, client) => total + client.subscribeBytes, 0)
  const subscribedBytes = clients.reduce((total, client) => total + client.subscribedBytes, 0)

  // O atraso do push é lido, não assumido: é o ciclo em que a mensagem chegou
  // menos o ciclo em que a transição foi aplicada. Dá zero porque a entrega
  // acontece dentro do próprio ciclo da transição; se um dia não desse, o pino
  // do spec fica vermelho.
  const delayCycles = clients.flatMap((client) =>
    client.discoveryCycles.map((cycle, position) => cycle - transitions[position].cycle),
  )

  const perClient = transitions.length
  return {
    connections: clients.length,
    messages,
    eventBytes,
    subscribeBytes,
    subscribedBytes,
    totalBytes: eventBytes + subscribeBytes + subscribedBytes,
    delayCycles,
    transitionsObserved: messages,
    transitionsMissed: clients.length * perClient - messages,
  }
}

// ---------------------------------------------------------------------------
// A execução
// ---------------------------------------------------------------------------

interface TimelineResult {
  initialStatus: ExamStatus
  transitions: ScheduledTransition[]
  appliedByPatch: string[]
  polling: PollingClient[]
  push: PushClient[]
  pollingReads: number
  transitionAndDeliveryReads: number
  bodyBytesByStatus: Record<string, number>
  bodyBytesByStatusWithoutLinks: Record<string, number>
}

/** UMA execução, UM exame, UMA sequência de transições — e todo cliente do
 *  relatório dentro dela.
 *
 *  Esta é a resposta estrutural à armadilha "os dois lados precisam exercitar
 *  as mesmas transições": não há dois lados executando coisas parecidas e uma
 *  guarda conferindo depois. Há um `PATCH` só por transição, e os clientes de
 *  polling e de push estão todos conectados a ele. A guarda confere o que cada
 *  um OBSERVOU, que é a parte que ainda pode dar errado. */
async function runTimeline(
  pollingSpecs: PollingSpec[],
  pushSpecs: { id: string; patientId?: string }[],
): Promise<TimelineResult> {
  const booted = await boot()
  const push: PushClient[] = []

  try {
    // Leitura de preparação: o status inicial vem do servidor, e a sequência de
    // transições é derivada dele. Não entra em contagem nenhuma — por isso o
    // `take()` logo abaixo.
    const setup = await request(booted.httpUrl).get(`/exams/${TARGET_EXAM_ID}`)
    if (setup.status !== 200) {
      throw new Error(`setup GET answered ${setup.status}, expected 200`)
    }
    const initialStatus = (setup.body as ExamWithLinks).status
    const transitions = transitionSchedule(initialStatus)
    booted.counter.take()

    // Sequencial, e não `Promise.all`: a ordem em que as inscrições entram no
    // emissor é a ordem em que os eventos saem, e uma corrida ali tornaria a
    // execução não reprodutível sem mudar nenhum número — o pior tipo de
    // não-determinismo, porque não aparece.
    for (const spec of pushSpecs) {
      push.push(await PushClient.connect(booted.wsUrl, spec.id, spec.patientId))
    }
    const polling = pollingSpecs.map(
      (spec) => new PollingClient(spec, booted.httpUrl, TARGET_EXAM_ID),
    )

    const scheduled = new Map(transitions.map((transition) => [transition.cycle, transition]))
    const appliedByPatch: string[] = []
    const bodyBytesByStatus: Record<string, number> = {}
    const bodyBytesByStatusWithoutLinks: Record<string, number> = {}
    let pollingReads = 0
    let transitionAndDeliveryReads = 0

    // Conexão e inscrição podem ter lido o repositório; o que se mede abaixo
    // é o ciclo, e só.
    booted.counter.take()

    for (let cycle = 0; cycle < CYCLES; cycle += 1) {
      // --- fase A: quem está de vez pergunta --------------------------------
      for (const client of polling) {
        if (!client.pollsOn(cycle)) continue
        await client.poll(cycle)
        const poll = client.polls[client.polls.length - 1]
        // O corpo é o mesmo para todo cliente no mesmo ciclo (mesmo exame,
        // mesmo estado), então gravar por status é suficiente — e a
        // conferência abaixo é o que garante que "o mesmo" é verdade.
        const known = bodyBytesByStatus[poll.status]
        if (known !== undefined && known !== poll.bytes) {
          throw new Error(
            `the body for status ${poll.status} measured ${known} bytes and then ${poll.bytes}: the per-status byte table would be a lie`,
          )
        }
        bodyBytesByStatus[poll.status] = poll.bytes
        bodyBytesByStatusWithoutLinks[poll.status] = poll.bytesWithoutLinks
      }
      pollingReads += booted.counter.take()

      // --- fase B: o mundo muda ---------------------------------------------
      const transition = scheduled.get(cycle)
      if (transition === undefined) continue

      const patched = await request(booted.httpUrl)
        .patch(`/exams/${TARGET_EXAM_ID}/status`)
        .send({ status: transition.to })
      if (patched.status !== 200) {
        throw new Error(
          `PATCH to ${transition.to} answered ${patched.status}: ${JSON.stringify(patched.body)}`,
        )
      }
      appliedByPatch.push(describeTransition({ from: transition.from, to: transition.to }))

      // A entrega é esperada por EVENTO, nunca por tempo. O ciclo só avança
      // depois que todo cliente conectado recebeu — e é isso que torna o
      // atraso do push uma leitura.
      await Promise.all(push.map((client) => client.receive(cycle)))
      transitionAndDeliveryReads += booted.counter.take()
    }

    return {
      initialStatus,
      transitions,
      appliedByPatch,
      polling,
      push,
      pollingReads,
      transitionAndDeliveryReads,
      bodyBytesByStatus,
      bodyBytesByStatusWithoutLinks,
    }
  } finally {
    // Sem isto o `yarn benchmark:notification` escreveria o arquivo e ficaria
    // pendurado com um servidor HTTP e vinte sockets vivos. Os clientes saem
    // ANTES do app: fechar o servidor por baixo de uma conexão aberta é
    // exatamente a corrida que o spec do gateway documenta.
    for (const client of push) await client.close()
    await booted.app.close()
  }
}

/** A execução de controle que isola UMA variável: o filtro por paciente.
 *
 *  Mesmas transições, mesma contagem de clientes, nenhum cliente de polling —
 *  a única diferença entre as duas chamadas é se os inscritos mandaram
 *  `patientId`. É a disciplina do recorte controlado do benchmark de payload:
 *  comparar dois cenários que diferem em quatro coisas e creditar a diferença
 *  a uma delas é como se publica um número errado que parece certo. */
/** As leituras que o `PATCH` faz POR SI SÓ: uma execução sem nenhum cliente,
 *  de polling ou de push. É o que separa o custo da transição do custo da
 *  entrega.
 *
 *  Existe porque a versão anterior deste arquivo não media isso — derivava
 *  `transitionReads` de `transitionAndDeliveryReads - pushDeliveryReads`,
 *  sendo que `pushDeliveryReads` já era `transitionAndDeliveryReads -
 *  transitions.length`. A conta inteira se cancelava: o campo publicado era
 *  `transitions.length` por álgebra, não por medição, e o teste que o fixava
 *  não tinha estado vermelho possível.
 *
 *  Com a execução vazia os dois lados viram medida, e a diferença entre eles
 *  passa a poder discordar da suposição — que é o ponto de medir. */
async function measureTransitionReads(): Promise<number> {
  const result = await runTimeline([], [])
  return result.transitionAndDeliveryReads
}

async function measureFilterCost(patientId: string | undefined): Promise<number> {
  const result = await runTimeline(
    [],
    Array.from({ length: MAX_CLIENTS }, (_, index) => ({
      id: `filter-${index + 1}`,
      patientId,
    })),
  )
  // O `PATCH` lê o exame uma vez por transição, com ou sem filtro. O que sobra
  // é o que a entrega cobra.
  return result.transitionAndDeliveryReads - result.transitions.length
}

export async function measureNotification(): Promise<NotificationReport> {
  assertIntervalsDivideTheTimeline(CYCLES, POLL_INTERVALS)

  // O elenco de clientes. Todos na MESMA execução, todos sobre as mesmas três
  // transições:
  //   - um por intervalo varrido (o de intervalo 1 é também o cliente nº 1 da
  //     varredura de clientes — não existe motivo para ele perguntar duas
  //     vezes a mesma coisa);
  //   - um por deslocamento de fase, no intervalo da varredura de fase;
  //   - os demais clientes da varredura de clientes.
  const intervalSpecs: PollingSpec[] = POLL_INTERVALS.map((intervalCycles) => ({
    id: `interval-${intervalCycles}`,
    intervalCycles,
    offsetCycles: 0,
  }))
  const phaseSpecs: PollingSpec[] = Array.from(
    { length: PHASE_SWEEP_INTERVAL - 1 },
    (_, index) => ({
      id: `phase-${index + 1}`,
      intervalCycles: PHASE_SWEEP_INTERVAL,
      offsetCycles: index + 1,
    }),
  )
  const extraClientSpecs: PollingSpec[] = Array.from({ length: MAX_CLIENTS - 1 }, (_, index) => ({
    id: `client-${index + 2}`,
    intervalCycles: HEADLINE_INTERVAL,
    offsetCycles: 0,
  }))
  const pushSpecs = Array.from({ length: MAX_CLIENTS }, (_, index) => ({
    id: `push-${index + 1}`,
  }))

  const run = await runTimeline(
    [...intervalSpecs, ...phaseSpecs, ...extraClientSpecs],
    pushSpecs,
  )
  const { transitions } = run

  {
    const expected = transitions.map(describeTransition)

    // --- as guardas, antes de qualquer número ------------------------------
    assertSameTransitions('PATCH', expected, run.appliedByPatch)

    const pushObserved = run.push.map((client) =>
      client.events.map(
        (event) => `${describeTransition(event)}#${event.sequence}`,
      ),
    )
    const expectedWithSequence = transitions.map(
      (transition) => `${describeTransition(transition)}#${transition.index}`,
    )
    for (const [index, observed] of pushObserved.entries()) {
      assertSameTransitions(`push client ${run.push[index].id}`, expectedWithSequence, observed)
    }

    const lifecycle = [run.initialStatus, ...transitions.map((transition) => transition.to)]
    const finalStatus = lifecycle[lifecycle.length - 1]
    const byId = new Map(run.polling.map((client) => [client.spec.id, client]))
    const summaries = new Map(
      run.polling.map((client) => [client.spec.id, summarisePolling(client.polls, transitions)]),
    )
    for (const client of run.polling) {
      const summary = summaries.get(client.spec.id) as PollingOutcome
      assertObservedStatusesAreASubsequence(lifecycle, summary.observedStatuses)
      assertReachedTheFinalState(client.spec.id, finalStatus, summary.observedStatuses)
    }

    // --- (a) e (b) na manchete ---------------------------------------------
    const headlineClient = byId.get(`interval-${HEADLINE_INTERVAL}`) as PollingClient
    const headlinePolling = summaries.get(headlineClient.spec.id) as PollingOutcome
    const headlinePush = summarisePush([run.push[0]], transitions)
    const headlinePollBytesWithoutLinks = headlineClient.polls.reduce(
      (total, poll) => total + poll.bytesWithoutLinks,
      0,
    )

    // --- a varredura de intervalos -----------------------------------------
    const intervalRows: IntervalSweepRow[] = POLL_INTERVALS.map((intervalCycles) => {
      const summary = summaries.get(`interval-${intervalCycles}`) as PollingOutcome
      return {
        pollIntervalCycles: intervalCycles,
        requests: summary.requests,
        requestsThatRevealedAChange: summary.requestsThatRevealedAChange,
        requestsWithNothingNew: summary.requestsWithNothingNew,
        wastedRequestShare: summary.wastedRequestShare,
        bytes: summary.bytes,
        delayCycles: summary.delayCycles,
        transitionsObserved: summary.transitionsObserved,
        transitionsMissed: summary.transitionsMissed,
      }
    })

    // --- a varredura de fase ------------------------------------------------
    const phaseRows: PhaseSweepRow[] = [
      { id: `interval-${PHASE_SWEEP_INTERVAL}`, offsetCycles: 0 },
      ...phaseSpecs.map((spec) => ({ id: spec.id, offsetCycles: spec.offsetCycles })),
    ].map(({ id, offsetCycles }) => {
      const summary = summaries.get(id) as PollingOutcome
      return { offsetCycles, requests: summary.requests, delayCycles: summary.delayCycles }
    })
    const phaseDelays = phaseRows.flatMap((row) =>
      row.delayCycles.filter((delay): delay is number => delay !== null),
    )

    // --- (c) mais de um cliente ---------------------------------------------
    const clientIds = [
      `interval-${HEADLINE_INTERVAL}`,
      ...extraClientSpecs.map((spec) => spec.id),
    ]
    // Duas MEDIDAS subtraídas, e não uma medida menos uma suposição: as
    // leituras da fase B menos as que o `PATCH` faz sozinho, contadas numa
    // execução sem cliente nenhum. Com os dez inscritos sem filtro desta
    // execução, a diferença dá zero.
    const transitionReads = await measureTransitionReads()
    const pushDeliveryReads = run.transitionAndDeliveryReads - transitionReads
    const clientRows: ClientSweepRow[] = CLIENT_COUNTS.map((clients) => {
      const polls = clientIds
        .slice(0, clients)
        .flatMap((id) => (byId.get(id) as PollingClient).polls)
      const polling = {
        requests: polls.length,
        bytes: polls.reduce((total, poll) => total + poll.bytes, 0),
      }
      const push = summarisePush(run.push.slice(0, clients), transitions)
      return {
        clients,
        pollingRequests: polling.requests,
        pollingBytes: polling.bytes,
        // Cada `GET /exams/:id` do nível 3 lê o repositório exatamente uma vez.
        // Medido: `repositoryReads.pollingReadsPerRequest` é a divisão das
        // leituras contadas na fase A pelo número de perguntas feitas.
        pollingRepositoryReads: polling.requests,
        pushMessages: push.messages,
        pushBytes: push.totalBytes,
        pushRepositoryReads: pushDeliveryReads,
        requestRatio: round4(push.messages / polling.requests),
        byteRatio: round4(push.totalBytes / polling.bytes),
      }
    })

    // --- o custo do filtro, isolado -----------------------------------------
    const filteredDeliveryReads = await measureFilterCost('PAT-0001')
    const unfilteredDeliveryReads = await measureFilterCost(undefined)

    // O recorte controlado só vale se o lado de controle reproduzir a execução
    // principal. Se não reproduzir, a diferença atribuída ao filtro carrega
    // junto o efeito de outra coisa — que é como se publica um número errado
    // que parece certo.
    if (unfilteredDeliveryReads !== pushDeliveryReads) {
      throw new Error(
        `the control run charged ${unfilteredDeliveryReads} delivery reads and the measured run charged ${pushDeliveryReads}: the filter cost would absorb the difference`,
      )
    }

    const totalPolls = run.polling.reduce((total, client) => total + client.polls.length, 0)

    // A atribuição de leituras à fase A só é legítima se cada pergunta custar
    // exatamente uma leitura. Se o nível 3 passar a ler duas vezes por `GET`,
    // `pollingRepositoryReads` do `clientSweep` (que usa a contagem de
    // perguntas) deixaria de ser a mesma coisa que a contagem medida.
    if (run.pollingReads !== totalPolls) {
      throw new Error(
        `phase A charged ${run.pollingReads} repository reads for ${totalPolls} requests: polling no longer reads the source once per request`,
      )
    }

    const report: NotificationReport = {
      scenario: {
        note: 'Uma execucao, um exame, uma sequencia de transicoes. Todo cliente deste relatorio — de polling e de push — estava conectado a ELA: a porta 3030 serve o gateway e a superficie REST do nivel 3, entao nao existem duas execucoes para divergirem. A sequencia e derivada de TRANSITIONS (01-rest/nivel-3/hateoas.ts) a partir do status que o servidor respondeu, nao de uma copia escrita aqui.',
        examId: TARGET_EXAM_ID,
        patientId: 'PAT-0001',
        initialStatus: run.initialStatus,
        finalStatus,
        cycles: CYCLES,
        firstTransitionCycle: FIRST_TRANSITION_CYCLE,
        cyclesBetweenTransitions: CYCLES_BETWEEN_TRANSITIONS,
        transitions,
      },
      sameTransitionsGuard: {
        note: 'As guardas lancam em vez de publicar. O push e comparado por IGUALDADE (inclusive a sequence, que distingue "recebeu os tres eventos" de "recebeu tres eventos"); o polling e comparado por SUBSEQUENCIA, porque um cliente lento nao ve os estados intermediarios — e isso e um achado, nao uma concessao.',
        derivedFromTransitionsTable: expected,
        appliedByPatch: run.appliedByPatch,
        observedByPush: pushObserved[0],
        observedByPolling: headlinePolling.observedStatuses,
        pushMatches: true,
        pollingIsASubsequence: true,
      },
      headline: {
        note: 'Intervalo 1: o polling MAIS RAPIDO que este modelo permite, escolhido de proposito como o caso mais favoravel ao polling. Qualquer intervalo maior melhora a comparacao para o push.',
        pollIntervalCycles: HEADLINE_INTERVAL,
        clients: 1,
        polling: headlinePolling,
        push: headlinePush,
        requestRatio: round4(headlinePush.messages / headlinePolling.requests),
        byteRatio: round4(headlinePush.totalBytes / headlinePolling.bytes),
      },
      intervalSweep: {
        note: 'O intervalo de polling e um parametro livre e e ele que fixa o resultado. Por isso a varredura inteira e publicada. Perguntar menos custa menos e descobre mais tarde — e, a partir do ponto em que o intervalo alcanca o espaco entre transicoes, deixa de descobrir: transitionsMissed conta os estados por que o exame passou sem que este cliente jamais os enxergasse.',
        rows: intervalRows,
        push: {
          messages: headlinePush.messages,
          bytes: headlinePush.totalBytes,
          delayCycles: headlinePush.delayCycles,
          transitionsMissed: headlinePush.transitionsMissed,
        },
      },
      phaseSweep: {
        note: 'O mesmo intervalo, quatro deslocamentos. Mede o custo da unica suposicao do modelo (a mudanca cai logo depois da pergunta daquele ciclo) em vez de argumentar sobre ela: o atraso vai de 1 a intervalo ciclos conforme o alinhamento, e a media e (intervalo + 1) / 2. O deslocamento 0, que a manchete usa, cai no meio da faixa — nao no melhor caso.',
        pollIntervalCycles: PHASE_SWEEP_INTERVAL,
        rows: phaseRows,
        minDelayCycles: Math.min(...phaseDelays),
        maxDelayCycles: Math.max(...phaseDelays),
        meanDelayCycles: round4(
          phaseDelays.reduce((total, delay) => total + delay, 0) / phaseDelays.length,
        ),
      },
      clientSweep: {
        note: 'Mesma execucao, somada sobre subconjuntos dos clientes — cada um deles enfrentou literalmente as mesmas tres transicoes. Mensagens e bytes crescem linearmente nos DOIS lados; o que nao cresce junto e a leitura da origem, e e por isso que repositoryReads fica num bloco proprio.',
        rows: clientRows,
      },
      repositoryReads: {
        note: 'So leituras (get/list), como no benchmark de idas e voltas. O polling le a origem uma vez por pergunta e por cliente. transitionReads vem de uma execucao SEM CLIENTE NENHUM, entao ele e medido e nao derivado — a versao anterior o calculava por uma subtracao que se cancelava e publicava transitions.length como se fosse medida. pushDeliveryReadsUnfiltered e a diferenca entre duas medidas, e da zero: o push nao cobra leitura por entrega enquanto os inscritos nao filtram. Com filtro cobra: ver filterCost.',
        pollingReadsPerRequest: run.pollingReads / totalPolls,
        transitionReads,
        transitionReadsPerTransition: transitionReads / transitions.length,
        pushDeliveryReadsUnfiltered: pushDeliveryReads,
        filterCost: {
          note: 'Recorte controlado: duas execucoes identicas, mesmas transicoes, mesmo numero de clientes, sem nenhum cliente de polling. A UNICA diferenca e se os inscritos mandaram patientId. O gateway resolve o filtro lendo o exame no repositorio (events.gateway.ts, matches()), entao o filtro custa uma leitura por evento POR CLIENTE — a afirmacao "o push le a origem uma vez" vale para inscritos sem filtro, e nao em geral.',
          clients: MAX_CLIENTS,
          events: transitions.length,
          filteredDeliveryReads,
          unfilteredDeliveryReads,
          readsPerEventPerFilteredClient:
            (filteredDeliveryReads - unfilteredDeliveryReads) / (MAX_CLIENTS * transitions.length),
        },
      },
      bytes: {
        note: 'So o corpo, nos dois lados: sem cabecalho HTTP e sem frame de WebSocket, como nas duas medicoes anteriores. O vies dessa escolha corre CONTRA o push e esta quantificado em connectionCost — o polling paga um par de cabecalhos por pergunta e o push paga um so, no upgrade. O corpo do polling e o do nivel 3, com _links; a coluna sem links mostra quanto do numero e HATEOAS e nao polling.',
        pollBodyBytesByStatus: run.bodyBytesByStatus,
        pollBodyBytesByStatusWithoutLinks: run.bodyBytesByStatusWithoutLinks,
        headlinePollBytes: headlinePolling.bytes,
        headlinePollBytesWithoutLinks: headlinePollBytesWithoutLinks,
        hateoasOverheadBytes: headlinePolling.bytes - headlinePollBytesWithoutLinks,
        headlineByteRatioWithoutLinks: round4(
          headlinePush.totalBytes / headlinePollBytesWithoutLinks,
        ),
        eventBytesByTransition: run.push[0].eventBytes,
        subscribeBytes: run.push[0].subscribeBytes,
        subscribedBytes: run.push[0].subscribedBytes,
        measurementApparatus: {
          note: 'A barreira e uma mensagem que o protocolo RECUSA, mandada depois de cada transicao. Ela existe porque esperar so pelo evento penduraria o benchmark em vez de falhar se o gateway deixasse de empurrar — verificado com uma mutacao que descarta um evento no gateway. A ordem das mensagens numa conexao WebSocket e garantida, entao a resposta da barreira chegando primeiro prova que o evento nao foi entregue. Estes bytes NAO entram em nenhuma conta publicada do push.',
          barriersPerClient: run.push[0].barriers,
          barrierBytesSentPerClient: run.push[0].barrierBytesSent,
          barrierBytesReceivedPerClient: run.push[0].barrierBytesReceived,
        },
      },
      connectionCost: {
        note: 'O que o push cobra e NENHUM numero acima mostra. As duas primeiras linhas de pinnedByTest estao fixadas por teste em 04-websocket/events.gateway.spec.ts; a terceira nao esta, e dizer isso e o ponto.',
        pollingHttpExchanges: headlinePolling.requests,
        pushHttpExchanges: 1,
        transitionRequests: transitions.length,
        pinnedByTest: [
          'an event emitted before the client connected is never delivered (no replay, no buffer)',
          'subscription state is per connection and is cancelled on disconnect (the server now has per-client memory)',
        ],
        notPinned: [
          'backpressure with a slow consumer: the gateway calls send() without reading bufferedAmount, and nothing in this repository exercises it',
        ],
      },
      environment: {
        node: process.version.split('.')[0],
        ws: installedVersion('ws'),
        nestjsWebsockets: installedVersion('@nestjs/websockets'),
      },
    }

    return report
  }
}
