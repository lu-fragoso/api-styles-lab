import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { ExamEvent, ExamEventInput } from './exam-events'
import { EXAM_STATUS_CHANGED, ExamEventEmitter } from './exam-events'

/** A transição usada por quase todo teste. Os campos são literais e não vêm
 *  do seed: o emissor não conhece repositório nenhum, e um teste que
 *  dependesse do seed esconderia isso. */
const COLLECTED: ExamEventInput = {
  type: EXAM_STATUS_CHANGED,
  examId: 'EXM-00001',
  from: 'requested',
  to: 'collected',
}

const broken = (): never => {
  throw new Error('listener is broken')
}

describe('ExamEventEmitter', () => {
  it('delivers the emitted transition to a subscriber', () => {
    const emitter = new ExamEventEmitter()
    const received: ExamEvent[] = []

    emitter.subscribe((event) => received.push(event))
    const emitted = emitter.emit(COLLECTED)

    expect(received).toEqual([
      {
        type: 'exam.status_changed',
        examId: 'EXM-00001',
        from: 'requested',
        to: 'collected',
        sequence: 1,
      },
    ])
    // O evento devolvido é o mesmo que foi entregue — é dele que a Task 2
    // tira a `sequence` sem ter de assinar o próprio emissor.
    expect(emitted).toEqual(received[0])
  })

  it('stops delivering after the returned function unsubscribes', () => {
    const emitter = new ExamEventEmitter()
    const received: number[] = []

    const unsubscribe = emitter.subscribe((event) => received.push(event.sequence))
    expect(emitter.listenerCount).toBe(1)

    emitter.emit(COLLECTED)
    unsubscribe()

    expect(emitter.listenerCount).toBe(0)
    emitter.emit(COLLECTED)
    expect(received).toEqual([1])
  })

  it('cannot cancel a later subscription with a stale unsubscribe of the same listener', () => {
    const emitter = new ExamEventEmitter()
    const received: number[] = []
    const listener = (event: ExamEvent): void => {
      received.push(event.sequence)
    }

    const stale = emitter.subscribe(listener)
    stale()

    // A MESMA função volta a se inscrever — o caso real de um gateway que
    // reusa o handler ao reconectar. Chamar o cancelamento velho de novo não
    // pode levar a inscrição nova junto.
    emitter.subscribe(listener)
    stale()

    expect(emitter.listenerCount).toBe(1)
    emitter.emit(COLLECTED)
    expect(received).toEqual([1])
  })

  it('treats two subscriptions of the same listener as two, one unsubscribe each', () => {
    const emitter = new ExamEventEmitter()
    const received: number[] = []
    const listener = (event: ExamEvent): void => {
      received.push(event.sequence)
    }

    // Lista, e não `Set`: um `Set` juntaria as duas inscrições numa só e o
    // primeiro cancelamento derrubaria a outra sem que ninguém a cancelasse.
    const first = emitter.subscribe(listener)
    const second = emitter.subscribe(listener)
    expect(emitter.listenerCount).toBe(2)

    emitter.emit(COLLECTED)
    expect(received).toEqual([1, 1])

    first()
    expect(emitter.listenerCount).toBe(1)
    emitter.emit(COLLECTED)
    expect(received).toEqual([1, 1, 2])

    second()
    expect(emitter.listenerCount).toBe(0)
  })

  it('numbers events from 1 upwards and never reuses a sequence, even across unsubscribes', () => {
    const emitter = new ExamEventEmitter()
    const seen: number[] = []

    const unsubscribe = emitter.subscribe((event) => seen.push(event.sequence))
    emitter.emit(COLLECTED)
    emitter.emit(COLLECTED)
    unsubscribe()

    // Sem nenhum inscrito o número ainda é consumido: a sequência numera o
    // que ACONTECEU no domínio, não o que foi entregue. É o que permite a um
    // cliente que reconectou perceber o buraco.
    const whileNobodyListened = emitter.emit(COLLECTED)
    expect(whileNobodyListened.sequence).toBe(3)

    emitter.subscribe((event) => seen.push(event.sequence))
    emitter.emit(COLLECTED)

    expect(seen).toEqual([1, 2, 4])
  })

  it('delivers the same event, with the same sequence, to every listener', () => {
    const emitter = new ExamEventEmitter()
    const first: ExamEvent[] = []
    const second: ExamEvent[] = []

    emitter.subscribe((event) => first.push(event))
    emitter.subscribe((event) => second.push(event))
    emitter.emit(COLLECTED)

    expect(first).toEqual(second)
    expect(first[0].sequence).toBe(1)
    expect(second[0].sequence).toBe(1)
  })

  it('gives every listener its own copy, so one mutating it cannot reach another', () => {
    const emitter = new ExamEventEmitter()
    const second: ExamEvent[] = []

    // O primeiro inscrito muta o que recebeu ANTES de o segundo ser chamado.
    // Comparar valores não provaria nada aqui: com uma referência única os
    // dois leriam o mesmo objeto e continuariam "iguais". O que prova é a
    // mutação.
    emitter.subscribe((event) => {
      event.examId = 'MUTATED'
      event.to = 'completed'
      event.sequence = 999
    })
    emitter.subscribe((event) => second.push(event))

    const emitted = emitter.emit(COLLECTED)

    expect(second[0].examId).toBe('EXM-00001')
    expect(second[0].to).toBe('collected')
    expect(second[0].sequence).toBe(1)
    // E o emissor também não entregou a sua própria referência.
    expect(emitted.examId).toBe('EXM-00001')
    expect(emitted.sequence).toBe(1)
  })

  it('keeps the other listeners and the emitter alive when one listener throws', () => {
    const emitter = new ExamEventEmitter(() => {})
    const received: number[] = []

    // O que lança vem PRIMEIRO: se viesse depois, os outros já teriam
    // recebido e o teste passaria mesmo com a exceção derrubando a entrega.
    emitter.subscribe(broken)
    emitter.subscribe((event) => received.push(event.sequence))
    emitter.subscribe((event) => received.push(event.sequence * 10))

    expect(() => emitter.emit(COLLECTED)).not.toThrow()
    expect(received).toEqual([1, 10])

    // E o emissor continua de pé: o próximo evento sai com o número seguinte.
    emitter.emit(COLLECTED)
    expect(received).toEqual([1, 10, 2, 20])
  })

  it('hands a listener failure to the error handler instead of swallowing it', () => {
    const failures: Array<{ message: string; sequence: number }> = []
    const emitter = new ExamEventEmitter((error, event) => {
      failures.push({ message: (error as Error).message, sequence: event.sequence })
    })

    emitter.subscribe(broken)
    emitter.emit(COLLECTED)

    expect(failures).toEqual([{ message: 'listener is broken', sequence: 1 }])
  })

  it('reports to the console when no error handler was given, so no failure is silent', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})

    try {
      const emitter = new ExamEventEmitter()
      emitter.subscribe(broken)
      emitter.emit(COLLECTED)

      expect(spy).toHaveBeenCalledTimes(1)
      expect(String(spy.mock.calls[0][0])).toContain('sequence 1')
      expect((spy.mock.calls[0][1] as Error).message).toBe('listener is broken')
    } finally {
      spy.mockRestore()
    }
  })

  it('does not skip the next listener when one unsubscribes itself mid-emit', () => {
    const emitter = new ExamEventEmitter()
    const received: string[] = []

    // Um gateway que cancela a inscrição ao desconectar faz exatamente isto
    // se a desconexão chegar enquanto o evento está sendo entregue. Iterar a
    // lista viva faria o `splice` pular o inscrito seguinte.
    const unsubscribeSelf: () => void = emitter.subscribe(() => {
      received.push('first')
      unsubscribeSelf()
    })
    emitter.subscribe(() => received.push('second'))

    emitter.emit(COLLECTED)

    expect(received).toEqual(['first', 'second'])
    expect(emitter.listenerCount).toBe(1)
  })

  it('does not deliver to a listener that another listener unsubscribed mid-emit', () => {
    const emitter = new ExamEventEmitter()
    const received: string[] = []

    let unsubscribeSecond = (): void => {}
    emitter.subscribe(() => {
      received.push('first')
      unsubscribeSecond()
    })
    unsubscribeSecond = emitter.subscribe(() => received.push('second'))

    emitter.emit(COLLECTED)

    // Cancelado é cancelado: nem este evento. Uma cópia da lista sem a
    // reconferência entregaria a quem já tinha saído.
    expect(received).toEqual(['first'])
  })
})

describe('shared/events determinism', () => {
  // Os padrões estão escapados de propósito: o texto deste arquivo não casa
  // consigo mesmo, e por isso a varredura pode incluir o próprio spec — que
  // também não pode ter relógio.
  // Os tres ultimos padroes entraram depois de uma revisao apontar que a rede
  // tinha furo: sao os que alguem alcanca ao querer "so medir o tempo
  // direito", e nenhum deles estava coberto.
  //
  // Os padroes ficam escapados de proposito — a varredura inclui ESTE arquivo,
  // e escrever os nomes por extenso aqui faria o guarda acusar o proprio
  // comentario. Foi o que aconteceu na primeira tentativa, e e a prova mais
  // barata de que ele morde.
  const FORBIDDEN = [
    /Date\.now/,
    /new Date\(/,
    /Date\.parse/,
    /Math\.random/,
    /performance\.now/,
    /process\.hrtime/,
  ]

  it('has no clock and no randomness in any source of shared/events', () => {
    const files = readdirSync(__dirname).filter((name) => name.endsWith('.ts'))

    // Sem isto, apagar os arquivos faria o teste passar com a lista vazia —
    // o modo de falha que já produziu guardas verdes neste repositório.
    expect(files).toContain('exam-events.ts')
    expect(files).toContain('exam-events.spec.ts')

    const offenders = files.flatMap((name) => {
      const source = readFileSync(join(__dirname, name), 'utf8')
      return FORBIDDEN.filter((pattern) => pattern.test(source)).map(
        (pattern) => `${name} matches /${pattern.source}/`,
      )
    })

    expect(offenders).toEqual([])
  })

  it('keeps shared/events free of a framework and of the Node EventEmitter', () => {
    const source = readFileSync(join(__dirname, 'exam-events.ts'), 'utf8')
    expect(source).not.toMatch(/@nestjs/)
    expect(source).not.toMatch(/node:events/)
  })
})
