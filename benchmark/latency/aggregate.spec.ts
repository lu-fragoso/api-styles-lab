import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  compare,
  formatMs,
  median,
  readCheckCounts,
  readMetricValue,
  renderComparisonClaim,
  roundMs,
  summarise,
  type Comparison,
  type K6Summary,
} from './aggregate'

// ---------------------------------------------------------------------------
// DADOS FIXOS. Nenhum teste deste arquivo sobe serviço, abre socket ou lê
// relógio. A medição não reproduz; a agregação reproduz, e é ela que está
// sob teste aqui.
//
// Cada amostra abaixo foi escolhida para quebrar uma implementação errada
// específica, e não para "ser um número". Onde isso vale, o comentário diz
// qual implementação errada.
// ---------------------------------------------------------------------------

/** Desordenada DE PROPÓSITO, e desordenada de um jeito específico: o elemento
 *  do meio da lista como ela está (`4`) é diferente da mediana (`3`). Uma
 *  implementação que esquecesse de ordenar passaria em `[5,1,3,2,4]` por
 *  acidente — ali o elemento central já é a mediana. */
const UNSORTED_FIVE = [5, 1, 4, 2, 3]

describe('median', () => {
  it('sorts before picking the middle', () => {
    expect(median(UNSORTED_FIVE)).toBe(3)
  })

  it('averages the two central values on an even count', () => {
    expect(median([4, 1, 3, 2])).toBe(2.5)
  })

  it('does not reorder the caller list — the repetition order is data', () => {
    const samples = [...UNSORTED_FIVE]
    median(samples)
    expect(samples).toEqual([5, 1, 4, 2, 3])
  })

  it('refuses an empty sample instead of returning NaN', () => {
    expect(() => median([])).toThrow(/empty sample/)
  })

  it('refuses a non-finite sample instead of propagating NaN', () => {
    expect(() => median([1, Number.NaN, 3])).toThrow(/finite number/)
    expect(() => median([1, Number.POSITIVE_INFINITY, 3])).toThrow(/finite number/)
  })
})

describe('summarise', () => {
  it('publishes the median of 5, the min, the max and the spread', () => {
    const d = summarise(UNSORTED_FIVE)
    // Pinos literais: `toBeGreaterThan` não guarda nada, e este repositório
    // já publicou um número errado que passava numa desigualdade.
    expect(d.repetitions).toBe(5)
    expect(d.median).toBe(3)
    expect(d.min).toBe(1)
    expect(d.max).toBe(5)
    expect(d.spread).toBe(4)
  })

  it('keeps the samples in the order they were measured', () => {
    expect(summarise(UNSORTED_FIVE).samples).toEqual([5, 1, 4, 2, 3])
  })

  it('counts the repetitions that arrived, not a configured constant', () => {
    expect(summarise([1, 2, 3, 4]).repetitions).toBe(4)
    expect(summarise([7]).repetitions).toBe(1)
  })

  it('refuses an empty sample', () => {
    expect(() => summarise([])).toThrow(/empty sample/)
  })
})

describe('roundMs', () => {
  it('rounds to microsecond precision', () => {
    expect(roundMs(1.23456)).toBe(1.235)
    expect(roundMs(0.0004)).toBe(0)
  })

  it('refuses a non-finite value', () => {
    expect(() => roundMs(Number.NaN)).toThrow(/finite number/)
  })
})

describe('formatMs', () => {
  it('writes a decimal comma, because the claim goes into Portuguese prose', () => {
    expect(formatMs(1.2)).toBe('1,200 ms')
    expect(formatMs(0)).toBe('0,000 ms')
    expect(formatMs(12.3456)).toBe('12,346 ms')
  })
})

// ---------------------------------------------------------------------------
// A regra de indistinguibilidade — o coração deste módulo.
// ---------------------------------------------------------------------------

/** Duas distribuições SOBREPOSTAS. As faixas são [10,18] e [11,19]; qualquer
 *  leitura de uma cabe dentro da outra. A diferença de medianas é 1 ms contra
 *  uma dispersão de 8 ms dos dois lados. */
const OVERLAPPING_A = [10, 12, 14, 16, 18]
const OVERLAPPING_B = [11, 13, 15, 17, 19]

/** Duas distribuições SEPARADAS. As faixas são [10,12] e [30,32] — nenhum
 *  ponto de uma encosta na outra. */
const SEPARATED_FAST = [10, 10.5, 11, 11.5, 12]
const SEPARATED_SLOW = [30, 30.5, 31, 31.5, 32]

/** O CASO DO LEITOR DESATENTO: as medianas diferem muito (3 ms contra 22 ms,
 *  um fator de 7×) e ainda assim a bancada não separou nada, porque uma das
 *  cinco repetições de `WIDE` levou 100 ms. É o caso em que a manchete
 *  "7× mais rápido" é falsa e parece óbvia. */
const WIDE_WITH_AN_OUTLIER = [1, 2, 3, 4, 100]
const NARROW_BUT_SLOWER = [20, 21, 22, 23, 24]

const contender = (label: string, samples: readonly number[]) => ({
  label,
  dispersion: summarise(samples),
})

describe('compare — the indistinguishability rule', () => {
  it('calls two overlapping distributions indistinguishable', () => {
    const c = compare('p95', contender('A', OVERLAPPING_A), contender('B', OVERLAPPING_B))
    expect(c.medianA).toBe(14)
    expect(c.medianB).toBe(15)
    expect(c.medianDifference).toBe(1)
    expect(c.spreadA).toBe(8)
    expect(c.spreadB).toBe(8)
    expect(c.largestSpread).toBe(8)
    expect(c.indistinguishable).toBe(true)
    expect(c.lower).toBeNull()
  })

  it('calls two separated distributions distinguishable, and names the lower one', () => {
    const c = compare('p95', contender('fast', SEPARATED_FAST), contender('slow', SEPARATED_SLOW))
    expect(c.medianDifference).toBe(20)
    expect(c.largestSpread).toBe(2)
    expect(c.indistinguishable).toBe(false)
    expect(c.lower).toBe('fast')
    expect(c.repetitionsWhereALower).toBe(5)
    expect(c.repetitionsWhereBLower).toBe(0)
  })

  it('calls a large median gap indistinguishable when the spread is larger still', () => {
    const c = compare(
      'p95',
      contender('wide', WIDE_WITH_AN_OUTLIER),
      contender('narrow', NARROW_BUT_SLOWER),
    )
    // O que o leitor desatento veria:
    expect(c.medianA).toBe(3)
    expect(c.medianB).toBe(22)
    expect(c.medianDifference).toBe(19)
    // O que a bancada de fato mediu:
    expect(c.spreadA).toBe(99)
    expect(c.largestSpread).toBe(99)
    expect(c.indistinguishable).toBe(true)
    expect(c.lower).toBeNull()
    // E a contagem ordinal já dizia a mesma coisa de outro jeito: 4 de 5,
    // não 5 de 5.
    expect(c.repetitionsWhereALower).toBe(4)
    expect(c.repetitionsWhereBLower).toBe(1)
  })

  it('uses the LARGEST spread, not the smallest — the conservative side', () => {
    // Com `Math.min` no lugar de `Math.max`, `largestSpread` seria 4 e o caso
    // acima sairia como distinguível. Este teste é o que fica vermelho.
    const c = compare(
      'p95',
      contender('wide', WIDE_WITH_AN_OUTLIER),
      contender('narrow', NARROW_BUT_SLOWER),
    )
    expect(Math.min(c.spreadA, c.spreadB)).toBe(4)
    expect(c.largestSpread).toBe(99)
    expect(c.indistinguishable).toBe(true)
  })

  it('is strict at the boundary: a difference EQUAL to the spread is distinguishable', () => {
    // medianas 10 e 12 (diferença 2), dispersão 2 dos dois lados.
    // `2 < 2` é falso. Trocar o `<` por `<=` faz este teste ficar vermelho.
    const c = compare(
      'p95',
      contender('A', [10, 10, 10, 10, 12]),
      contender('B', [12, 12, 12, 12, 14]),
    )
    expect(c.medianDifference).toBe(2)
    expect(c.largestSpread).toBe(2)
    expect(c.indistinguishable).toBe(false)
    expect(c.lower).toBe('A')
  })

  it('never calls two identical distributions distinguishable, even with zero spread', () => {
    // O furo que a desigualdade estrita abriria sozinha: `0 < 0` é falso.
    const c = compare('p95', contender('A', [7, 7, 7, 7, 7]), contender('B', [7, 7, 7, 7, 7]))
    expect(c.medianDifference).toBe(0)
    expect(c.largestSpread).toBe(0)
    expect(c.indistinguishable).toBe(true)
    expect(c.lower).toBeNull()
    // Nenhum lado "ganhou" repetição nenhuma: cinco empates.
    expect(c.repetitionsWhereALower).toBe(0)
    expect(c.repetitionsWhereBLower).toBe(0)
  })

  it('separates two constant distributions that sit apart', () => {
    // Dispersão zero dos dois lados e medianas diferentes: aqui não há empate
    // a proteger, e a regra separa.
    const c = compare('p95', contender('A', [5, 5, 5]), contender('B', [9, 9, 9]))
    expect(c.largestSpread).toBe(0)
    expect(c.indistinguishable).toBe(false)
    expect(c.lower).toBe('A')
  })

  it('counts the ordinal wins pairwise, by repetition index', () => {
    // A ordem é o dado: a repetição 1 de A corresponde à repetição 1 de B,
    // porque as duas foram medidas na mesma rodada. Trocar a ordem de uma
    // das listas muda a contagem — e é por isso que `median` copia antes de
    // ordenar.
    const c = compare(
      'p95',
      contender('A', [1, 9, 1, 9, 1]),
      contender('B', [2, 8, 2, 8, 2]),
    )
    expect(c.repetitionsWhereALower).toBe(3)
    expect(c.repetitionsWhereBLower).toBe(2)
    // E a mediana, que não depende da ordem, é a mesma dos dois lados ao
    // ponto de a regra não separar nada.
    expect(c.medianA).toBe(1)
    expect(c.medianB).toBe(2)
  })

  it('does not derive one ordinal count from the other — ties belong to nobody', () => {
    // Com `repetitions - repetitionsWhereALower` no lugar da contagem, B
    // levaria 2 das 3 repetições sem ter ficado abaixo em nenhuma.
    const c = compare('p95', contender('A', [1, 5, 5]), contender('B', [2, 5, 5]))
    expect(c.repetitions).toBe(3)
    expect(c.repetitionsWhereALower).toBe(1)
    expect(c.repetitionsWhereBLower).toBe(0)
  })

  it('refuses to pair repetition lists of different lengths', () => {
    expect(() =>
      compare('p95', contender('A', [1, 2, 3, 4, 5]), contender('B', [1, 2, 3, 4])),
    ).toThrow(/repetition index/)
  })

  it('refuses to compare a style with itself', () => {
    expect(() => compare('p95', contender('A', [1, 2, 3]), contender('A', [4, 5, 6]))).toThrow(
      /itself/,
    )
  })
})

describe('renderComparisonClaim', () => {
  it('writes an ordinal sentence when the bench separated the two', () => {
    const c = compare('p95', contender('gRPC', SEPARATED_FAST), contender('REST nível 2', SEPARATED_SLOW))
    expect(c.claim).toBe(
      'gRPC ficou abaixo de REST nível 2 nesta bancada em p95, em 5 de 5 repetições: ' +
        'a diferença de medianas (20,000 ms) supera a maior dispersão entre as repetições (2,000 ms).',
    )
  })

  it('names the lower side correctly when it is the SECOND contender', () => {
    // Inverte os papéis do teste acima. Uma implementação que sempre
    // contasse `repetitionsWhereALower` publicaria "em 0 de 5 repetições"
    // para o vencedor.
    const c = compare('p95', contender('REST nível 2', SEPARATED_SLOW), contender('gRPC', SEPARATED_FAST))
    expect(c.lower).toBe('gRPC')
    expect(c.claim).toBe(
      'gRPC ficou abaixo de REST nível 2 nesta bancada em p95, em 5 de 5 repetições: ' +
        'a diferença de medianas (20,000 ms) supera a maior dispersão entre as repetições (2,000 ms).',
    )
  })

  it('writes an indistinguishability sentence when the bench did not separate them', () => {
    const c = compare('p95', contender('A', WIDE_WITH_AN_OUTLIER), contender('B', NARROW_BUT_SLOWER))
    expect(c.claim).toBe(
      'A e B são indistinguíveis nesta bancada em p95: a diferença de medianas (19,000 ms) ' +
        'não supera a maior dispersão entre as repetições (99,000 ms). ' +
        'A ficou abaixo em 4 de 5 repetições.',
    )
  })

  it('never produces a cardinal claim — no percentage, no "N× faster"', () => {
    const everyShape: Comparison[] = [
      compare('p50', contender('A', OVERLAPPING_A), contender('B', OVERLAPPING_B)),
      compare('p95', contender('A', SEPARATED_FAST), contender('B', SEPARATED_SLOW)),
      compare('p95', contender('A', SEPARATED_SLOW), contender('B', SEPARATED_FAST)),
      compare('p95', contender('A', WIDE_WITH_AN_OUTLIER), contender('B', NARROW_BUT_SLOWER)),
      compare('p95', contender('A', [7, 7, 7]), contender('B', [7, 7, 7])),
    ]
    for (const c of everyShape) {
      expect(c.claim).not.toMatch(/%/)
      expect(c.claim).not.toMatch(/[x×]\s*(mais|menos)/i)
      expect(c.claim).not.toMatch(/\b(mais|menos)\s+(rápid|lent)/i)
    }
  })

  it('recomputes from the numeric fields, so a hand-edited `claim` is caught', () => {
    const c = compare('p95', contender('A', OVERLAPPING_A), contender('B', OVERLAPPING_B))
    const tampered = { ...c, claim: 'A é 23% mais rápido que B.' }
    expect(tampered.claim).not.toBe(renderComparisonClaim(tampered))
  })
})

// ---------------------------------------------------------------------------
// Leitura do resumo do k6 — a porta por onde um `NaN` entraria.
// ---------------------------------------------------------------------------

const SUMMARY: K6Summary = {
  metrics: {
    'http_req_duration{phase:measure}': {
      values: { med: 1.5, 'p(95)': 3.25, min: 0.9, max: 40.1, count: 2000 },
    },
    'http_reqs{phase:warmup}': { values: { count: 200, rate: 100 } },
    checks: { values: { passes: 2200, fails: 0, rate: 1 } },
    no_values_here: {},
  },
}

describe('readMetricValue', () => {
  it('reads a statistic from a tag-selected sub-metric', () => {
    expect(readMetricValue(SUMMARY, 'http_req_duration{phase:measure}', 'p(95)')).toBe(3.25)
    expect(readMetricValue(SUMMARY, 'http_reqs{phase:warmup}', 'count')).toBe(200)
  })

  it('throws, naming what it had, when the metric is absent', () => {
    // O modo de falha real: um nome de métrica trocado (`grpc_req_duration`
    // num cenário HTTP) devolveria `undefined`, viraria `NaN` na mediana e
    // sairia publicado como `null` no JSON.
    expect(() => readMetricValue(SUMMARY, 'grpc_req_duration', 'p(95)')).toThrow(
      /no metric `grpc_req_duration`.*Available: checks/s,
    )
  })

  it('throws when the metric has no values object', () => {
    expect(() => readMetricValue(SUMMARY, 'no_values_here', 'p(95)')).toThrow(/no `values`/)
  })

  it('throws, naming what it had, when the statistic is absent', () => {
    // `summaryTrendStats` sem `med` é um erro de configuração silencioso.
    expect(() => readMetricValue(SUMMARY, 'http_req_duration{phase:measure}', 'p(99)')).toThrow(
      /no statistic `p\(99\)`.*Available: count, max, med, min, p\(95\)/s,
    )
  })

  it('throws when the value is not a finite number', () => {
    const broken: K6Summary = { metrics: { m: { values: { med: Number.NaN } } } }
    expect(() => readMetricValue(broken, 'm', 'med')).toThrow(/not a finite number/)
  })

  it('throws when the summary has no metrics at all', () => {
    expect(() => readMetricValue({}, 'm', 'med')).toThrow(/no `metrics` object/)
  })
})

describe('readCheckCounts', () => {
  it('reads passes and fails', () => {
    expect(readCheckCounts(SUMMARY)).toEqual({ passes: 2200, fails: 0 })
  })

  it('throws instead of reporting zero when the scenario ran no check at all', () => {
    // Um cenário sem `check()` nenhum não tem a métrica `checks`. Devolver
    // `{passes: 0, fails: 0}` ali seria publicar "nenhuma falha" para uma
    // execução que não verificou nada.
    expect(() => readCheckCounts({ metrics: {} })).toThrow(/no metric `checks`/)
  })
})

// ---------------------------------------------------------------------------
// O DISPOSITIVO DE ÂNCORA: o README não pode afirmar o que a regra nega.
//
// Os dois testes abaixo leem o `results.json` publicado — que NÃO está sob
// `git diff --exit-code` e muda a cada execução — e o `README.md` ao lado.
// Eles não verificam valor nenhum: verificam CONSISTÊNCIA entre os dois
// arquivos. É a única forma de guarda que faz sentido sobre um artefato que
// não reproduz.
// ---------------------------------------------------------------------------

interface PublishedResults {
  readonly scenarioA: {
    readonly comparisons: readonly Comparison[]
  }
}

const results = (): PublishedResults =>
  JSON.parse(readFileSync(join(__dirname, 'results.json'), 'utf8')) as PublishedResults

const readme = (): string => readFileSync(join(__dirname, 'README.md'), 'utf8')

describe('benchmark/latency anchoring', () => {
  it('publishes at least one comparison', () => {
    // Sem isto, apagar o array faria os dois testes abaixo passarem vazios —
    // o modo de falha que já produziu guardas verdes neste repositório.
    expect(results().scenarioA.comparisons.length).toBeGreaterThanOrEqual(3)
  })

  it('keeps every published `claim` equal to what the rule produces from the numbers', () => {
    for (const c of results().scenarioA.comparisons) {
      expect(c.claim).toBe(renderComparisonClaim(c))
    }
  })

  it('finds every published claim, word for word, in the README', () => {
    const text = readme()
    for (const c of results().scenarioA.comparisons) {
      expect(text).toContain(c.claim)
    }
  })

  it('keeps the README free of cardinal claims about latency', () => {
    // A afirmação é ordinal, nunca cardinal (regra 4 do plano). Esta
    // varredura é o mesmo dispositivo que `benchmark/notification` usa
    // contra o relógio: textual, sobre o arquivo publicado.
    //
    // Os padrões estão escritos de forma a não casar com este próprio
    // arquivo — ele não é varrido, mas o do README é.
    const FORBIDDEN: ReadonlyArray<readonly [RegExp, string]> = [
      [/\d+(?:[.,]\d+)?\s*%\s*(?:mais|menos)\s+(?:r[áa]pid|lent)/i, 'percentual de velocidade'],
      [/\d+(?:[.,]\d+)?\s*[x×]\s*(?:mais|menos)\s+(?:r[áa]pid|lent)/i, 'fator de velocidade'],
      [/\d+(?:[.,]\d+)?\s*%\s*(?:de\s+)?(?:ganho|vantagem)\s+de\s+lat[êe]ncia/i, 'ganho percentual'],
    ]
    const text = readme()
    const offenders = FORBIDDEN.filter(([pattern]) => pattern.test(text)).map(
      ([, name]) => name,
    )
    expect(offenders).toEqual([])
  })
})
