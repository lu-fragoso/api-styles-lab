import type { ExamStatus } from '@shared/domain'

/** O nome do evento, exportado como constante para que o gateway, o emissor e
 *  os testes comparem contra a mesma string em vez de repeti-la. */
export const EXAM_STATUS_CHANGED = 'exam.status_changed'

export interface ExamStatusChanged {
  type: typeof EXAM_STATUS_CHANGED
  examId: string
  from: ExamStatus
  to: ExamStatus
  /** Sequência monotônica, começando em 1. NÃO é timestamp — ver "O problema
   *  do tempo" no plano. É o que permite a um cliente que reconectou saber o
   *  que perdeu, e o que torna a medição determinística. */
  sequence: number
}

/** Hoje há um evento só. O alias existe para que assinantes sejam escritos
 *  contra "um evento de exame", e não contra este caso particular: quando um
 *  segundo evento entrar, ele vira união aqui e nada mais muda de forma. */
export type ExamEvent = ExamStatusChanged

/** O que o chamador descreve é a transição; a `sequence` é do emissor, e por
 *  isso não aparece aqui. Quem emite não escolhe o número do evento. */
export type ExamEventInput = Omit<ExamEvent, 'sequence'>

export type ExamEventListener = (event: ExamEvent) => void

export type ExamListenerErrorHandler = (error: unknown, event: ExamEvent) => void

/** Tratador padrão. Não é luxo: é a diferença entre este emissor e o
 *  `EventEmitter` do Node. Sem ele, um gateway que lança a cada evento ficaria
 *  invisível — o defeito exato que a Task 1 do plano existe para não ter. */
const reportToConsole: ExamListenerErrorHandler = (error, event) => {
  console.error(`exam event listener failed for sequence ${event.sequence}`, error)
}

/** Publica mudanças de estado do domínio para quem quiser ouvir.
 *
 *  Sem o `EventEmitter` do Node de propósito: `on`/`off`/`once`/
 *  `removeAllListeners`/limite de listeners não são contrato nenhum aqui, e o
 *  jeito como ele trata exceção de listener esconderia um assinante quebrado.
 *  Sem framework também: cinco pontos de entrada consomem `shared/`, e nenhum
 *  deles pode ser obrigado a carregar o container de outro.
 *
 *  O emissor não sabe que WebSocket existe. Quem muda o estado publica aqui;
 *  o gateway é um assinante como qualquer outro. */
export class ExamEventEmitter {
  private readonly listeners: ExamEventListener[] = []
  private nextSequence = 1
  private readonly onListenerError: ExamListenerErrorHandler

  constructor(onListenerError: ExamListenerErrorHandler = reportToConsole) {
    this.onListenerError = onListenerError
  }

  /** Quantos assinantes ativos. É o que torna testável o vazamento mais comum
   *  desta classe de código: um gateway que inscreve por conexão e esquece de
   *  cancelar no disconnect. */
  get listenerCount(): number {
    return this.listeners.length
  }

  /** Devolve a função que cancela a inscrição. Chamá-la duas vezes é inócuo:
   *  o segundo cancelamento não pode remover um inscrito alheio que tenha
   *  entrado no lugar. */
  subscribe(listener: ExamEventListener): () => void {
    this.listeners.push(listener)
    let subscribed = true

    return () => {
      if (!subscribed) return
      subscribed = false
      const index = this.listeners.indexOf(listener)
      if (index !== -1) this.listeners.splice(index, 1)
    }
  }

  /** Numera o evento e entrega a cada assinante. Devolve o evento numerado,
   *  para que quem emitiu saiba qual `sequence` saiu sem ter de se inscrever.
   *
   *  Nunca lança por causa de um assinante: emitir acontece DEPOIS de a
   *  transição ter sido aceita, e uma exceção aqui transformaria uma operação
   *  bem-sucedida numa falha para o cliente. */
  emit(input: ExamEventInput): ExamEvent {
    // Cópia na entrada, como o `patch` do ExamRepository faz com o payload do
    // chamador: o evento numerado não compartilha nada com o objeto recebido.
    const event: ExamEvent = { ...structuredClone(input), sequence: this.nextSequence }
    this.nextSequence += 1

    // Itera sobre uma cópia da lista: um assinante que cancela durante a
    // entrega não pode deslocar a iteração e fazer o `splice` pular o
    // seguinte. A reconferência abaixo garante a outra metade — quem foi
    // cancelado não recebe nem o evento em voo.
    for (const listener of [...this.listeners]) {
      if (!this.listeners.includes(listener)) continue

      try {
        // Cada assinante recebe a sua própria cópia, pela mesma razão que o
        // ExamRepository clona nas duas direções: um assinante que mute o que
        // recebeu não pode corromper o que o próximo vai ler.
        listener(structuredClone(event))
      } catch (error) {
        this.onListenerError(error, structuredClone(event))
      }
    }

    return event
  }
}
