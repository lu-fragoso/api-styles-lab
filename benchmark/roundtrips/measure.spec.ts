import { describe, expect, it } from 'vitest'
import type { Exam } from '@shared/domain'
import { generateExams } from '@shared/seed/seed'
import {
  assertComposedViewIsComplete,
  assertLoaderChangedNothing,
  assertSameComposedView,
  measureRoundtrips,
  sortMostRecentFirst,
} from './measure'

// Pinos literais dos números publicados. Desigualdade não guarda nada: uma
// regressão de 5 para 50 idas e voltas passaria verde em `toBeGreaterThan(1)`,
// e foi exatamente assim que a medição de payload quase publicou um número
// errado. Os nomes ficam no topo para que o README tenha de onde copiar.
const REST_ROUNDTRIPS = 5
const GRAPHQL_ROUNDTRIPS = 1
const REST_BYTES = 3042
const GRAPHQL_BYTES = 500
const NAIVE_CALLS_FOR_FIFTY = 51
const BATCHED_CALLS_FOR_FIFTY = 2

describe('roundtrip measurement', () => {
  // `measureRoundtrips` sobe três servidores HTTP em processo e conta
  // requisições de verdade, então é cara. Uma execução serve todo o describe.
  let report: Awaited<ReturnType<typeof measureRoundtrips>>

  const load = async (): Promise<typeof report> => {
    report ??= await measureRoundtrips()
    return report
  }

  it('answers the composed view in one request against five', async () => {
    const { httpRoundtrips } = await load()
    expect(httpRoundtrips.rest).toBe(REST_ROUNDTRIPS)
    expect(httpRoundtrips.graphql).toBe(GRAPHQL_ROUNDTRIPS)
    // As requisições são listadas uma a uma: a contagem não é um número solto
    // que alguém escreveu, é o comprimento do que foi executado.
    expect(httpRoundtrips.restRequests).toHaveLength(REST_ROUNDTRIPS)
    expect(httpRoundtrips.graphqlRequests).toHaveLength(GRAPHQL_ROUNDTRIPS)
    expect(httpRoundtrips.graphqlRequests[0].request).toBe('POST /graphql')
  })

  it('measured both sides against the same composed view', async () => {
    const { sameDataGuard } = await load()
    expect(sameDataGuard.match).toBe(true)
    expect(sameDataGuard.restPatientId).toBe(sameDataGuard.graphqlPatientId)
    expect(sameDataGuard.restPreviousExamIds).toEqual(sameDataGuard.graphqlPreviousExamIds)
    expect(sameDataGuard.restPreviousExamIds).toHaveLength(3)
  })

  // A guarda acima só vale se ela souber falhar. Sem isto, `match: true` seria
  // um campo que diz "true" porque nada o contradiz, não porque foi verificado.
  it('refuses the measurement when the two sides saw different histories', () => {
    const rest = {
      patientId: 'PAT-0004',
      requesterCrm: 'CRM-10003',
      reportedBy: 'CRM-10000',
      previousExamIds: ['EXM-00164', 'EXM-00144', 'EXM-00124'],
    }
    expect(() => assertSameComposedView(rest, rest)).not.toThrow()
    expect(() =>
      assertSameComposedView(rest, { ...rest, previousExamIds: ['EXM-00004'] }),
    ).toThrow(/composed view mismatch on previousExams/)
    expect(() => assertSameComposedView(rest, { ...rest, patientId: 'PAT-0009' })).toThrow(
      /composed view mismatch on patientId/,
    )
    expect(() => assertSameComposedView(rest, { ...rest, reportedBy: 'CRM-19999' })).toThrow(
      /composed view mismatch on reportedBy/,
    )
  })

  // O achado que justifica a estratégia do lado REST: pedir `?limit=4` devolve
  // os mais ANTIGOS, porque o repositório corta em ordem de inserção. A
  // alternativa é EXECUTADA pela medição, não argumentada — e os ids que ela
  // devolve ficam no artefato para quem quiser conferir.
  it('records that the limit shortcut would have fetched the wrong exams', async () => {
    const { historyWindow, sameDataGuard } = await load()
    expect(historyWindow.rejectedAlternativeMatchesGraphql).toBe(false)
    expect(historyWindow.rejectedAlternativeIds).not.toEqual(sameDataGuard.graphqlPreviousExamIds)
    // O nível 2 não tem ordenação, então o cliente carrega tudo e ordena.
    expect(historyWindow.examsReturned).toBeGreaterThan(historyWindow.examsUsed)
    // O desperdício desconta o PRÓPRIO exame alvo: ele vem na listagem do
    // paciente e é descartado pela exclusão, mas não é over-fetch — é o exame
    // que o cliente está olhando. Daí `-1`, e não `returned - used`.
    expect(historyWindow.overFetchedExams).toBe(
      historyWindow.examsReturned - historyWindow.examsUsed - 1,
    )
  })

  it('sorts most recent first, breaking ties by id so the order is a contract', () => {
    // Todo exame criado por `requestExam` recebe a mesma data fixa — datas
    // repetidas são o caso normal aqui, não a exceção. Sem o desempate a
    // ordem viria da inserção no repositório, que não é contrato nenhum.
    const sameDate = (id: string): Exam =>
      ({ id, requestedAt: '2026-01-01T00:00:00.000Z' }) as Exam
    expect(sortMostRecentFirst([sameDate('EXM-1'), sameDate('EXM-3'), sameDate('EXM-2')])).toEqual([
      sameDate('EXM-3'),
      sameDate('EXM-2'),
      sameDate('EXM-1'),
    ])

    const exams = generateExams().filter((e) => e.patientId === 'PAT-0004')
    const sorted = sortMostRecentFirst(exams)
    expect(sorted[0].requestedAt > sorted[sorted.length - 1].requestedAt).toBe(true)
    // Não muta a entrada: o chamador mede a lista original depois.
    expect(exams[0].id).not.toBe(sorted[0].id)
  })

  it('rejects a target exam that cannot exercise the reportedBy traversal', () => {
    const exams = generateExams()
    const completed = exams.find((e) => e.result !== null)
    const pending = exams.find((e) => e.result === null)
    expect(() => assertComposedViewIsComplete(completed as Exam)).not.toThrow()
    expect(() => assertComposedViewIsComplete(pending as Exam)).toThrow(/has no result/)
  })

  // O DataLoader agrupa leituras; ele não pode mudar o que o cliente vê. Sem
  // esta comparação, "o loader economizou chamadas" e "o loader devolveu outra
  // coisa, mais barata" seriam indistinguíveis no resultado.
  it('refuses a loader build that answers a different body', () => {
    expect(() => assertLoaderChangedNothing('{"a":1}', '{"a":1}')).not.toThrow()
    expect(() => assertLoaderChangedNothing('{"a":1}', '{"a":2}')).toThrow(
      /answered a different body/,
    )
  })

  it('exposes the N+1 as one call per item, and the batching that removes it', async () => {
    const { repositoryCalls } = await load()
    const { listWithNestedPatient } = repositoryCalls
    expect(listWithNestedPatient.graphqlWithoutLoader.total).toBe(NAIVE_CALLS_FOR_FIFTY)
    expect(listWithNestedPatient.graphqlWithLoader.total).toBe(BATCHED_CALLS_FOR_FIFTY)
    // 1 + N, com N = o número de itens pedidos — não um número arbitrário.
    expect(listWithNestedPatient.graphqlWithoutLoader.byMethod['PatientRepository.get']).toBe(
      listWithNestedPatient.examsRequested,
    )
    // E a travessia roda por ITEM, não por paciente distinto: 50 chamadas para
    // 20 pacientes é o que torna o problema visível.
    expect(listWithNestedPatient.examsRequested).toBeGreaterThan(
      listWithNestedPatient.distinctPatients,
    )
  })

  // O número que contraria a conclusão fácil, e por isso o que mais precisa de
  // pino: nesta persistência o DataLoader derruba as CHAMADAS e sobe as LINHAS
  // lidas, porque os repositórios em memória não têm busca em lote por ids e a
  // única leitura que responde N chaves é `list()`, que varre tudo.
  it('records that batching costs rows here, even while it saves calls', async () => {
    const { composedView } = (await load()).repositoryCalls
    expect(composedView.graphqlWithLoader.total).toBeLessThan(
      composedView.graphqlWithoutLoader.total,
    )
    expect(composedView.graphqlWithLoader.rows).toBeGreaterThan(
      composedView.graphqlWithoutLoader.rows,
    )
    // Se um dia um repositório ganhar `getMany(ids)`, este teste falha — e
    // falhar é o comportamento certo: a ressalva do README terá deixado de
    // valer e o texto precisa ser reescrito junto.
    expect(composedView.graphqlWithLoader.byMethod['PatientRepository.list']).toBe(1)
  })

  it('scopes the loader to one request, so no stale data inflates the gain', async () => {
    const { perRequestIsolation } = (await load()).repositoryCalls
    // Contagens iguais = cache por requisição. A segunda menor significaria um
    // DataLoader de processo, servindo dado obsoleto e medindo um ganho falso.
    expect(perRequestIsolation.identical).toBe(true)
    expect(perRequestIsolation.secondRequest.total).toBe(perRequestIsolation.firstRequest.total)
    expect(perRequestIsolation.secondRequest.byMethod).toEqual(
      perRequestIsolation.firstRequest.byMethod,
    )
  })

  it('pins the measured byte counts and the two biases that run opposite ways', async () => {
    const { bytes } = await load()
    expect(bytes.rest).toBe(REST_BYTES)
    expect(bytes.graphql).toBe(GRAPHQL_BYTES)
    expect(bytes.ratio).toBe(Number((GRAPHQL_BYTES / REST_BYTES).toFixed(4)))

    // Viés contra o REST: 1.787 dos 3.042 bytes existem porque o nível 2 não
    // sabe dizer "os 3 mais recentes" e o cliente carrega o histórico inteiro.
    expect(bytes.missingSortOverheadBytes).toBe(bytes.rest - bytes.restIfHistoryWereThree)
    expect(bytes.missingSortOverheadBytes).toBeGreaterThan(0)
    // Segundo viés contra o REST: campos que o cliente não pediu. Medido
    // contra a linha de base JÁ corrigida da ordenação, e não contra o total
    // bruto — senão os dois vieses contariam o histórico inflado duas vezes e
    // somariam mais do que a diferença que existe. Assim eles DECOMPÕEM o
    // total em vez de se sobreporem.
    expect(bytes.unrequestedFieldOverheadBytes).toBe(
      bytes.restIfHistoryWereThree - bytes.restWithOnlyRequestedFields,
    )
    expect(
      bytes.missingSortOverheadBytes +
        bytes.unrequestedFieldOverheadBytes +
        bytes.restWithOnlyRequestedFields,
    ).toBe(bytes.rest)
    // Viés contra o GraphQL, e o único: `values` é lista de pares, não mapa.
    expect(bytes.pairListOverheadBytes).toBe(
      bytes.graphqlReserialized - bytes.graphqlWithMapValues,
    )
    expect(bytes.pairListOverheadBytes).toBeGreaterThan(0)
  })

  it('records only the node major, so a patch bump does not trip the CI diff guard', async () => {
    const { environment } = await load()
    expect(environment.node).toBe(process.version.split('.')[0])
    expect(environment.node).toMatch(/^v\d+$/)
    expect(environment.graphql).toMatch(/^\d+\.\d+\.\d+$/)
    expect(environment.apolloServer).toMatch(/^\d+\.\d+\.\d+$/)
    expect(environment.dataloader).toMatch(/^\d+\.\d+\.\d+$/)
  })

  it('produces identical output when measured twice in the same process', async () => {
    // Nome deliberadamente estreito, como no benchmark de payload: isto mede
    // idempotência IN-PROCESS. O guarda entre execuções é o
    // `git diff --exit-code benchmark/roundtrips/results.json` do CI.
    const first = await load()
    const second = await measureRoundtrips()
    expect(second).toEqual(first)
  })
})
