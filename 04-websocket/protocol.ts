import type { ExamEvent } from '@shared/events/exam-events'

/** Os nomes do protocolo, exportados como constantes pela mesma razão que
 *  `EXAM_STATUS_CHANGED` existe em `shared/events`: gateway, testes e um
 *  cliente escrito contra este arquivo comparam a mesma string em vez de
 *  repeti-la em quatro lugares. */
export const SUBSCRIBE = 'subscribe'
export const SUBSCRIBED = 'subscribed'
export const PROTOCOL_ERROR = 'error'

/** Cliente -> servidor. A única mensagem que o cliente manda.
 *
 *  `patientId` ausente significa "todos os pacientes". Não existe forma de
 *  pedir "nenhum": quem não quer eventos não se inscreve. */
export interface SubscribeMessage {
  type: typeof SUBSCRIBE
  patientId?: string
}

export type ClientMessage = SubscribeMessage

/** Servidor -> cliente, confirmando a inscrição.
 *
 *  O eco do `patientId` não é enfeite: é como o cliente confirma QUAL filtro
 *  está em vigor. Sem ele, um `patientId` que o servidor tivesse ignorado
 *  (por estar escrito errado, por exemplo) seria indistinguível de um filtro
 *  aplicado — o cliente veria menos eventos e não saberia por quê. */
export interface SubscribedMessage {
  type: typeof SUBSCRIBED
  patientId?: string
}

/** Servidor -> cliente, recusando uma mensagem malformada.
 *
 *  Acréscimo deliberado ao que o plano lista (`subscribed` e o evento). O
 *  motivo é de testabilidade, e vale a linha a mais: ignorar em silêncio uma
 *  mensagem inválida é indistinguível, do lado do cliente, de uma conexão
 *  morta ou de um servidor que caiu — exatamente o que o requisito "uma
 *  mensagem malformada não derruba a conexão" precisa diferenciar. */
export interface ProtocolErrorMessage {
  type: typeof PROTOCOL_ERROR
  reason: string
}

export type ServerMessage = SubscribedMessage | ProtocolErrorMessage | ExamEvent

export type ParsedClientMessage =
  | { ok: true; message: ClientMessage }
  | { ok: false; reason: string }

/** Quanto do que o cliente mandou volta na recusa. Um servidor que ecoa a
 *  mensagem inteira transforma a própria porta num amplificador: o cliente
 *  escolhe o tamanho da resposta que vai receber. */
const MAX_ECHO = 40

function label(value: unknown): string {
  if (value === null) return 'null'
  if (typeof value !== 'string') return typeof value
  return value.length > MAX_ECHO ? `${value.slice(0, MAX_ECHO)}...` : value
}

/** A fronteira do gateway. Tudo que entra pelo socket passa por aqui, e o
 *  resto do gateway só vê `ClientMessage` já validada.
 *
 *  Função pura e sem dependência de framework — é o que permite testá-la sem
 *  servidor, e é por isso que ela mora aqui e não dentro do gateway. */
export function parseClientMessage(raw: string): ParsedClientMessage {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, reason: 'message is not valid JSON' }
  }

  // `typeof null === 'object'` e `typeof []  === 'object'`: os dois passariam
  // pelo teste óbvio e chegariam à desestruturação abaixo como se fossem uma
  // mensagem.
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, reason: 'message is not a JSON object' }
  }

  const { type, patientId } = parsed as { type?: unknown; patientId?: unknown }

  if (type !== SUBSCRIBE) {
    return { ok: false, reason: `unknown message type: ${label(type)}` }
  }

  if (patientId === undefined) {
    return { ok: true, message: { type: SUBSCRIBE } }
  }

  // String vazia é recusada junto com os tipos errados de propósito: um
  // filtro por `''` não casa com paciente nenhum, então ele seria entregue
  // como uma inscrição válida que nunca recebe nada — a forma de falhar mais
  // cara de diagnosticar deste protocolo.
  if (typeof patientId !== 'string' || patientId.trim() === '') {
    return { ok: false, reason: `patientId must be a non-empty string, got: ${label(patientId)}` }
  }

  return { ok: true, message: { type: SUBSCRIBE, patientId } }
}
