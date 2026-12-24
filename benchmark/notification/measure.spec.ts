import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ExamStatus } from '@shared/domain'
import { TRANSITIONS } from '../../01-rest/nivel-3/hateoas'
import {
  assertIntervalsDivideTheTimeline,
  assertObservedStatusesAreASubsequence,
  assertReachedTheFinalState,
  assertSameTransitions,
  describeTransition,
  measureNotification,
  summarisePolling,
  transitionPath,
  transitionSchedule,
  type PollObservation,
  type ScheduledTransition,
} from './measure'

// Pinos LITERAIS dos números publicados. Desigualdade não guarda nada: uma
// regressão de 24 para 240 requisições passa verde em `toBeGreaterThan(1)`, e
// a medição de payload deste repositório quase publicou um número errado
// exatamente assim. Os nomes ficam no topo para que o README tenha de onde
// copiar — todo número daquele arquivo sai de um destes ou de um campo do
// `results.json`.
const CYCLES = 24
const TRANSITION_COUNT = 3
const HEADLINE_REQUESTS = 24
const HEADLINE_BASELINE_REQUESTS = 1
const HEADLINE_REVEALING_REQUESTS = 3
const HEADLINE_NOTHING_NEW_REQUESTS = 20
const HEADLINE_WASTED_SHARE = 0.8333
const HEADLINE_POLL_BYTES = 8450
const HEADLINE_POLL_BYTES_WITHOUT_LINKS = 4424
const HEADLINE_DELAY_CYCLES = [1, 1, 1]
const PUSH_MESSAGES = 3
const PUSH_EVENT_BYTES = 304
const PUSH_SUBSCRIBE_BYTES = 20
const PUSH_SUBSCRIBED_BYTES = 21
const PUSH_TOTAL_BYTES = 345
const PUSH_DELAY_CYCLES = [0, 0, 0]
const REQUEST_RATIO = 0.125
const BYTE_RATIO = 0.0408
const BYTE_RATIO_WITHOUT_LINKS = 0.078

/** A varredura inteira, linha a linha: intervalo, requisições, requisições sem
 *  novidade, bytes, atraso por transição e transições jamais enxergadas. É a
 *  tabela do README. */
const INTERVAL_SWEEP: ReadonlyArray<{
  interval: number
  requests: number
  revealing: number
  nothingNew: number
  wasted: number
  bytes: number
  delays: (number | null)[]
  missed: number
}> = [
  { interval: 1, requests: 24, revealing: 3, nothingNew: 20, wasted: 0.8333, bytes: 8450, delays: [1, 1, 1], missed: 0 },
  { interval: 2, requests: 12, revealing: 3, nothingNew: 8, wasted: 0.6667, bytes: 4225, delays: [1, 1, 1], missed: 0 },
  { interval: 3, requests: 8, revealing: 3, nothingNew: 4, wasted: 0.5, bytes: 2880, delays: [2, 1, 3], missed: 0 },
  { interval: 4, requests: 6, revealing: 3, nothingNew: 2, wasted: 0.3333, bytes: 2160, delays: [3, 3, 3], missed: 0 },
  { interval: 6, requests: 4, revealing: 2, nothingNew: 1, wasted: 0.25, bytes: 1439, delays: [null, 1, 3], missed: 1 },
  { interval: 8, requests: 3, revealing: 2, nothingNew: 0, wasted: 0, bytes: 1127, delays: [null, 3, 7], missed: 1 },
  { interval: 12, requests: 2, revealing: 1, nothingNew: 0, wasted: 0, bytes: 719, delays: [null, null, 3], missed: 2 },
]

const PHASE_SWEEP: ReadonlyArray<{ offset: number; requests: number; delays: number[] }> = [
  { offset: 0, requests: 6, delays: [3, 3, 3] },
  { offset: 1, requests: 7, delays: [4, 4, 4] },
  { offset: 2, requests: 7, delays: [1, 1, 1] },
  { offset: 3, requests: 7, delays: [2, 2, 2] },
]
const PHASE_SWEEP_INTERVAL = 4
const PHASE_MIN_DELAY = 1
const PHASE_MAX_DELAY = 4
const PHASE_MEAN_DELAY = 2.5

const CLIENT_SWEEP: ReadonlyArray<{
  clients: number
  pollingRequests: number
  pollingBytes: number
  pushMessages: number
  pushBytes: number
}> = [
  { clients: 1, pollingRequests: 24, pollingBytes: 8450, pushMessages: 3, pushBytes: 345 },
  { clients: 5, pollingRequests: 120, pollingBytes: 42250, pushMessages: 15, pushBytes: 1725 },
  { clients: 10, pollingRequests: 240, pollingBytes: 84500, pushMessages: 30, pushBytes: 3450 },
]

const FILTER_CLIENTS = 10
const FILTERED_DELIVERY_READS = 30
const UNFILTERED_DELIVERY_READS = 0

const BODY_BYTES_BY_STATUS = {
  requested: 407,
  collected: 409,
  in_analysis: 408,
  completed: 312,
}
const BODY_BYTES_WITHOUT_LINKS = {
  requested: 184,
  collected: 184,
  in_analysis: 186,
  completed: 184,
}
const EVENT_BYTES = [100, 102, 102]
const BARRIERS_PER_CLIENT = 3
const BARRIER_BYTES_SENT = 54
const BARRIER_BYTES_RECEIVED = 171

const LIFECYCLE: ExamStatus[] = ['requested', 'collected', 'in_analysis', 'completed']

describe('notification measurement', () => {
  // `measureNotification` sobe três servidores em processo (a execução medida
  // e as duas do recorte controlado do filtro) e faz centenas de requisições
  // de verdade. Uma execução serve todo o describe.
  let report: Awaited<ReturnType<typeof measureNotification>>

  const load = async (): Promise<typeof report> => {
    report ??= await measureNotification()
    return report
  }

  it('derives the measured sequence from the TRANSITIONS table, not from a copy', async () => {
    const { scenario } = await load()
    // O caminho sai da tabela do nível 3 — a mesma que `PATCH /exams/:id/status`
    // aplica. Se alguém acrescentar um status ao domínio, este pino fica
    // vermelho, que é o comportamento certo: o número publicado mudou.
    expect(transitionPath('requested')).toEqual(['collected', 'in_analysis', 'completed'])
    expect(scenario.initialStatus).toBe('requested')
    expect(scenario.finalStatus).toBe('completed')
    expect(scenario.transitions).toHaveLength(TRANSITION_COUNT)
    expect(scenario.transitions.map(describeTransition)).toEqual([
      'requested->collected',
      'collected->in_analysis',
      'in_analysis->completed',
    ])
    // Os ciclos não são escritos à mão: saem do primeiro ciclo e do intervalo
    // entre transições declarados na medição.
    expect(scenario.transitions.map((transition) => transition.cycle)).toEqual([1, 5, 9])
    expect(scenario.cycles).toBe(CYCLES)
  })

  it('measured both sides against the same transitions, in the same run', async () => {
    const { sameTransitionsGuard } = await load()
    expect(sameTransitionsGuard.pushMatches).toBe(true)
    expect(sameTransitionsGuard.pollingIsASubsequence).toBe(true)
    expect(sameTransitionsGuard.appliedByPatch).toEqual(
      sameTransitionsGuard.derivedFromTransitionsTable,
    )
    // A `sequence` entra na comparação do push: sem ela, "recebeu os três
    // eventos" e "recebeu três eventos" seriam a mesma asserção.
    expect(sameTransitionsGuard.observedByPush).toEqual([
      'requested->collected#1',
      'collected->in_analysis#2',
      'in_analysis->completed#3',
    ])
    expect(sameTransitionsGuard.observedByPolling).toEqual(LIFECYCLE)
  })

  // As guardas acima só valem se souberem falhar. Sem estes testes,
  // `pushMatches: true` seria um campo que diz "true" porque nada o
  // contradiz, não porque foi verificado.
  it('refuses the measurement when a side did not see the transitions that were applied', () => {
    const expected = ['requested->collected#1', 'collected->in_analysis#2']
    expect(() => assertSameTransitions('push', expected, [...expected])).not.toThrow()
    // Um evento perdido.
    expect(() => assertSameTransitions('push', expected, [expected[0]])).toThrow(
      /expected 2 transitions and saw 1/,
    )
    // Um evento a mais.
    expect(() => assertSameTransitions('push', expected, [...expected, 'x->y#3'])).toThrow(
      /expected 2 transitions and saw 3/,
    )
    // A `sequence` errada, com a transição certa: o caso que só a sequence pega.
    expect(() =>
      assertSameTransitions('push', expected, ['requested->collected#4', expected[1]]),
    ).toThrow(/at position 0: expected requested->collected#1 and saw requested->collected#4/)
    // Fora de ordem.
    expect(() =>
      assertSameTransitions('push', expected, [expected[1], expected[0]]),
    ).toThrow(/at position 0/)
  })

  it('refuses a polling client that reports a state the exam never passed through', () => {
    expect(() =>
      assertObservedStatusesAreASubsequence(LIFECYCLE, ['requested', 'completed']),
    ).not.toThrow()
    // Fora de ordem: viu `completed` e depois `collected`.
    expect(() =>
      assertObservedStatusesAreASubsequence(LIFECYCLE, ['completed', 'collected']),
    ).toThrow(/polling observed collected out of order/)
    // Um estado repetido é o mesmo defeito: a subsequência consome a posição.
    expect(() =>
      assertObservedStatusesAreASubsequence(LIFECYCLE, ['collected', 'collected']),
    ).toThrow(/polling observed collected out of order/)
  })

  it('refuses a timeline too short for the slowest client to reach the final state', () => {
    expect(() => assertReachedTheFinalState('c', 'completed', LIFECYCLE)).not.toThrow()
    expect(() => assertReachedTheFinalState('c', 'completed', ['requested'])).toThrow(
      /polling client c ended at requested instead of completed/,
    )
    // A mensagem nomeia as DUAS causas possíveis. Verificado com uma mutação
    // que faz o cliente perguntar por outro exame: a guarda recusa, e quem lê
    // o erro precisa saber que "linha do tempo curta" não é a única hipótese.
    expect(() => assertReachedTheFinalState('c', 'completed', ['requested'])).toThrow(
      /did not watch the run that was applied/,
    )
  })

  it('refuses a poll interval that does not divide the timeline', () => {
    expect(() => assertIntervalsDivideTheTimeline(24, [1, 2, 3, 4, 6, 8, 12])).not.toThrow()
    expect(() => assertIntervalsDivideTheTimeline(24, [1, 5, 7])).toThrow(
      /poll intervals 5, 7 do not divide the 24-cycle timeline/,
    )
  })

  it('refuses a transition table that stops identifying a transition by its status', () => {
    const terminal = () => transitionPath('completed')
    // `completed` é terminal: o caminho é vazio, e `transitionSchedule` é quem
    // recusa medir um exame que já chegou ao fim.
    expect(terminal()).toEqual([])
    expect(() => transitionSchedule('completed')).toThrow(/starts at a terminal status/)
    // E a tabela real não tem ramo: se ganhar um, a função para em vez de
    // escolher em silêncio qual caminho medir.
    for (const status of Object.keys(TRANSITIONS) as ExamStatus[]) {
      expect(TRANSITIONS[status].length).toBeLessThanOrEqual(1)
    }
  })

  // ---------------------------------------------------------------------
  // (a) e (b): o custo de descobrir, no intervalo mais favorável ao polling
  // ---------------------------------------------------------------------

  it('pins what the fastest possible polling costs to discover three transitions', async () => {
    const { headline } = await load()
    expect(headline.pollIntervalCycles).toBe(1)
    expect(headline.clients).toBe(1)
    expect(headline.polling.requests).toBe(HEADLINE_REQUESTS)
    expect(headline.polling.baselineRequests).toBe(HEADLINE_BASELINE_REQUESTS)
    expect(headline.polling.requestsThatRevealedAChange).toBe(HEADLINE_REVEALING_REQUESTS)
    expect(headline.polling.requestsWithNothingNew).toBe(HEADLINE_NOTHING_NEW_REQUESTS)
    expect(headline.polling.wastedRequestShare).toBe(HEADLINE_WASTED_SHARE)
    expect(headline.polling.bytes).toBe(HEADLINE_POLL_BYTES)
    // As três parcelas somam o total: sem isto, "20 sem novidade" poderia
    // conviver com qualquer contagem de requisições.
    expect(
      headline.polling.baselineRequests +
        headline.polling.requestsThatRevealedAChange +
        headline.polling.requestsWithNothingNew,
    ).toBe(headline.polling.requests)
  })

  it('pins that polling never discovers in zero cycles, even at interval 1', async () => {
    const { headline } = await load()
    expect(headline.polling.delayCycles).toEqual(HEADLINE_DELAY_CYCLES)
    // O piso é UM ciclo, e é o que o modelo de fases produz: a mudança cai
    // logo depois da pergunta daquele ciclo. Um atraso zero aqui significaria
    // que o cliente perguntou no instante exato da transição — coincidência,
    // não propriedade. Se a ordem das fases for invertida, este pino cai.
    expect(headline.polling.delayCycles.every((delay) => delay === 1)).toBe(true)
    expect(headline.polling.transitionsMissed).toBe(0)
  })

  it('pins that push spends no polling cycle and no request to discover the same three', async () => {
    const { headline } = await load()
    expect(headline.push.connections).toBe(1)
    expect(headline.push.messages).toBe(PUSH_MESSAGES)
    expect(headline.push.delayCycles).toEqual(PUSH_DELAY_CYCLES)
    expect(headline.push.transitionsMissed).toBe(0)
    // O atraso zero é LIDO: é o ciclo em que a mensagem chegou menos o ciclo
    // da transição, e a mensagem é esperada dentro da fase B do próprio ciclo.
    // Se a entrega escorregasse para o ciclo seguinte, viria 1 aqui.
    expect(headline.push.delayCycles).toHaveLength(TRANSITION_COUNT)
    expect(headline.requestRatio).toBe(REQUEST_RATIO)
    expect(headline.byteRatio).toBe(BYTE_RATIO)
    expect(headline.requestRatio).toBe(
      Number((headline.push.messages / headline.polling.requests).toFixed(4)),
    )
  })

  it('pins the bytes of both sides, and how much of the polling side is HATEOAS', async () => {
    const { bytes, headline } = await load()
    expect(bytes.pollBodyBytesByStatus).toEqual(BODY_BYTES_BY_STATUS)
    expect(bytes.pollBodyBytesByStatusWithoutLinks).toEqual(BODY_BYTES_WITHOUT_LINKS)
    expect(bytes.eventBytesByTransition).toEqual(EVENT_BYTES)
    expect(bytes.subscribeBytes).toBe(PUSH_SUBSCRIBE_BYTES)
    expect(bytes.subscribedBytes).toBe(PUSH_SUBSCRIBED_BYTES)
    expect(headline.push.eventBytes).toBe(PUSH_EVENT_BYTES)
    expect(headline.push.eventBytes).toBe(EVENT_BYTES.reduce((a, b) => a + b, 0))
    // O total do push inclui a inscrição e a confirmação: a conexão não entra
    // de graça na comparação.
    expect(headline.push.totalBytes).toBe(PUSH_TOTAL_BYTES)
    expect(headline.push.totalBytes).toBe(
      PUSH_EVENT_BYTES + PUSH_SUBSCRIBE_BYTES + PUSH_SUBSCRIBED_BYTES,
    )
    // E o viés que corre CONTRA o polling, quantificado: 4.026 dos 8.450 bytes
    // são `_links` do nível 3, que já têm a sua própria medição em
    // `benchmark/payload/`. Mesmo descontando tudo, a razão continua abaixo de
    // 0,08.
    expect(bytes.headlinePollBytes).toBe(HEADLINE_POLL_BYTES)
    expect(bytes.headlinePollBytesWithoutLinks).toBe(HEADLINE_POLL_BYTES_WITHOUT_LINKS)
    expect(bytes.hateoasOverheadBytes).toBe(HEADLINE_POLL_BYTES - HEADLINE_POLL_BYTES_WITHOUT_LINKS)
    expect(bytes.headlineByteRatioWithoutLinks).toBe(BYTE_RATIO_WITHOUT_LINKS)
  })

  // O aparato de medição tem um custo, e ele não pode ser creditado nem
  // debitado a nenhum dos dois estilos. Sem este pino, as 3 barreiras por
  // cliente poderiam migrar para dentro de `push.totalBytes` e ninguém notaria
  // — seriam 225 bytes a mais do lado que a conclusão favorece.
  it('keeps the measurement apparatus out of every number attributed to push', async () => {
    const { bytes, headline } = await load()
    const apparatus = bytes.measurementApparatus
    expect(apparatus.barriersPerClient).toBe(BARRIERS_PER_CLIENT)
    expect(apparatus.barrierBytesSentPerClient).toBe(BARRIER_BYTES_SENT)
    expect(apparatus.barrierBytesReceivedPerClient).toBe(BARRIER_BYTES_RECEIVED)
    // Uma barreira por transição: ela é o que torna "o evento não chegou"
    // observável sem relógio e sem o benchmark pendurar.
    expect(apparatus.barriersPerClient).toBe(TRANSITION_COUNT)
    // E nada disso está no total do push.
    expect(headline.push.totalBytes).toBe(
      PUSH_EVENT_BYTES + PUSH_SUBSCRIBE_BYTES + PUSH_SUBSCRIBED_BYTES,
    )
    expect(headline.push.totalBytes).toBeLessThan(
      headline.push.totalBytes + apparatus.barrierBytesSentPerClient,
    )
  })

  // ---------------------------------------------------------------------
  // O parâmetro livre: o intervalo de polling
  // ---------------------------------------------------------------------

  it('publishes the whole interval sweep, because the interval picks the answer', async () => {
    const { intervalSweep } = await load()
    expect(intervalSweep.rows).toHaveLength(INTERVAL_SWEEP.length)
    for (const [index, expected] of INTERVAL_SWEEP.entries()) {
      const row = intervalSweep.rows[index]
      expect(row.pollIntervalCycles).toBe(expected.interval)
      expect(row.requests).toBe(expected.requests)
      expect(row.requestsThatRevealedAChange).toBe(expected.revealing)
      expect(row.requestsWithNothingNew).toBe(expected.nothingNew)
      expect(row.wastedRequestShare).toBe(expected.wasted)
      expect(row.bytes).toBe(expected.bytes)
      expect(row.delayCycles).toEqual(expected.delays)
      expect(row.transitionsMissed).toBe(expected.missed)
      // Cada intervalo divide a linha do tempo, então a contagem é exata.
      expect(row.requests).toBe(CYCLES / expected.interval)
    }
    // O push é o mesmo em toda a varredura: ele não tem intervalo.
    expect(intervalSweep.push.messages).toBe(PUSH_MESSAGES)
    expect(intervalSweep.push.transitionsMissed).toBe(0)
  })

  // O achado que a conclusão fácil ("push descobre mais cedo") esconde: a
  // partir do ponto em que o intervalo alcança o espaço entre transições, o
  // cliente de polling não chega atrasado — ele NÃO VÊ o estado intermediário.
  it('records that a slow poller stops seeing intermediate states, not just sees them late', async () => {
    const { intervalSweep, scenario } = await load()
    const gap = scenario.cyclesBetweenTransitions
    expect(gap).toBe(4)

    const byInterval = new Map(
      intervalSweep.rows.map((row) => [row.pollIntervalCycles, row]),
    )
    // Até o espaço entre transições, nada se perde...
    for (const interval of [1, 2, 3, 4]) {
      expect(byInterval.get(interval)?.transitionsMissed).toBe(0)
      expect(byInterval.get(interval)?.transitionsObserved).toBe(TRANSITION_COUNT)
    }
    // ...e depois dele, sim — e não aos poucos: o cliente de intervalo 12
    // enxerga UM dos três estados por que o exame passou.
    expect(byInterval.get(6)?.transitionsMissed).toBe(1)
    expect(byInterval.get(8)?.transitionsMissed).toBe(1)
    expect(byInterval.get(12)?.transitionsMissed).toBe(2)
    // E o que ele perde é o COMEÇO da sequência, não o fim: o estado final
    // sobrevive porque é terminal. É a distinção entre "polling entrega
    // estado" e "push entrega transições".
    expect(byInterval.get(12)?.delayCycles).toEqual([null, null, 3])
  })

  // A taxa de desperdício anda ao CONTRÁRIO da descoberta, e publicar só ela
  // seria publicar a metade favorável: o intervalo 12 desperdiça 0% das
  // requisições e perde dois terços das transições.
  it('records that the waste rate falls exactly when the discovery rate falls', async () => {
    const { intervalSweep } = await load()
    const rows = intervalSweep.rows
    for (let index = 1; index < rows.length; index += 1) {
      expect(rows[index].wastedRequestShare).toBeLessThanOrEqual(rows[index - 1].wastedRequestShare)
      expect(rows[index].requests).toBeLessThan(rows[index - 1].requests)
    }
    const slowest = rows[rows.length - 1]
    expect(slowest.wastedRequestShare).toBe(0)
    expect(slowest.transitionsObserved).toBe(1)
  })

  it('measures the cost of the phase assumption instead of arguing about it', async () => {
    const { phaseSweep } = await load()
    expect(phaseSweep.pollIntervalCycles).toBe(PHASE_SWEEP_INTERVAL)
    expect(phaseSweep.rows).toHaveLength(PHASE_SWEEP.length)
    for (const [index, expected] of PHASE_SWEEP.entries()) {
      expect(phaseSweep.rows[index].offsetCycles).toBe(expected.offset)
      expect(phaseSweep.rows[index].requests).toBe(expected.requests)
      expect(phaseSweep.rows[index].delayCycles).toEqual(expected.delays)
    }
    expect(phaseSweep.minDelayCycles).toBe(PHASE_MIN_DELAY)
    expect(phaseSweep.maxDelayCycles).toBe(PHASE_MAX_DELAY)
    expect(phaseSweep.meanDelayCycles).toBe(PHASE_MEAN_DELAY)
    // O atraso vai de 1 a `intervalo` ciclos, e a média é (intervalo + 1) / 2 —
    // medido sobre os quatro alinhamentos, não deduzido.
    expect(phaseSweep.maxDelayCycles).toBe(PHASE_SWEEP_INTERVAL)
    expect(phaseSweep.meanDelayCycles).toBe((PHASE_SWEEP_INTERVAL + 1) / 2)
    // E o alinhamento que a manchete usa (deslocamento 0) não é o melhor caso:
    // o deslocamento 2 descobre em 1 ciclo e o 0 descobre em 3.
    expect(phaseSweep.rows[0].delayCycles).not.toEqual([
      PHASE_MIN_DELAY,
      PHASE_MIN_DELAY,
      PHASE_MIN_DELAY,
    ])
  })

  // ---------------------------------------------------------------------
  // (c) mais de um cliente
  // ---------------------------------------------------------------------

  it('pins that messages and bytes multiply by client on BOTH sides', async () => {
    const { clientSweep } = await load()
    expect(clientSweep.rows).toHaveLength(CLIENT_SWEEP.length)
    for (const [index, expected] of CLIENT_SWEEP.entries()) {
      const row = clientSweep.rows[index]
      expect(row.clients).toBe(expected.clients)
      expect(row.pollingRequests).toBe(expected.pollingRequests)
      expect(row.pollingBytes).toBe(expected.pollingBytes)
      expect(row.pushMessages).toBe(expected.pushMessages)
      expect(row.pushBytes).toBe(expected.pushBytes)
      // Linear dos dois lados: exatamente K vezes a linha de um cliente. Dizer
      // que "o push não multiplica" seria falso e está pinado como falso.
      expect(row.pollingRequests).toBe(CLIENT_SWEEP[0].pollingRequests * expected.clients)
      expect(row.pushMessages).toBe(CLIENT_SWEEP[0].pushMessages * expected.clients)
      // E por isso as razões não mudam com o número de clientes.
      expect(row.requestRatio).toBe(REQUEST_RATIO)
      expect(row.byteRatio).toBe(BYTE_RATIO)
    }
  })

  it('pins the asymmetry that is NOT linear: who reads the source, and how often', async () => {
    const { clientSweep, repositoryReads } = await load()
    // O polling lê a origem uma vez por pergunta e por cliente...
    expect(repositoryReads.pollingReadsPerRequest).toBe(1)
    for (const row of clientSweep.rows) {
      expect(row.pollingRepositoryReads).toBe(row.pollingRequests)
      // ...e a entrega do push não lê nada: o evento já carrega a transição.
      expect(row.pushRepositoryReads).toBe(UNFILTERED_DELIVERY_READS)
    }
    // A origem é lida uma vez por transição, dentro do próprio `PATCH`, para
    // 10 inscritos — o mesmo que para 1.
    // `transitionReads` vem de uma execução SEM CLIENTE NENHUM, então esta
    // asserção TEM estado vermelho: uma leitura a mais no caminho do `PATCH`
    // move este número e não o de entrega — o lado culpado é o lado certo.
    // A versão anterior derivava o campo de uma subtração que se cancelava, e
    // fixava `transitions.length` contra `transitions.length`.
    expect(repositoryReads.transitionReads).toBe(TRANSITION_COUNT)
    expect(repositoryReads.transitionReadsPerTransition).toBe(1)
    expect(repositoryReads.pushDeliveryReadsUnfiltered).toBe(UNFILTERED_DELIVERY_READS)
    // 240 leituras contra 3, com 10 clientes.
    expect(clientSweep.rows[2].pollingRepositoryReads).toBe(240)
  })

  // A ressalva que o plano não previu e a medição encontrou: "o push lê a
  // origem uma vez" vale para inscritos SEM filtro. Com filtro, o gateway
  // resolve o `patientId` lendo o exame — uma leitura por evento e por
  // cliente.
  it('records that the patient filter puts the per-client read back on the push side', async () => {
    const { filterCost } = (await load()).repositoryReads
    expect(filterCost.clients).toBe(FILTER_CLIENTS)
    expect(filterCost.events).toBe(TRANSITION_COUNT)
    expect(filterCost.unfilteredDeliveryReads).toBe(UNFILTERED_DELIVERY_READS)
    expect(filterCost.filteredDeliveryReads).toBe(FILTERED_DELIVERY_READS)
    expect(filterCost.readsPerEventPerFilteredClient).toBe(1)
    // 30 = 10 clientes × 3 eventos. Se o gateway passar a resolver o filtro
    // sem ir ao repositório (um `patientId` no evento, por exemplo), este pino
    // fica vermelho — e deve ficar: a ressalva do README terá deixado de valer.
    expect(filterCost.filteredDeliveryReads).toBe(FILTER_CLIENTS * TRANSITION_COUNT)
  })

  it('names the cost push charges that none of these numbers show', async () => {
    const { connectionCost } = await load()
    // O polling paga um par de cabeçalhos HTTP por pergunta; o push paga um,
    // no upgrade. Nenhum dos dois está nos bytes medidos — e a omissão corre
    // CONTRA o push, que é a direção conservadora.
    expect(connectionCost.pollingHttpExchanges).toBe(HEADLINE_REQUESTS)
    expect(connectionCost.pushHttpExchanges).toBe(1)
    // As transições são o custo compartilhado: os mesmos três `PATCH`
    // alimentaram os dois lados, e não entram em contagem nenhuma.
    expect(connectionCost.transitionRequests).toBe(TRANSITION_COUNT)
    // Duas metades da ressalva estão fixadas por teste no spec do gateway; a
    // terceira NÃO está, e o artefato diz isso em vez de implicar o contrário.
    expect(connectionCost.pinnedByTest).toHaveLength(2)
    expect(connectionCost.notPinned).toHaveLength(1)
    expect(connectionCost.notPinned[0]).toMatch(/backpressure/)
  })

  // ---------------------------------------------------------------------
  // A redução, testada sem servidor
  // ---------------------------------------------------------------------

  it('counts a request as revealing only when it answers a status the client had not seen', () => {
    const transitions: ScheduledTransition[] = [
      { index: 1, cycle: 1, from: 'requested', to: 'collected' },
      { index: 2, cycle: 5, from: 'collected', to: 'in_analysis' },
    ]
    const poll = (cycle: number, status: ExamStatus): PollObservation => ({
      cycle,
      status,
      bytes: 10,
      bytesWithoutLinks: 4,
    })
    const summary = summarisePolling(
      [
        poll(0, 'requested'),
        poll(1, 'requested'),
        poll(2, 'collected'),
        poll(3, 'collected'),
        poll(6, 'in_analysis'),
      ],
      transitions,
    )

    expect(summary.requests).toBe(5)
    expect(summary.baselineRequests).toBe(1)
    expect(summary.requestsThatRevealedAChange).toBe(2)
    expect(summary.requestsWithNothingNew).toBe(2)
    expect(summary.bytes).toBe(50)
    expect(summary.observedStatuses).toEqual(['requested', 'collected', 'in_analysis'])
    // Atraso = ciclo da descoberta menos ciclo da transição.
    expect(summary.delayCycles).toEqual([1, 1])
    expect(summary.transitionsMissed).toBe(0)
  })

  it('reports a transition as missed, not as late, when its state was overwritten before the next poll', () => {
    const transitions: ScheduledTransition[] = [
      { index: 1, cycle: 1, from: 'requested', to: 'collected' },
      { index: 2, cycle: 5, from: 'collected', to: 'in_analysis' },
    ]
    // Um cliente que só perguntou nos ciclos 0 e 6: `collected` existiu e ele
    // nunca viu. Um resumo que creditasse a descoberta de `in_analysis` à
    // primeira transição publicaria "2 descobertas" para um cliente que viu
    // uma — e é o defeito que `null` existe para tornar visível.
    const summary = summarisePolling(
      [
        { cycle: 0, status: 'requested', bytes: 10, bytesWithoutLinks: 4 },
        { cycle: 6, status: 'in_analysis', bytes: 10, bytesWithoutLinks: 4 },
      ],
      transitions,
    )
    expect(summary.delayCycles).toEqual([null, 1])
    expect(summary.transitionsObserved).toBe(1)
    expect(summary.transitionsMissed).toBe(1)
    expect(summary.requestsThatRevealedAChange).toBe(1)
  })

  it('produces identical output when measured twice in the same process', async () => {
    // Nome deliberadamente estreito, como nos outros dois benchmarks: isto
    // mede idempotência IN-PROCESS. O guarda entre execuções é o
    // `git diff --exit-code benchmark/notification/results.json` do CI.
    const first = await load()
    const second = await measureNotification()
    expect(second).toEqual(first)
  })

  it('publishes a results.json whose every number came from this measurement', async () => {
    const versioned = JSON.parse(
      readFileSync(join(__dirname, 'results.json'), 'utf8'),
    ) as Awaited<ReturnType<typeof measureNotification>>
    // O artefato versionado é o que o CI compara. Se ele divergir da medição,
    // o README está citando um arquivo que ninguém regerou.
    expect(versioned).toEqual(await load())
  })
})

describe('benchmark/notification determinism', () => {
  // `setTimeout`/`setInterval` entram na lista junto com o relógio, e por duas
  // razões diferentes: como régua, porque "O problema do tempo" proíbe
  // milissegundo em artefato versionado; como espera, porque um benchmark que
  // espera "tempo suficiente" publica um número que depende da carga da
  // máquina. A espera aqui é por evento, e a rede de segurança é o timeout do
  // vitest, que não precisa ser escrito.
  //
  // Os padrões estão escapados de propósito: o texto deste arquivo não casa
  // consigo mesmo, e por isso a varredura inclui o próprio spec.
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

  const SOURCES = ['measure.ts', 'run.ts', 'measure.spec.ts']

  it('has no clock, no randomness and no timed waiting in any source of benchmark/notification', () => {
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

  it('keeps every field of results.json free of anything a clock could have written', () => {
    const source = readFileSync(join(__dirname, 'results.json'), 'utf8')
    // Uma data ISO ou um epoch em milissegundos no artefato mata o
    // `git diff --exit-code` do CI a cada execução. O seed TEM datas
    // (`requestedAt`), e por isso nenhum corpo de exame entra no relatório —
    // só contagens e bytes.
    expect(source).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/)
    expect(source).not.toMatch(/\b1[6-9]\d{11}\b/)
  })
})
