import { describe, expect, it } from 'vitest'
import { measurePayloads } from './measure'

describe('payload measurement', () => {
  const report = measurePayloads()

  it('produces identical output on successive runs', () => {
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

  it('uses the same exams for both sides of each comparison', () => {
    // Guarda contra a falha silenciosa mais provavel: medir conjuntos
    // diferentes e atribuir a diferenca ao protocolo.
    expect(report.scenarios[0].sampleIds).toEqual(['EXM-00001'])
    expect(report.scenarios[1].sampleIds).toHaveLength(50)
    expect(report.scenarios[1].sampleIds[0]).toBe('EXM-00001')
  })

  it('pins the measured byte counts for scenario A', () => {
    // Duas linhas que tornam o numero commitado load-bearing hoje: uma
    // regressao de 62 para 620 bytes passaria verde em qualquer teste que
    // so assere desigualdade. O guarda-chuva completo (results.json nao
    // pode mudar sem commit) chega na Task 4, via CI.
    expect(report.scenarios[0].restBytes).toBe(184)
    expect(report.scenarios[0].grpcBytes).toBe(62)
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

  it('measures the map field as narrowing the protobuf advantage', () => {
    // Chave de mapa e dado, nao schema: viaja em ambos os lados, por isso
    // a razao sobe quando o exame tem `result`.
    expect(report.mapField.ratioWithResult).toBeGreaterThan(report.mapField.ratioWithoutResult)
    expect(report.mapField.withoutResultExamId).toBe('EXM-00001')
  })

  it('measures the hateoas cost as a distribution over all 200 exams, not a single sample', () => {
    expect(report.hateoasCost.sampleSize).toBe(200)
    expect(report.hateoasCost.minPercent).toBeGreaterThan(0)
    expect(report.hateoasCost.maxPercent).toBeGreaterThan(report.hateoasCost.minPercent)
    expect(report.hateoasCost.meanPercent).toBeGreaterThan(report.hateoasCost.minPercent)
    expect(report.hateoasCost.meanPercent).toBeLessThan(report.hateoasCost.maxPercent)
  })

  it('records only the node major, so a patch bump does not trip the CI diff guard', () => {
    expect(report.environment.node).toBe(process.version.split('.')[0])
    expect(report.environment.node).toMatch(/^v\d+$/)
    expect(report.environment.grpcProtoLoader).toMatch(/^\d+\.\d+\.\d+$/)
    expect(report.environment.protobufjs).toMatch(/^\d+\.\d+\.\d+$/)
  })
})
