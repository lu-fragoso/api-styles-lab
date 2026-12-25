import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// ---------------------------------------------------------------------------
// O DISPOSITIVO DE ÂNCORA DO ADR.
//
// Este repositório já publicou três afirmações de prosa erradas — "~6 idas e
// voltas" antes de o GraphQL existir, "uma ordem de grandeza" em bytes, e
// "baixa latência" sem medição atrás. As três sobreviveram pelo mesmo motivo:
// **prosa é onde o `git diff` não alcança**. Os três `results.json`
// determinísticos têm `git diff --exit-code` no CI; o de latência tem um teste
// que compara o artefato com o README ao lado. O ADR, que é o documento que
// cita os QUATRO, não tinha nada.
//
// Este arquivo é esse nada preenchido. Ele não contém número nenhum escrito à
// mão: cada caso abaixo é um CAMINHO para dentro de um `results.json`, um
// formato, e o trecho de frase em que o valor aparece no documento. O teste
// lê o artefato, formata o valor como o documento o formata, e exige
// encontrá-lo. Regenerar qualquer um dos quatro benchmarks e não atualizar o
// ADR deixa `yarn test` vermelho.
//
// O que ele NÃO faz, e vale dizer: ele não verifica a ARGUMENTAÇÃO. Um
// número certo numa frase errada passa aqui. O que ele impede é a classe de
// defeito que este repositório de fato teve — o número que deixou de ser
// verdade e continuou publicado.
// ---------------------------------------------------------------------------

const ROOT = join(__dirname, '..')

const artifact = (name: string): unknown =>
  JSON.parse(readFileSync(join(ROOT, 'benchmark', name, 'results.json'), 'utf8'))

const SOURCES: Readonly<Record<string, unknown>> = {
  payload: artifact('payload'),
  roundtrips: artifact('roundtrips'),
  notification: artifact('notification'),
  latency: artifact('latency'),
}

const adr = (): string => readFileSync(join(__dirname, 'adr-001-escolha-de-estilo-de-api.md'), 'utf8')
const rootReadme = (): string => readFileSync(join(ROOT, 'README.md'), 'utf8')

/** Navegação que LANÇA. Um acesso otimista devolveria `undefined`, o
 *  `toContain` receberia "undefined" e o teste falharia por um motivo
 *  ilegível — ou, pior, passaria se a string estivesse no documento. */
function dig(root: unknown, path: string): number {
  let current: unknown = root
  for (const key of path.split('.')) {
    if (current === null || current === undefined || typeof current !== 'object') {
      throw new Error(`cannot resolve \`${path}\`: stopped at \`${key}\``)
    }
    current = (current as Record<string, unknown>)[key]
  }
  if (typeof current !== 'number' || !Number.isFinite(current)) {
    throw new Error(`\`${path}\` is not a finite number (${String(current)})`)
  }
  return current
}

// Os quatro formatos em que os documentos imprimem um número. Milhar com
// ponto e decimal com vírgula, como o resto da documentação deste repositório.
const group = (whole: string): string => whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.')
const FORMATS = {
  raw: (v: number): string => String(v),
  int: (v: number): string => group(String(Math.round(v))),
  n1: (v: number): string => v.toFixed(1).replace('.', ','),
  n3: (v: number): string => v.toFixed(3).replace('.', ','),
  n4: (v: number): string => v.toFixed(4).replace('.', ','),
} as const

interface Citation {
  readonly source: keyof typeof SOURCES
  readonly path: string
  readonly format: keyof typeof FORMATS
  /** O trecho em que o valor aparece, com `{}` no lugar dele. O contexto não é
   *  decoração: sem ele, um caso como `httpRoundtrips.rest` (o número 5)
   *  passaria por qualquer "5" do documento. */
  readonly phrase: string
}

const cite = (
  source: keyof typeof SOURCES,
  path: string,
  format: keyof typeof FORMATS,
  phrase = '**{}**',
): Citation => ({ source, path, format, phrase })

const render = (c: Citation): string =>
  c.phrase.replace('{}', FORMATS[c.format](dig(SOURCES[c.source], c.path)))

// ---------------------------------------------------------------------------
// O que o ADR cita, por caminho. Acrescentar uma citação ao documento sem
// acrescentá-la aqui não quebra nada — mas remover um campo do artefato, ou
// mudar o número que ele publica, quebra.
// ---------------------------------------------------------------------------

const ADR_CITATIONS: readonly Citation[] = [
  // payload — bytes serializados
  cite('payload', 'scenarios.1.restBytes', 'int', '**{}** bytes de JSON'),
  cite('payload', 'scenarios.1.grpcBytes', 'int', '**{}** de Protobuf'),
  cite('payload', 'scenarios.1.ratio', 'n4', 'razão **{}**'),
  cite('payload', 'scenarios.1.gzipRatio', 'n4'),
  cite('payload', 'nullFields.scenarioBOverheadBytes', 'int'),
  cite('payload', 'nullFields.scenarioBGapBytes', 'int', '**{}** bytes de diferença'),
  cite('payload', 'nullFields.scenarioBOverheadPercentOfGap', 'n1', '**{}%**'),
  cite('payload', 'hateoasCost.minPercent', 'n1', '**{}%**'),
  cite('payload', 'hateoasCost.maxPercent', 'n1', '**{}%**'),

  // roundtrips — idas e voltas, bytes e N+1
  cite('roundtrips', 'httpRoundtrips.rest', 'raw', '**{}** requisições'),
  cite('roundtrips', 'httpRoundtrips.graphql', 'raw', 'GraphQL **{}**'),
  cite('roundtrips', 'bytes.rest', 'int', '**{}** bytes do lado REST'),
  cite('roundtrips', 'bytes.graphql', 'int', 'contra os **{}**'),
  cite('roundtrips', 'bytes.ratio', 'n4', 'razão **{}**'),
  cite('roundtrips', 'bytes.missingSortOverheadBytes', 'int'),
  cite('roundtrips', 'bytes.unrequestedFieldOverheadBytes', 'int'),
  cite('roundtrips', 'bytes.restWithOnlyRequestedFields', 'int', '**{}** bytes contra'),
  cite('roundtrips', 'historyWindow.examsReturned', 'raw', '**{}** exames'),
  cite(
    'roundtrips',
    'repositoryCalls.listWithNestedPatient.graphqlWithoutLoader.total',
    'raw',
    '**{}** chamadas ao repositório',
  ),
  cite(
    'roundtrips',
    'repositoryCalls.listWithNestedPatient.distinctPatients',
    'raw',
    '**{}** pacientes',
  ),
  cite('roundtrips', 'repositoryCalls.composedView.graphqlWithLoader.rows', 'raw'),

  // notification — ciclos até a descoberta
  cite('notification', 'headline.polling.requests', 'raw', 'polling **{}** requisições'),
  cite('notification', 'headline.push.messages', 'raw', 'push **{}** mensagens'),
  cite('notification', 'headline.polling.bytes', 'int'),
  cite('notification', 'headline.push.totalBytes', 'int'),
  cite('notification', 'headline.byteRatio', 'n4', 'razão **{}**'),
  cite(
    'notification',
    'repositoryReads.filterCost.filteredDeliveryReads',
    'raw',
    '**{}** leituras de entrega',
  ),
  cite('notification', 'clientSweep.rows.2.pollingRepositoryReads', 'raw', '**{}** do polling'),

  // latency — p50 por cenário, e os bytes de fio do cenário B
  cite('latency', 'scenarioA.styles.rest-level-2.p50.median', 'n3', 'REST **{}** ms'),
  cite('latency', 'scenarioA.styles.graphql.p50.median', 'n3', 'GraphQL **{}**'),
  cite('latency', 'scenarioA.styles.grpc.p50.median', 'n3', 'gRPC **{}**'),
  cite('latency', 'scenarioB.styles.rest-level-2.p50.median', 'n3', 'REST **{}** ms'),
  cite('latency', 'scenarioB.styles.graphql.p50.median', 'n3', 'GraphQL **{}**'),
  cite('latency', 'scenarioB.styles.grpc.p50.median', 'n3', 'gRPC **{}**'),
  cite(
    'latency',
    'scenarioB.styles.grpc.extraReadings.dataReceivedBytes.median',
    'int',
    '**{}** bytes do gRPC',
  ),
  cite('latency', 'scenarioB.styles.rest-level-2.extraReadings.dataReceivedBytes.median', 'int'),
  cite('latency', 'scenarioC.styles.graphql.p50.median', 'n3', 'GraphQL **{}** ms'),
  cite('latency', 'scenarioC.styles.rest-level-2.p50.median', 'n3', 'REST **{}** ms'),
  cite('latency', 'scenarioD.styles.push.p50.median', 'n3'),
  cite('latency', 'scenarioD.styles.polling-50ms-keepalive-on.p50.median', 'n3'),
  cite('latency', 'scenarioD.styles.polling-500ms-keepalive-on.p50.median', 'n3'),
  cite(
    'latency',
    'scenarioD.styles.polling-50ms-keepalive-off.extraReadings.pollConnectingMedian.median',
    'n3',
    '= **{}** ms',
  ),
]

/** O "Quarto número" do README raiz cita os mesmos campos de latência, e é o
 *  outro lugar onde um artefato regenerado deixaria prosa desatualizada. */
const ROOT_README_CITATIONS: readonly Citation[] = [
  cite('latency', 'scenarioA.styles.rest-level-2.p50.median', 'n3', 'REST nível 2 **{}** ms'),
  cite('latency', 'scenarioA.styles.graphql.p50.median', 'n3', 'GraphQL **{}**'),
  cite('latency', 'scenarioA.styles.grpc.p50.median', 'n3', 'gRPC **{}**'),
  cite('latency', 'scenarioB.styles.rest-level-2.p50.median', 'n3', 'REST nível 2 **{}** ms'),
  cite('latency', 'scenarioB.styles.graphql.p50.median', 'n3', 'GraphQL **{}**'),
  cite('latency', 'scenarioB.styles.grpc.p50.median', 'n3', 'gRPC **{}**'),
  cite('latency', 'scenarioC.styles.graphql.p50.median', 'n3', 'GraphQL **{}** ms'),
  cite('latency', 'scenarioC.styles.rest-level-2.p50.median', 'n3', 'REST nível 2 **{}**'),
  cite('latency', 'scenarioD.styles.push.p50.median', 'n3', 'push **{}** ms'),
  cite(
    'latency',
    'scenarioD.styles.polling-50ms-keepalive-on.p50.median',
    'n3',
    'polling de 50 ms **{}**',
  ),
  cite(
    'latency',
    'scenarioD.styles.polling-500ms-keepalive-on.p50.median',
    'n3',
    'polling de 500 ms **{}**',
  ),
  cite(
    'latency',
    'scenarioB.styles.grpc.extraReadings.dataReceivedBytes.median',
    'int',
    '**{}** bytes do gRPC',
  ),
  cite('latency', 'scenarioB.styles.rest-level-2.extraReadings.dataReceivedBytes.median', 'int'),
]

/** Todos os valores numéricos dos quatro artefatos, em cada formato em que o
 *  repositório os publica. É a base da varredura inversa: um número em negrito
 *  que não esteja aqui não veio de medição nenhuma. */
function everyPublishedValue(): Set<string> {
  const out = new Set<string>()
  const add = (value: number): void => {
    out.add(FORMATS.int(value))
    out.add(FORMATS.n1(value))
    out.add(FORMATS.n3(value))
    out.add(FORMATS.n4(value))
    out.add(String(value))
    // Uma fração publicada como porcentagem aparece com uma OU duas casas
    // conforme o que ela precisa para não perder informação: 0,8333 vira
    // "83,33" e 0,25 vira "25". Enumerar só uma das formas acusaria a outra
    // como órfã — foi o que aconteceu na primeira versão deste teste, com o
    // 83,33 do desperdício de polling.
    if (!Number.isInteger(value)) {
      out.add(FORMATS.n1(value * 100))
      out.add((value * 100).toFixed(2).replace('.', ','))
      out.add(String(Number((value * 100).toFixed(2))).replace('.', ','))
    }
  }
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) node.forEach(walk)
    else if (node !== null && typeof node === 'object') Object.values(node).forEach(walk)
    else if (typeof node === 'number' && Number.isFinite(node)) add(node)
  }
  Object.values(SOURCES).forEach(walk)
  return out
}

/** Os números em negrito de um markdown, sem o `%` e sem repetição. */
function boldedNumbers(text: string): readonly string[] {
  const found = new Set<string>()
  for (const match of text.matchAll(/\*\*([\d.,]+)%?\*\*/g)) {
    const value = match[1]
    if (/\d/.test(value)) found.add(value)
  }
  return [...found]
}

describe('docs/adr-001 — every figure comes from an artifact', () => {
  it('resolves every cited path in the artifact it names', () => {
    // Separado da busca no texto de propósito: um campo renomeado precisa
    // falhar dizendo "este caminho não existe", e não "esta frase não está no
    // documento", que mandaria quem for consertar para o lugar errado.
    for (const c of [...ADR_CITATIONS, ...ROOT_README_CITATIONS]) {
      expect(() => dig(SOURCES[c.source], c.path), `${c.source} → ${c.path}`).not.toThrow()
    }
  })

  it('finds every cited figure in the ADR, formatted as the artifact has it', () => {
    const text = adr()
    for (const c of ADR_CITATIONS) {
      expect(text, `${c.source} → ${c.path}`).toContain(render(c))
    }
  })

  it('finds the latency figures of "Quarto número" in the root README', () => {
    const text = rootReadme()
    for (const c of ROOT_README_CITATIONS) {
      expect(text, `${c.source} → ${c.path}`).toContain(render(c))
    }
  })

  // A DIREÇÃO INVERSA, e ela fecha o buraco que as duas acima deixam: elas
  // garantem que cada citação declarada aparece ao menos UMA vez. Um número
  // que apareça três vezes e esteja ancorado uma vez passa verde com as outras
  // duas obsoletas — foi medido: alterar o artefato e corrigir só a ocorrência
  // ancorada deixou a suíte inteira verde com um valor velho ainda publicado.
  //
  // Esta varre o caminho contrário: TODO número em negrito do documento precisa
  // existir em algum dos quatro artefatos, em algum dos formatos publicados.
  // Um valor que ficou para trás deixa de casar e derruba o teste.
  //
  // O que ela NÃO pega, dito para não prometer demais: inteiros pequenos (1, 3,
  // 5) coincidem com valores de artefato por acaso, então para eles a guarda é
  // fraca. Para as medianas e razões com casas decimais, que são o que de fato
  // envelhece quando o benchmark roda de novo, ela é forte.
  it('leaves no bolded figure in the ADR without a source in some artifact', () => {
    const known = everyPublishedValue()
    const orphans = boldedNumbers(adr()).filter((n) => !known.has(n))
    expect(
      orphans,
      `numeros em negrito sem correspondencia em artefato nenhum: ${orphans.join(', ')}`,
    ).toEqual([])
  })

  it('leaves no bolded figure in the root README measurement sections without a source', () => {
    const known = everyPublishedValue()
    const orphans = boldedNumbers(rootReadme()).filter((n) => !known.has(n))
    expect(
      orphans,
      `numeros em negrito sem correspondencia em artefato nenhum: ${orphans.join(', ')}`,
    ).toEqual([])
  })

  it('names the four artifacts by path', () => {
    const text = adr()
    for (const name of ['payload', 'roundtrips', 'notification', 'latency']) {
      expect(text, name).toContain(`benchmark/${name}/results.json`)
    }
  })

  it('declares that gRPC was NOT chosen for performance', () => {
    // A frase mais importante do documento, e a que um resumo apressado
    // apagaria: a tabela de abertura do README dá "solicitar exame" ao gRPC, e
    // a medição de latência deste repositório diz que ele é o mais lento
    // desta bancada. O ADR precisa dizer as duas coisas.
    const text = adr()
    expect(text).toContain('O gRPC não foi escolhido por desempenho')
    expect(text).toMatch(/contradita pela própria medição deste repositório/)
  })

  it('declares that at least one recommendation has no measurement behind it', () => {
    expect(adr()).toContain('A medição que sustenta esta escolha: NENHUMA.')
  })

  it('carries a revocation condition for each of the four flows', () => {
    // Uma decisão arquitetural sem condição de revogação é preferência com
    // aparência de método. A seção existe, e tem uma linha por fluxo.
    const text = adr()
    expect(text).toContain('## O que revogaria cada decisão')
    const section = text.slice(text.indexOf('## O que revogaria cada decisão'))
    for (const flow of ['**1 — leitura', '**2 — comando', '**3 — visão composta', '**4 — notificação']) {
      expect(section, flow).toContain(flow)
    }
  })

  it('declares the bench scope where a reader will see it, not in a footnote', () => {
    // A ressalva de escopo precisa vir ANTES das recomendações: um leitor que
    // a pule extrapola errado. Verificado por posição, não por presença.
    const text = adr()
    const scope = text.indexOf('## O escopo desta decisão')
    const firstDecision = text.indexOf('## A decisão, fluxo a fluxo')
    expect(scope).toBeGreaterThan(-1)
    expect(firstDecision).toBeGreaterThan(-1)
    expect(scope).toBeLessThan(firstDecision)
  })
})
