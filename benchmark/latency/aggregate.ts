/** A parte determinística do benchmark de latência.
 *
 *  A medição em si não reproduz: é tempo de parede numa máquina com carga
 *  variável, e por isso `results.json` deste diretório é o único artefato do
 *  repositório **sem** `git diff --exit-code` no CI (ver `README.md` ao lado).
 *  A agregação, porém, é determinística: dadas as mesmas 5 amostras, a
 *  mediana, o intervalo e o veredito de indistinguibilidade são sempre os
 *  mesmos. É por isso que ela mora num módulo separado — é a única parte
 *  verificável deste benchmark, e `aggregate.spec.ts` a verifica sobre dados
 *  fixos, sem subir serviço nenhum.
 *
 *  Nenhuma função deste arquivo lê relógio, rede ou disco. Tudo que entra
 *  vem por parâmetro.
 */

/** Precisão de publicação: 3 casas decimais (microssegundo).
 *
 *  Não é a precisão da medição — o piso de ruído desta bancada é o
 *  milissegundo inteiro, e a seção de ressalvas do README diz isso. As três
 *  casas existem para que o artefato seja legível e para que a regra de
 *  indistinguibilidade não dependa do dígito em que o `toFixed` cortou, não
 *  porque o microssegundo signifique alguma coisa aqui.
 */
export function roundMs(value: number): number {
  assertFinite(value, 'roundMs')
  return Math.round(value * 1000) / 1000
}

function assertFinite(value: number, where: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${where}: expected a finite number, got ${String(value)}`)
  }
}

/** Uma estatística (p50, p95, ...) lida em cada uma das repetições. */
export interface Dispersion {
  /** Quantas repetições entraram. Nunca uma constante de configuração: é o
   *  tamanho da lista que de fato chegou. */
  readonly repetitions: number
  readonly median: number
  readonly min: number
  readonly max: number
  /** `max - min`. Derivado, e publicado assim mesmo porque é o lado direito
   *  da regra de indistinguibilidade — quem lê o veredito precisa ver a
   *  régua que o produziu sem ter de subtrair. */
  readonly spread: number
  /** As amostras na ordem em que foram medidas (repetição 1, 2, ...). A
   *  ordem importa: é ela que permite a contagem ordinal par a par. */
  readonly samples: readonly number[]
}

/** Mediana. Em contagem ímpar, o elemento do meio; em par, a média dos dois
 *  centrais.
 *
 *  Ordena uma CÓPIA: `sort` é destrutivo em JavaScript, e reordenar a lista
 *  de amostras do chamador trocaria silenciosamente a ordem das repetições —
 *  que é justamente o que `repetitionsWhereALower` lê.
 */
export function median(values: readonly number[]): number {
  if (values.length === 0) throw new Error('median: empty sample')
  for (const value of values) assertFinite(value, 'median')
  const sorted = [...values].sort((a, b) => a - b)
  const middle = sorted.length >> 1
  return sorted.length % 2 === 1
    ? (sorted[middle] as number)
    : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2
}

export function summarise(values: readonly number[]): Dispersion {
  if (values.length === 0) throw new Error('summarise: empty sample')
  for (const value of values) assertFinite(value, 'summarise')
  const min = Math.min(...values)
  const max = Math.max(...values)
  return {
    repetitions: values.length,
    median: median(values),
    min,
    max,
    spread: max - min,
    samples: [...values],
  }
}

export interface Contender {
  /** Como o estilo aparece na prosa — entra literalmente na frase publicável. */
  readonly label: string
  readonly dispersion: Dispersion
}

export interface Comparison {
  /** `'p50'`, `'p95'`, ... — entra na frase, para que nenhuma afirmação fique
   *  sem dizer de qual estatística ela fala. */
  readonly statistic: string
  readonly a: string
  readonly b: string
  readonly medianA: number
  readonly medianB: number
  readonly medianDifference: number
  readonly spreadA: number
  readonly spreadB: number
  readonly largestSpread: number
  readonly indistinguishable: boolean
  /** O rótulo do lado de mediana menor, ou `null` quando indistinguível.
   *  `null` é o ponto inteiro da regra: sem ele, o leitor pega a mediana
   *  menor e chama de vencedora. */
  readonly lower: string | null
  readonly repetitions: number
  /** Em quantas repetições `a` ficou abaixo de `b`, par a par pelo índice da
   *  repetição. Publicada SEMPRE, inclusive quando o veredito é
   *  indistinguível — é a afirmação ordinal, e ela continua informativa
   *  depois que a cardinal é proibida. */
  readonly repetitionsWhereALower: number
  /** O espelho da anterior, contado do mesmo jeito — e NÃO derivável dela.
   *  `repetitions - repetitionsWhereALower` daria outro número sempre que
   *  houver empate numa repetição (as duas amostras idênticas), porque um
   *  empate não é vitória de ninguém. Publicar a subtração no lugar da
   *  contagem é a forma exata de defeito que este repositório já cometeu. */
  readonly repetitionsWhereBLower: number
  /** A frase exata que o README pode citar. Ver `renderComparisonClaim`. */
  readonly claim: string
}

/** A REGRA DE INDISTINGUIBILIDADE.
 *
 *  Se a diferença entre as medianas de dois estilos for menor que a maior
 *  das duas dispersões, a bancada não separou os dois e o resultado sai como
 *  indistinguível. É deliberadamente conservadora: usa a MAIOR das duas
 *  dispersões, não a menor nem a média, porque é a maior que descreve o
 *  quanto esta máquina conseguiu mexer num número entre duas execuções.
 *
 *  O caso de empate exato (`medianDifference === 0`) é tratado à parte, e
 *  não por elegância: com dispersão zero nos dois lados — duas distribuições
 *  constantes e iguais — `0 < 0` é falso, e a regra crua declararia
 *  "distinguível" duas distribuições idênticas. A desigualdade estrita vale
 *  em todo lugar onde a régua existe; onde não existe régua nenhuma e os
 *  dois lados caíram no mesmo ponto, não há diferença a afirmar.
 *
 *  Não há ordenação total neste módulo, e isso é intencional: a relação
 *  "indistinguível" NÃO é transitiva (A ~ B e B ~ C não implicam A ~ C), e
 *  um ranking de três estilos esconderia exatamente isso. O que se publica
 *  são as comparações par a par.
 */
export function compare(statistic: string, a: Contender, b: Contender): Comparison {
  const { dispersion: da } = a
  const { dispersion: db } = b
  if (da.repetitions !== db.repetitions) {
    throw new Error(
      `compare(${statistic}): ${a.label} has ${da.repetitions} repetitions and ` +
        `${b.label} has ${db.repetitions} — the ordinal count pairs them by ` +
        'repetition index and cannot pair lists of different lengths',
    )
  }
  if (a.label === b.label) {
    throw new Error(`compare(${statistic}): refusing to compare ${a.label} with itself`)
  }

  const medianDifference = Math.abs(da.median - db.median)
  const largestSpread = Math.max(da.spread, db.spread)
  const indistinguishable = medianDifference === 0 || medianDifference < largestSpread

  const lower = indistinguishable ? null : da.median < db.median ? a.label : b.label

  let repetitionsWhereALower = 0
  let repetitionsWhereBLower = 0
  for (let i = 0; i < da.samples.length; i += 1) {
    const sampleA = da.samples[i] as number
    const sampleB = db.samples[i] as number
    if (sampleA < sampleB) repetitionsWhereALower += 1
    if (sampleB < sampleA) repetitionsWhereBLower += 1
  }

  const partial = {
    statistic,
    a: a.label,
    b: b.label,
    medianA: da.median,
    medianB: db.median,
    medianDifference,
    spreadA: da.spread,
    spreadB: db.spread,
    largestSpread,
    indistinguishable,
    lower,
    repetitions: da.repetitions,
    repetitionsWhereALower,
    repetitionsWhereBLower,
  }
  return { ...partial, claim: renderComparisonClaim(partial) }
}

/** Formatação em pt-BR, com vírgula decimal, porque a frase entra em prosa
 *  portuguesa e um ponto decimal ali vira um erro de revisão silencioso. */
export function formatMs(value: number): string {
  assertFinite(value, 'formatMs')
  return `${roundMs(value).toFixed(3).replace('.', ',')} ms`
}

/** A FRASE PUBLICÁVEL — e o dispositivo de âncora.
 *
 *  O README deste benchmark não escreve conclusão à mão: ele cita, palavra
 *  por palavra, a string que esta função devolve. `aggregate.spec.ts` lê o
 *  `results.json` publicado, recalcula a frase a partir dos CAMPOS
 *  NUMÉRICOS (não do campo `claim`, que poderia ter sido editado à mão) e
 *  falha se o README não contiver exatamente ela.
 *
 *  Consequência: afirmar diferença onde a regra diz indistinguível deixa de
 *  ser uma questão de disciplina de quem escreve e passa a ser um teste
 *  vermelho.
 *
 *  A afirmação é sempre ORDINAL — "ficou abaixo", "em 5 de 5 repetições" —
 *  e nunca cardinal. Nenhum caminho desta função produz um percentual ou um
 *  "N× mais rápido"; os números que ela imprime são a diferença de medianas
 *  e a dispersão, que são a régua do veredito, não a manchete.
 */
export function renderComparisonClaim(
  comparison: Omit<Comparison, 'claim'>,
): string {
  const {
    statistic,
    a,
    b,
    medianDifference,
    largestSpread,
    indistinguishable,
    lower,
    repetitions,
    repetitionsWhereALower,
    repetitionsWhereBLower,
  } = comparison

  if (indistinguishable || lower === null) {
    return (
      `${a} e ${b} são indistinguíveis nesta bancada em ${statistic}: ` +
      `a diferença de medianas (${formatMs(medianDifference)}) não supera a ` +
      `maior dispersão entre as repetições (${formatMs(largestSpread)}). ` +
      `${a} ficou abaixo em ${repetitionsWhereALower} de ${repetitions} repetições.`
    )
  }

  const wins = lower === a ? repetitionsWhereALower : repetitionsWhereBLower
  const higher = lower === a ? b : a
  // "NÃO É MENOR QUE", e não "supera", e a diferença não é estilística.
  //
  // A regra é `diferença < dispersão`; este ramo é a NEGAÇÃO dela, que inclui
  // a igualdade. No limite — diferença exatamente igual à dispersão — "supera"
  // é simplesmente falso, e a frase publicada passaria a afirmar que
  // `0,800 ms` supera `0,800 ms`.
  //
  // Isso não é hipotético: o cenário D mede com `Date.now()`, de resolução de
  // 1 ms, então as amostras são números inteiros ou frações curtas e o limite
  // é alcançado com frequência — a primeira execução dos quatro cenários
  // produziu exatamente um par ali. Com esta redação, o leitor consegue
  // RECALCULAR o veredito a partir dos dois números impressos; com "supera",
  // não conseguiria, porque os dois números impressos eram iguais.
  return (
    `${lower} ficou abaixo de ${higher} nesta bancada em ${statistic}, ` +
    `em ${wins} de ${repetitions} repetições: a diferença de medianas ` +
    `(${formatMs(medianDifference)}) não é menor que a maior dispersão entre ` +
    `as repetições (${formatMs(largestSpread)}).`
  )
}

// ---------------------------------------------------------------------------
// Leitura do resumo do k6
//
// Também determinística, também aqui, e pelo mesmo motivo: é onde um número
// errado entra sem fazer barulho. Um nome de métrica trocado devolveria
// `undefined`, viraria `NaN` na aritmética e sairia publicado como `null` no
// JSON — um campo que parece medição e não é. As funções abaixo lançam em vez
// de devolver `undefined`.
// ---------------------------------------------------------------------------

export interface K6Metric {
  readonly values?: Record<string, number>
}

export interface K6Summary {
  readonly metrics?: Record<string, K6Metric>
}

/** Lê UMA estatística de UMA métrica do resumo do k6, ou lança.
 *
 *  `metric` aceita submétrica com seletor de tag
 *  (`'http_req_duration{phase:measure}'`) — é assim que o aquecimento fica de
 *  fora do número publicado.
 */
export function readMetricValue(
  summary: K6Summary,
  metric: string,
  statistic: string,
): number {
  const metrics = summary.metrics
  if (metrics === undefined) {
    throw new Error('k6 summary has no `metrics` object at all')
  }
  const entry = metrics[metric]
  if (entry === undefined) {
    const available = Object.keys(metrics).sort().join(', ')
    throw new Error(
      `k6 summary has no metric \`${metric}\`. Available: ${available || '(none)'}`,
    )
  }
  const values = entry.values
  if (values === undefined) {
    throw new Error(`k6 metric \`${metric}\` has no \`values\` object`)
  }
  const value = values[statistic]
  if (value === undefined) {
    const available = Object.keys(values).sort().join(', ')
    throw new Error(
      `k6 metric \`${metric}\` has no statistic \`${statistic}\`. Available: ${available}`,
    )
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(
      `k6 metric \`${metric}.${statistic}\` is ${String(value)}, not a finite number`,
    )
  }
  return value
}

export interface CheckCounts {
  readonly passes: number
  readonly fails: number
}

/** As verificações de conteúdo do cenário.
 *
 *  Esta é a guarda mais importante do arnês inteiro, e a razão é banal: uma
 *  URL errada devolve 404 depressa. Um cenário que mede 404 publica números
 *  excelentes e sem relação nenhuma com ler um exame. Por isso cada cenário
 *  verifica o CORPO da resposta (o id do exame), e `run.ts` se recusa a
 *  publicar se qualquer verificação falhou ou se o número de verificações
 *  bem-sucedidas não bater com o esperado.
 */
export function readCheckCounts(summary: K6Summary): CheckCounts {
  return {
    passes: readMetricValue(summary, 'checks', 'passes'),
    fails: readMetricValue(summary, 'checks', 'fails'),
  }
}
