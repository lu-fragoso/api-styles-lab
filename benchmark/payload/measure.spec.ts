import { describe, expect, it } from 'vitest'
import { assertShapeMatchesList, measurePayloads } from './measure'

// Pinos do cenario B, declarados em cima para que o numero publicado no
// README tenha um lugar obvio onde e afirmado.
const SCENARIO_B_REST_BYTES = 10_236
const SCENARIO_B_GRPC_BYTES = 3_984

describe('payload measurement', () => {
  const report = measurePayloads()

  it('produces identical output when called twice in the same process', () => {
    // Nome deliberadamente estreito: isto mede idempotencia IN-PROCESS, nao
    // reprodutibilidade entre execucoes. Pelo mesmo motivo que
    // `docs/dominio.md` da para o seed, comparar duas chamadas no mesmo
    // processo passaria igual se algum valor viesse do relogio, porque as
    // duas leriam o mesmo instante. O guarda de verdade entre execucoes e o
    // `git diff --exit-code benchmark/payload/results.json` do CI; os pinos
    // de bytes abaixo sao o que torna o numero commitado load-bearing aqui.
    expect(measurePayloads()).toEqual(report)
  })

  it('covers the single-exam and the fifty-exam scenarios', () => {
    expect(report.scenarios.map((s) => s.name)).toEqual([
      'A: one exam',
      'B: fifty exams',
    ])
  })

  it('reports protobuf smaller than json in both scenarios', () => {
    for (const scenario of report.scenarios) {
      expect(scenario.grpcBytes).toBeLessThan(scenario.restBytes)
      expect(scenario.ratio).toBeLessThan(1)
    }
  })

  it('derives both sides of each comparison from one list, with an explicit rest shape', () => {
    // A falha silenciosa mais provavel deste arquivo seria medir conjuntos
    // diferentes dos dois lados e atribuir a diferenca ao protocolo. Ela
    // deixou de ser representavel: `scenario()` recebe UMA lista e deriva o
    // valor JSON dela, entao o que sobra para testar e a escolha de forma.
    expect(report.scenarios[0].restShape).toBe('single')
    expect(report.scenarios[1].restShape).toBe('array')
    expect(report.scenarios[0].sampleIds).toEqual(['EXM-00001'])
    expect(report.scenarios[1].sampleIds).toHaveLength(50)
    expect(report.scenarios[1].sampleIds[0]).toBe('EXM-00001')
  })

  it('pins the measured byte counts for both scenarios', () => {
    // Pinos literais tornam os numeros commitados load-bearing: uma
    // regressao de 62 para 620 bytes passaria verde em qualquer teste que
    // so assere desigualdade. O cenario B era o unico sem pino — e e o que
    // alimenta o titular "2,57x menor" do README.
    expect(report.scenarios[0].restBytes).toBe(184)
    expect(report.scenarios[0].grpcBytes).toBe(62)
    expect(report.scenarios[1].restBytes).toBe(SCENARIO_B_REST_BYTES)
    expect(report.scenarios[1].grpcBytes).toBe(SCENARIO_B_GRPC_BYTES)
  })

  it('reports gzip shrinking both payloads in the fifty-exam scenario', () => {
    const b = report.scenarios[1]
    expect(b.restBytesGzip).toBeLessThan(b.restBytes)
    expect(b.grpcBytesGzip).toBeLessThan(b.grpcBytes)
  })

  it('pins gzip format overhead growing the tiny protobuf payload in scenario A', () => {
    // Fato real, nao bug do benchmark: 62 bytes e pequeno demais para o
    // overhead de formato do gzip (~18-20 bytes de cabecalho/rodape)
    // compensar. O lado JSON do mesmo cenario ainda encolhe porque tem
    // mais redundancia textual para cortar. Ver README.
    const a = report.scenarios[0]
    expect(a.restBytesGzip).toBeLessThan(a.restBytes)
    expect(a.grpcBytesGzip).toBeGreaterThan(a.grpcBytes)
  })

  it('measures the real ListExamsResponse envelope as larger than the concatenated items', () => {
    // O envelope paga tag+length por item embutido mais o campo total; a
    // soma ingenua de Exam.serialize() isolados nao paga nada disso.
    expect(report.envelope.grpcBytesEnveloped).toBeGreaterThan(
      report.envelope.grpcBytesConcatenated,
    )
    expect(report.envelope.envelopeOverheadBytes).toBeGreaterThan(0)
  })

  it('measures the null-field overhead as a positive share of the scenario A gap', () => {
    expect(report.nullFields.scenarioAOverheadBytes).toBeGreaterThan(0)
    expect(report.nullFields.scenarioAOverheadPercentOfGap).toBeGreaterThan(0)
    expect(report.nullFields.scenarioBRatioWithoutNulls).toBeGreaterThan(
      report.scenarios[1].ratio,
    )
  })

  it('distinguishes recursive from top-level-only null removal in scenario B', () => {
    // scenarioBRatioWithoutNulls desce em notes aninhado dentro de result;
    // ...TopLevelOnly so remove completedAt/result do proprio exame. A
    // leitura recursiva remove mais nulos, entao o seu denominador e menor
    // e a razao e maior.
    expect(report.nullFields.scenarioBRatioWithoutNulls).toBeGreaterThan(
      report.nullFields.scenarioBRatioWithoutNullsTopLevelOnly,
    )
    expect(report.nullFields.scenarioBRatioWithoutNullsTopLevelOnly).toBeGreaterThan(
      report.scenarios[1].ratio,
    )
  })

  it('isolates the map cost on one exam instead of inferring it from two', () => {
    // O recorte controlado: MESMO exame, `result.values` esvaziado. Tudo o
    // mais (completedAt, reportedBy, notes) fica identico, entao a diferenca
    // e o custo das chaves e so dele. Comparar EXM-00001 com EXM-00004
    // mistura quatro variaveis — por isso aquele par nao e "a prova".
    const { ratioWithResult, ratioWithEmptyMap, ratioWithoutResult } = report.mapField
    expect(ratioWithResult).toBeGreaterThan(ratioWithEmptyMap)
    // O delta controlado e MENOR que o delta entre os dois exames: a maior
    // parte da subida vem do payload de um exame concluido, nao do map.
    expect(ratioWithResult - ratioWithEmptyMap).toBeLessThan(
      ratioWithResult - ratioWithoutResult,
    )
    expect(report.mapField.withoutResultExamId).toBe('EXM-00001')
  })

  it('measures a monotonic rise in the ratio as map cardinality grows', () => {
    // A tendencia que sustenta o mecanismo declarado: mais chaves, menos
    // vantagem. Tres exames reais do seed, todos `completed` e todos com
    // `notes: null`.
    const series = report.mapField.byKeyCount
    expect(series.map((s) => s.keys)).toEqual([1, 2, 3])
    for (let i = 1; i < series.length; i++) {
      expect(series[i].ratio).toBeGreaterThan(series[i - 1].ratio)
    }
  })

  it('measures the hateoas cost as a distribution over all 200 exams, not a single sample', () => {
    expect(report.hateoasCost.sampleSize).toBe(200)
    expect(report.hateoasCost.minPercent).toBeGreaterThan(0)
    expect(report.hateoasCost.maxPercent).toBeGreaterThan(report.hateoasCost.minPercent)
    expect(report.hateoasCost.meanPercent).toBeGreaterThan(report.hateoasCost.minPercent)
    expect(report.hateoasCost.meanPercent).toBeLessThan(report.hateoasCost.maxPercent)
    // A mediana precisa ser um numero: com TOTAL_EXAMS impar, um indice
    // fracionario devolveria `undefined` e NaN passaria como `null` no
    // results.json sem ninguem notar.
    expect(Number.isFinite(report.hateoasCost.medianPercent)).toBe(true)
    expect(report.hateoasCost.medianPercent).toBeGreaterThan(report.hateoasCost.minPercent)
    expect(report.hateoasCost.medianPercent).toBeLessThan(report.hateoasCost.maxPercent)
  })

  it('pins the bimodal split, with no exam between the two groups', () => {
    // A bimodalidade e o argumento da secao de HATEOAS do README, e ate aqui
    // existia so na prosa — onde o guarda de CI nao alcanca. Este arquivo ja
    // publicou duas afirmacoes de distribuicao erradas; esta terceira versao
    // falha o build se os grupos mudarem.
    const { groups, gapBetweenGroupsPercent, meanPercent } = report.hateoasCost
    expect(groups.map((g) => [g.label, g.count])).toEqual([
      ['completed', 50],
      ['not completed', 150],
    ])
    const [done, pending] = groups
    expect(done.maxPercent).toBeLessThan(pending.minPercent)
    expect(gapBetweenGroupsPercent).toBeGreaterThan(0)
    // A media cai NO VAZIO entre os dois modos: nao descreve exame nenhum.
    // Se um dia descrever, o argumento do README mudou e precisa ser reescrito.
    expect(meanPercent).toBeGreaterThan(done.maxPercent)
    expect(meanPercent).toBeLessThan(pending.minPercent)
  })

  it('pins the null-field overhead in bytes, not only as a ratio shift', () => {
    // 15,6% (deslocamento relativo da razao) e 22,1% (fatia do gap em bytes)
    // sao numeros diferentes da mesma coisa. O README ja apresentou um com o
    // rotulo do outro — os dois ficam no artefato para que a prosa tenha de
    // onde copiar.
    const { scenarioBOverheadBytes, scenarioBGapBytes, scenarioBOverheadPercentOfGap } =
      report.nullFields
    expect(scenarioBOverheadBytes).toBe(1384)
    expect(scenarioBGapBytes).toBe(SCENARIO_B_REST_BYTES - SCENARIO_B_GRPC_BYTES)
    expect(scenarioBOverheadPercentOfGap).toBe(22.1)
  })

  it('refuses a single-shape scenario built from more than one exam', () => {
    // O buraco que sobrou depois de scenario() passar a receber uma lista so:
    // medir 1 exame em JSON contra 50 em Protobuf passaria verde em tudo.
    expect(() => assertShapeMatchesList('bogus', 'single', 50)).toThrow(
      /restShape 'single' needs exactly one exam, got 50/,
    )
    expect(() => assertShapeMatchesList('ok', 'single', 1)).not.toThrow()
    expect(() => assertShapeMatchesList('ok', 'array', 50)).not.toThrow()
  })

  it('records only the node major, so a patch bump does not trip the CI diff guard', () => {
    expect(report.environment.node).toBe(process.version.split('.')[0])
    expect(report.environment.node).toMatch(/^v\d+$/)
    expect(report.environment.grpcProtoLoader).toMatch(/^\d+\.\d+\.\d+$/)
    expect(report.environment.protobufjs).toMatch(/^\d+\.\d+\.\d+$/)
  })
})
