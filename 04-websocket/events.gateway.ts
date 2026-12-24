import { Inject, Injectable } from '@nestjs/common'
import {
  WebSocketGateway,
  WebSocketServer,
  type OnGatewayConnection,
  type OnGatewayDisconnect,
} from '@nestjs/websockets'
import { WebSocket, type RawData, type WebSocketServer as WsServer } from 'ws'
import type { ExamEvent } from '@shared/events/exam-events'
import { ExamEventEmitter } from '@shared/events/exam-events'
import { ExamRepository } from '@shared/repositories'
import {
  PROTOCOL_ERROR,
  SUBSCRIBED,
  parseClientMessage,
  type ServerMessage,
} from './protocol'

/** O caminho do upgrade. Exportado para que o spec e um cliente não precisem
 *  repetir a string que o decorador abaixo já declara. */
export const EVENTS_PATH = '/events'

// `@Injectable()` MAIS `@WebSocketGateway()`, e a classe registrada por
// classe no módulo — a única exceção à regra de "todo provider por fábrica"
// deste repositório, e ela é por impossibilidade técnica, não por
// conveniência: a descoberta de gateways do Nest lê a metadata de
// `@WebSocketGateway()` a partir do `metatype` do provider, e com
// `useFactory` o `metatype` é a função de fábrica. O gateway nunca é
// atachado e o upgrade devolve 404 — verificado lado a lado antes de este
// arquivo existir.
//
// O espírito da regra fica de pé pelo `@Inject(X)` explícito em cada
// parâmetro: a dependência continua ESCRITA, e não deduzida do
// `design:paramtypes` que o transform emite. Essa dedução já derrubou este
// repositório uma vez (27 testes verdes com o servidor respondendo 500 em
// toda requisição, porque runtime e teste usavam transforms diferentes).
@Injectable()
@WebSocketGateway({ path: EVENTS_PATH })
export class EventsGateway implements OnGatewayConnection, OnGatewayDisconnect {
  /** O servidor `ws` deste caminho, preenchido pelo Nest.
   *
   *  Não é usado pela entrega — cada cliente recebe pela própria inscrição —,
   *  e está aqui porque é o único ponto de observação do LADO SERVIDOR da
   *  desconexão. O `close` do cliente é emitido antes de o servidor ver o FIN
   *  dele, então um teste de vazamento que assere logo depois do `close` do
   *  cliente é uma corrida; com este handle, o spec espera o `close` que o
   *  servidor emite, que é quando `handleDisconnect` já rodou. */
  @WebSocketServer()
  server!: WsServer

  /** Uma inscrição por conexão, com a função que a cancela.
   *
   *  `Map` e não `WeakMap` de propósito: o `WeakMap` esconderia o vazamento
   *  em vez de evitá-lo. Aqui a entrada é removida no disconnect, e
   *  `subscriptionCount` torna isso verificável — o mesmo motivo pelo qual o
   *  emissor expõe `listenerCount`. */
  private readonly subscriptions = new Map<WebSocket, () => void>()

  constructor(
    @Inject(ExamEventEmitter) private readonly events: ExamEventEmitter,
    @Inject(ExamRepository) private readonly exams: ExamRepository,
  ) {}

  /** Quantas conexões têm inscrição ativa. */
  get subscriptionCount(): number {
    return this.subscriptions.size
  }

  // Nenhuma inscrição é criada aqui: conectar não é se inscrever. Enquanto o
  // cliente não mandar `subscribe`, esta conexão não custa um listener ao
  // emissor — e é o que torna o filtro por paciente possível, porque o filtro
  // vem na mensagem, não na URL.
  handleConnection(client: WebSocket): void {
    client.on('message', (data: RawData) => this.onClientMessage(client, data))
  }

  // A metade que falta do par. Sem ela o gateway acumula um listener por
  // conexão no emissor, que é o defeito mais comum desta classe de código:
  // nada quebra, nada aparece no log, e a cada reconexão o servidor fica um
  // pouco mais lento até parar.
  handleDisconnect(client: WebSocket): void {
    this.cancelSubscription(client)
  }

  private onClientMessage(client: WebSocket, data: RawData): void {
    const parsed = parseClientMessage(data.toString())

    if (!parsed.ok) {
      // Recusa a mensagem, não a conexão: o cliente continua aberto e pode
      // mandar uma mensagem válida em seguida. Fechar aqui transformaria um
      // erro de digitação de um cliente em perda de eventos.
      this.send(client, { type: PROTOCOL_ERROR, reason: parsed.reason })
      return
    }

    // Reinscrever SUBSTITUI. Sem este cancelamento, um cliente que mandasse
    // `subscribe` duas vezes receberia cada evento duas vezes e deixaria dois
    // listeners no emissor — o mesmo vazamento do disconnect, por outra porta.
    this.cancelSubscription(client)

    const { patientId } = parsed.message
    const cancel = this.events.subscribe((event) => {
      if (!this.matches(event, patientId)) return
      this.send(client, event)
    })
    this.subscriptions.set(client, cancel)

    // A confirmação sai DEPOIS de a inscrição existir. É o que permite a um
    // cliente (e ao spec) saber que, a partir daqui, nenhum evento se perde
    // por chegar cedo demais.
    this.send(client, patientId === undefined ? { type: SUBSCRIBED } : { type: SUBSCRIBED, patientId })
  }

  /** O evento carrega só a transição: `examId`, `from`, `to` e `sequence`. O
   *  paciente vem do repositório, na entrega.
   *
   *  A alternativa seria pôr `patientId` no evento, e ela foi descartada: o
   *  contrato do evento em `shared/` ganharia um campo que existe para um
   *  assinante só, e os outros estilos de API, que não filtram por nada,
   *  passariam a carregá-lo. O repositório é o mesmo objeto que serve os
   *  outros estilos — é uma leitura em memória, não uma ida ao banco. */
  private matches(event: ExamEvent, patientId: string | undefined): boolean {
    if (patientId === undefined) return true
    return this.exams.get(event.examId)?.patientId === patientId
  }

  private cancelSubscription(client: WebSocket): void {
    const cancel = this.subscriptions.get(client)
    if (cancel === undefined) return
    this.subscriptions.delete(client)
    cancel()
  }

  /** `readyState` conferido antes de escrever: o `ws` emite `error` no socket
   *  quando se manda algo para uma conexão já fechada, e um `error` sem
   *  ouvinte é exceção não tratada. A conferência também é o que faz um
   *  cliente que sumiu entre a emissão e a entrega sair em silêncio em vez de
   *  virar ruído no log. */
  private send(client: WebSocket, message: ServerMessage): void {
    if (client.readyState !== WebSocket.OPEN) return
    client.send(JSON.stringify(message))
  }
}
