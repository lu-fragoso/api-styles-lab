/** AS GUARDAS DE MESMOS DADOS.
 *
 *  Os quatro cenários deste benchmark medem, em tempo, exatamente o que
 *  outros três benchmarks deste repositório já mediram em outra unidade:
 *
 *  | Cenário | Mede em tempo o que … mediu em … |
 *  |---|---|
 *  | A | `benchmark/payload/` mediu em bytes — o mesmo exame |
 *  | B | `benchmark/payload/` mediu em bytes — os mesmos 50 exames |
 *  | C | `benchmark/roundtrips/` mediu em requisições — a mesma visão composta |
 *  | D | `benchmark/notification/` mediu em ciclos — a mesma transição |
 *
 *  Se "os mesmos 50 exames" ou "a mesma visão composta" deixarem de ser os
 *  mesmos, os dois artefatos passam a falar de coisas diferentes com as
 *  mesmas palavras, e o leitor que os cruzar vai errar. É o defeito que
 *  `assertSameComposedView` existe para impedir em
 *  `benchmark/roundtrips/measure.ts`, e estas funções são o mesmo dispositivo
 *  do lado do relógio.
 *
 *  Nenhuma função deste arquivo lê relógio, rede, disco ou processo. Tudo que
 *  entra vem por parâmetro — o publicado de um lado, o observado do outro —,
 *  e é por isso que `same-data.spec.ts` as testa sem subir serviço nenhum.
 *
 *  Todas LANÇAM. Nenhuma devolve `false` para o chamador decidir: uma guarda
 *  cujo resultado pode ser ignorado é uma guarda opcional, e este benchmark
 *  já publica um artefato sem guarda de diff — não pode também ter guardas
 *  que alguém esquece de conferir.
 */

// ---------------------------------------------------------------------------
// Navegação defensiva pelos artefatos irmãos
//
// Os três `results.json` lidos aqui são versionados e estão sob
// `git diff --exit-code` no CI, mas nada impede que a FORMA deles mude numa
// task futura. Um acesso otimista devolveria `undefined`, a comparação
// `undefined === undefined` passaria, e a guarda publicaria verde sobre dados
// que ninguém conferiu — exatamente a classe de teste que passa pelo motivo
// errado.
// ---------------------------------------------------------------------------

function at(value: unknown, path: readonly (string | number)[], where: string): unknown {
  let current: unknown = value
  for (let i = 0; i < path.length; i += 1) {
    const key = path[i] as string | number
    if (current === null || current === undefined || typeof current !== 'object') {
      throw new Error(
        `${where}: cannot read \`${path.slice(0, i + 1).join('.')}\` — ` +
          `\`${path.slice(0, i).join('.') || '(root)'}\` is ${String(current)}`,
      )
    }
    current = (current as Record<string | number, unknown>)[key]
  }
  return current
}

export function readString(value: unknown, path: readonly (string | number)[], where: string): string {
  const found = at(value, path, where)
  if (typeof found !== 'string' || found === '') {
    throw new Error(`${where}: \`${path.join('.')}\` is not a non-empty string (${String(found)})`)
  }
  return found
}

export function readStringList(
  value: unknown,
  path: readonly (string | number)[],
  where: string,
): readonly string[] {
  const found = at(value, path, where)
  if (!Array.isArray(found) || found.length === 0) {
    throw new Error(`${where}: \`${path.join('.')}\` is not a non-empty array`)
  }
  return found.map((item, index) => {
    if (typeof item !== 'string' || item === '') {
      throw new Error(`${where}: \`${path.join('.')}[${index}]\` is not a non-empty string`)
    }
    return item
  })
}

// ---------------------------------------------------------------------------
// A — o mesmo exame de `benchmark/payload/`
//
// Esta guarda chegou DEPOIS das outras três, e a ausência dela era um buraco
// real: o cenário A carregava `EXM-00001` como constante escrita à mão, com um
// comentário dizendo "o mesmo exame do benchmark/payload/". Um comentário não
// é guarda. Se aquele artefato passasse a medir outro exame — ou se o seed
// mudasse —, as duas medições continuariam dizendo "ler um exame" sobre exames
// diferentes, e nada ficaria vermelho. É exatamente o defeito que
// `assertSameListing` impede no cenário B, e ele não tinha par no A.
// ---------------------------------------------------------------------------

/** O id do cenário A de `benchmark/payload/results.json`.
 *
 *  O cenário é escolhido por `restShape === 'single'`, pelo mesmo motivo que
 *  `readPublishedListing` escolhe por `'array'`: `benchmark/payload/measure.ts`
 *  trata `restShape` como parâmetro EXPLÍCITO justamente porque inferir pelo
 *  tamanho confundiria "endpoint de recurso único" com "lista de um elemento".
 *  Escolher aqui por `sampleIds.length === 1` reintroduziria essa inferência —
 *  e, pior, acertaria por acaso enquanto a lista do outro cenário tivesse mais
 *  de um item. */
export function readPublishedReadOne(payloadResults: unknown): string {
  const where = 'benchmark/payload/results.json'
  const scenarios = at(payloadResults, ['scenarios'], where)
  if (!Array.isArray(scenarios)) {
    throw new Error(`${where}: \`scenarios\` is not an array`)
  }
  const matching = scenarios.filter(
    (scenario) =>
      scenario !== null &&
      typeof scenario === 'object' &&
      (scenario as { restShape?: unknown }).restShape === 'single',
  )
  if (matching.length !== 1) {
    throw new Error(
      `${where}: expected exactly one scenario with restShape 'single', found ${matching.length}`,
    )
  }
  const ids = readStringList(matching[0], ['sampleIds'], where)
  if (ids.length !== 1) {
    throw new Error(
      `${where}: the 'single' scenario published ${ids.length} sampleIds — ` +
        '"ler um exame" needs exactly one, and picking the first of several would ' +
        'silently measure a different exam than the one those bytes describe',
    )
  }
  return ids[0] as string
}

/** O exame que o serviço devolveu tem de ser o exame cujos bytes o outro
 *  benchmark publicou.
 *
 *  O que ela pega é silencioso: um `GET /exams/:id` apontado para um exame
 *  diferente responde 200, depressa, com um corpo perfeitamente válido. A
 *  mediana sairia plausível e as verificações ficariam verdes — elas conferem
 *  o id PEDIDO, e aqui o que se confere é o id PUBLICADO do outro lado. */
export function assertSameReadOne(
  published: string,
  observed: string,
  context: { readonly publishedIn: string; readonly observedFrom: string },
): void {
  if (published !== observed) {
    throw new Error(
      `read-one mismatch (${context.publishedIn} vs ${context.observedFrom}): ` +
        `${context.publishedIn} published ${published} and ${context.observedFrom} ` +
        `answered ${observed}`,
    )
  }
}

// ---------------------------------------------------------------------------
// B — os mesmos 50 exames de `benchmark/payload/`
// ---------------------------------------------------------------------------

/** Os ids do cenário B de `benchmark/payload/results.json`.
 *
 *  O cenário é escolhido por `restShape === 'array'` e não pelo índice do
 *  array nem pelo tamanho da lista: `benchmark/payload/measure.ts` trata
 *  `restShape` como parâmetro EXPLÍCITO justamente porque inferir pelo
 *  tamanho confundiria "endpoint de recurso único" com "lista de um
 *  elemento". Escolher aqui por `sampleIds.length === 50` reintroduziria a
 *  inferência que aquele arquivo recusou. */
export function readPublishedListing(payloadResults: unknown): readonly string[] {
  const scenarios = at(payloadResults, ['scenarios'], 'benchmark/payload/results.json')
  if (!Array.isArray(scenarios)) {
    throw new Error('benchmark/payload/results.json: `scenarios` is not an array')
  }
  const matching = scenarios.filter(
    (scenario) =>
      scenario !== null &&
      typeof scenario === 'object' &&
      (scenario as { restShape?: unknown }).restShape === 'array',
  )
  if (matching.length !== 1) {
    throw new Error(
      `benchmark/payload/results.json: expected exactly one scenario with restShape 'array', ` +
        `found ${matching.length}`,
    )
  }
  return readStringList(matching[0], ['sampleIds'], 'benchmark/payload/results.json')
}

/** A lista que o serviço devolveu tem de ser, item a item e na ordem, a lista
 *  que o outro benchmark publicou.
 *
 *  Comparar só o TAMANHO passaria por `?limit=50` devolvendo outros 50
 *  exames — e aí `benchmark/payload/` estaria medindo bytes de um conjunto e
 *  este aqui tempo de outro, com o mesmo rótulo "cenário B". */
export function assertSameListing(
  published: readonly string[],
  observed: readonly string[],
  context: { readonly publishedIn: string; readonly observedFrom: string },
): void {
  const where = `listing mismatch (${context.publishedIn} vs ${context.observedFrom})`
  if (published.length !== observed.length) {
    throw new Error(
      `${where}: ${context.publishedIn} published ${published.length} exams and ` +
        `${context.observedFrom} answered ${observed.length}`,
    )
  }
  for (let i = 0; i < published.length; i += 1) {
    if (published[i] !== observed[i]) {
      throw new Error(
        `${where}: at position ${i}, ${context.publishedIn} has ${String(published[i])} and ` +
          `${context.observedFrom} answered ${String(observed[i])}`,
      )
    }
  }
}

// ---------------------------------------------------------------------------
// C — a mesma visão composta de `benchmark/roundtrips/`
// ---------------------------------------------------------------------------

export interface ComposedView {
  readonly examId: string
  readonly patientId: string
  readonly requesterCrm: string
  readonly reportedBy: string
  readonly previousExamIds: readonly string[]
}

export interface PublishedComposedScenario extends ComposedView {
  /** A consulta GraphQL, palavra por palavra. Ela é LIDA do artefato e
   *  passada ao k6, em vez de reescrita no cenário: uma consulta reescrita é
   *  a forma mais fácil de medir outra visão com o mesmo nome. */
  readonly graphqlQuery: string
  /** As cinco requisições que o lado REST precisa fazer, na ordem. */
  readonly restRequests: readonly string[]
}

export function readPublishedComposedScenario(
  roundtripsResults: unknown,
): PublishedComposedScenario {
  const where = 'benchmark/roundtrips/results.json'
  const requests = at(roundtripsResults, ['httpRoundtrips', 'restRequests'], where)
  if (!Array.isArray(requests) || requests.length === 0) {
    throw new Error(`${where}: \`httpRoundtrips.restRequests\` is not a non-empty array`)
  }
  return {
    examId: readString(roundtripsResults, ['scenario', 'examId'], where),
    patientId: readString(roundtripsResults, ['scenario', 'patientId'], where),
    requesterCrm: readString(roundtripsResults, ['scenario', 'requesterCrm'], where),
    reportedBy: readString(roundtripsResults, ['scenario', 'reportedByCrm'], where),
    previousExamIds: readStringList(roundtripsResults, ['scenario', 'previousExamIds'], where),
    graphqlQuery: readString(roundtripsResults, ['scenario', 'graphqlQuery'], where),
    restRequests: requests.map((request, index) =>
      readString(request, ['request'], `${where} httpRoundtrips.restRequests[${index}]`),
    ),
  }
}

/** A guarda central do cenário C, e o mesmo dispositivo de
 *  `assertSameComposedView` em `benchmark/roundtrips/measure.ts`.
 *
 *  Lá ela compara os dois LADOS da mesma execução; aqui ela compara o que os
 *  serviços respondem HOJE com o que aquele benchmark publicou. Os modos de
 *  falha que ela pega são reais e silenciosos: o `ExamRepository.list` corta
 *  em ordem de inserção enquanto `Exam.previousExams` ordena por
 *  `requestedAt` decrescente, então um recorte de histórico diferente dos
 *  dois lados devolve três exames plausíveis e errados. */
export function assertSameComposedView(published: ComposedView, observed: ComposedView): void {
  const mismatch = (field: string, a: string, b: string): Error =>
    new Error(
      `composed view mismatch on ${field}: benchmark/roundtrips published ${a} and the ` +
        `services answered ${b}`,
    )

  if (published.examId !== observed.examId) {
    throw mismatch('examId', published.examId, observed.examId)
  }
  if (published.patientId !== observed.patientId) {
    throw mismatch('patientId', published.patientId, observed.patientId)
  }
  if (published.requesterCrm !== observed.requesterCrm) {
    throw mismatch('requesterCrm', published.requesterCrm, observed.requesterCrm)
  }
  if (published.reportedBy !== observed.reportedBy) {
    throw mismatch('reportedBy', published.reportedBy, observed.reportedBy)
  }
  if (published.previousExamIds.join(',') !== observed.previousExamIds.join(',')) {
    throw mismatch(
      'previousExams',
      `[${published.previousExamIds.join(', ')}]`,
      `[${observed.previousExamIds.join(', ')}]`,
    )
  }
}

/** As requisições que o lado REST precisou fazer, na ordem.
 *
 *  Não é redundante com a comparação da visão: a visão pode bater com um
 *  número diferente de requisições (um endpoint novo que já devolva o
 *  paciente embutido, por exemplo), e nesse caso o cenário C deixaria de
 *  medir "5 contra 1" sem que nenhum campo da visão mudasse. É esse "5" que
 *  liga este benchmark ao de idas e voltas. */
export function assertSameRestRoundtrip(
  published: readonly string[],
  observed: readonly string[],
): void {
  if (published.length !== observed.length) {
    throw new Error(
      `composed view roundtrip mismatch: benchmark/roundtrips published ${published.length} ` +
        `REST requests and the scenario makes ${observed.length}`,
    )
  }
  for (let i = 0; i < published.length; i += 1) {
    if (published[i] !== observed[i]) {
      throw new Error(
        `composed view roundtrip mismatch at request ${i + 1}: benchmark/roundtrips published ` +
          `\`${String(published[i])}\` and the scenario makes \`${String(observed[i])}\``,
      )
    }
  }
}

// ---------------------------------------------------------------------------
// D — a mesma transição de `benchmark/notification/`
// ---------------------------------------------------------------------------

export interface Transition {
  readonly from: string
  readonly to: string
}

export interface PublishedNotificationScenario extends Transition {
  /** O exame cuja linha do tempo aquela medição percorreu. */
  readonly examId: string
}

/** A PRIMEIRA transição daquela medição, e só ela.
 *
 *  As outras duas (`collected -> in_analysis`, `in_analysis -> completed`)
 *  existem lá porque lá o alvo é a linha do tempo inteira de um exame. Aqui
 *  cada iteração consome um exame e aplica uma transição, e misturar as três
 *  faria o número medir também a diferença entre elas — os corpos de resposta
 *  não têm o mesmo tamanho (ver `bytes.pollBodyBytesByStatus` lá). */
export function readPublishedTransition(
  notificationResults: unknown,
): PublishedNotificationScenario {
  const where = 'benchmark/notification/results.json'
  const transitions = at(notificationResults, ['scenario', 'transitions'], where)
  if (!Array.isArray(transitions) || transitions.length === 0) {
    throw new Error(`${where}: \`scenario.transitions\` is not a non-empty array`)
  }
  const first = transitions[0]
  return {
    examId: readString(notificationResults, ['scenario', 'examId'], where),
    from: readString(first, ['from'], `${where} scenario.transitions[0]`),
    to: readString(first, ['to'], `${where} scenario.transitions[0]`),
  }
}

export interface ObservedTransitionPool {
  /** O primeiro exame do lote que o cenário vai consumir. */
  readonly firstExamId: string
  /** O status em que os exames do lote estão, lido do serviço. */
  readonly from: string
  /** O status para o qual o cenário vai pedir a transição. */
  readonly to: string
  readonly poolSize: number
}

export function assertSameTransition(
  published: PublishedNotificationScenario,
  observed: ObservedTransitionPool,
  expectedPoolSize: number,
): void {
  if (published.from !== observed.from || published.to !== observed.to) {
    throw new Error(
      `transition mismatch: benchmark/notification measured ` +
        `${published.from}->${published.to} and this scenario would measure ` +
        `${observed.from}->${observed.to}`,
    )
  }
  if (published.examId !== observed.firstExamId) {
    throw new Error(
      `transition pool mismatch: benchmark/notification walked ${published.examId} and this ` +
        `scenario starts at ${observed.firstExamId}`,
    )
  }
  if (observed.poolSize !== expectedPoolSize) {
    throw new Error(
      `transition pool mismatch: the service offers ${observed.poolSize} exams in ` +
        `${observed.from} and the scenario needs exactly ${expectedPoolSize} — one per ` +
        'iteration, because a transition cannot be applied twice to the same exam',
    )
  }
}

/** A pós-condição do cenário D: depois da execução, o lote tem de estar
 *  VAZIO.
 *
 *  É a prova, lida do serviço e não da configuração, de que todas as
 *  transições foram de fato aplicadas. Um cenário que retornasse cedo em
 *  metade das iterações deixaria metade do lote de pé — e publicaria uma
 *  mediana perfeitamente plausível sobre metade das medições. */
export function assertPoolDrained(remaining: readonly string[], from: string): void {
  if (remaining.length !== 0) {
    throw new Error(
      `the transition pool was not drained: ${remaining.length} exams are still in ${from} ` +
        `after the run (${remaining.slice(0, 5).join(', ')}${remaining.length > 5 ? ', …' : ''}). ` +
        'Every iteration must apply exactly one transition.',
    )
  }
}
