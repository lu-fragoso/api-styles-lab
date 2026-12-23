import { loadSync } from '@grpc/proto-loader'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import type { Exam } from '@shared/domain'
import { generateExams } from '@shared/seed/seed'
import { LOADER_OPTIONS } from '../../02-grpc/loader-options'
import { toProtoExam } from '../../02-grpc/mapper'
import { withLinks } from '../../01-rest/nivel-3/hateoas'

export interface ScenarioReport {
  name: string
  /** `'single'` = GET /exams/:id devolve um objeto solto; `'array'` =
   *  GET /exams devolve um array solto. A forma vem do endpoint real, nunca
   *  de `list.length === 1`. */
  restShape: 'single' | 'array'
  sampleIds: string[]
  restBytes: number
  grpcBytes: number
  ratio: number
  /** Mesmos bytes, depois de gzip nivel 6 (o padrao do zlib). Os campos
   *  acima medem a vantagem estrutural do Protobuf; estes medem o que
   *  sobra dela depois que a compressao generica ja fez o trabalho mais
   *  obvio — perto de nada, no cenario B. Ver README. */
  restBytesGzip: number
  grpcBytesGzip: number
  gzipRatio: number
}

/** Nenhum dos dois lados inclui o envelope de transporte: sem o frame de
 *  5 bytes do gRPC, sem HPACK, sem cabecalho HTTP de nenhum dos dois. A
 *  medicao e so o payload serializado. E uma comparacao defensavel e
 *  simetrica, mas precisa estar dita — ver README. */
export interface EnvelopeReport {
  note: string
  /** Soma de 50 `Exam` serializados isoladamente — o que `grpcBytes` do
   *  cenario B tambem mede. Nenhuma mensagem real do servico tem essa
   *  forma: e uma concatenacao, nao uma resposta. */
  grpcBytesConcatenated: number
  /** `ListExamsResponse` de verdade: `repeated Exam items` mais `int32
   *  total`. Cada item embutido paga tag+length que o `Exam` isolado,
   *  servindo de mensagem de topo, nao paga — por isso este numero e
   *  maior que o de cima. */
  grpcBytesEnveloped: number
  envelopeOverheadBytes: number
  ratioConcatenated: number
  ratioEnveloped: number
}

/** O JSON paga por `"completedAt":null,"result":null` sempre que o exame
 *  nao esta completo; o `optional` do proto3 omite o campo de graca
 *  quando ele nao esta presente. E o comportamento correto dos dois
 *  stacks — nivel 2 do REST realmente emite esses nulos — entao isto so
 *  declara o efeito, sem mudar nada que os dois lados emitem de verdade.
 *
 *  O escopo da remocao e uma escolha, nao um fato, por isso duas leituras
 *  ficam registradas: `scenarioBRatioWithoutNulls` remove recursivamente
 *  (o replacer do JSON.stringify desce nos nulos aninhados, inclusive
 *  `notes: null` dentro de `result`); `...TopLevelOnly` remove so
 *  `completedAt`/`result` quando nulos no proprio exame, sem descer no
 *  `result`. Os dois numeros estao certos — so respondem perguntas
 *  ligeiramente diferentes — e por isso nenhum dos dois fica sozinho. */
export interface NullFieldReport {
  note: string
  scenarioAOverheadBytes: number
  scenarioAOverheadPercentOfGap: number
  scenarioBRatioWithoutNulls: number
  scenarioBRatioWithoutNullsTopLevelOnly: number
  /** Os mesmos nulos do cenario B, em bytes e como fatia da diferenca entre
   *  os dois lados. Existem porque "deslocamento relativo da razao" (15,6%)
   *  e "fatia da vantagem" (22,1%) sao numeros diferentes da mesma coisa, e
   *  apresentar um com o rotulo do outro ja aconteceu uma vez no README. */
  scenarioBOverheadBytes: number
  scenarioBGapBytes: number
  scenarioBOverheadPercentOfGap: number
}

/** `map<string, double>` e dado, nao schema: a chave (`"hemoglobin"`,
 *  `"fasting"`, ...) trafega em ambos os lados, do mesmo jeito — entao a
 *  vantagem do Protobuf encolhe conforme o map cresce.
 *
 *  Comparar um exame sem `result` com um exame completo NAO isola esse
 *  efeito: os dois diferem tambem em `completedAt`, em `reportedBy` e nos
 *  nulos que o exame incompleto paga em JSON. Por isso ha dois recortes:
 *  `ratioWithEmptyMap` pega o MESMO exame completo com o map esvaziado (tudo
 *  constante menos as chaves — este e o isolamento), e `byKeyCount` mostra a
 *  tendencia sobre exames reais do seed com 1, 2 e 3 chaves. */
export interface MapFieldReport {
  note: string
  ratioWithoutResult: number
  ratioWithResult: number
  withoutResultExamId: string
  withResultExamId: string
  /** O mesmo `withResultExamId`, com `result.values` vazio. A diferenca para
   *  `ratioWithResult` e o custo das chaves do map, e so dele. */
  ratioWithEmptyMap: number
  /** Um exame real do seed para cada cardinalidade de map, mesmo status
   *  (`completed`) e mesmo `notes: null`. Os tipos diferem (e com eles os
   *  nomes das chaves), entao a serie mostra a tendencia, nao um delta
   *  controlado — o controlado e `ratioWithEmptyMap`. */
  byKeyCount: { keys: number; examId: string; examType: string; ratio: number }[]
}

/** Distribuicao sobre os 200 exames do seed, nao uma amostra unica — um
 *  numero so (o do `EXM-00001`, por exemplo) pode cair em qualquer parte
 *  da faixa e seria lido como regra. */
export interface HateoasCostReport {
  sampleSize: number
  minPercent: number
  minExamId: string
  maxPercent: number
  maxExamId: string
  meanPercent: number
  medianPercent: number
  /** A distribuicao e BIMODAL, nao uma faixa continua: exames concluidos
   *  custam um terco do que os outros custam, e nao existe nada no meio. Os
   *  dois grupos ficam gravados aqui, e nao so na prosa, porque este
   *  documento ja publicou duas afirmacoes de distribuicao erradas — com os
   *  numeros no artefato versionado, o `git diff --exit-code` do CI pega a
   *  terceira. */
  groups: { label: string; count: number; minPercent: number; maxPercent: number }[]
  /** Distancia entre o topo do grupo barato e a base do grupo caro. Positivo
   *  significa que nao ha um unico exame entre os dois modos — que e o que
   *  torna a media inutil como descricao. */
  gapBetweenGroupsPercent: number
}

/** Le a versao instalada de verdade (nunca escrita a mao), para que o
 *  numero publicado carregue com que combinacao de dependencias ele foi
 *  obtido. */
export interface EnvironmentReport {
  /** So a major (`"v24"`, nunca `"v24.21.0"`) — ver o comentario em
   *  `measurePayloads` sobre por que o patch fica de fora do guarda de CI. */
  node: string
  grpcProtoLoader: string
  protobufjs: string
}

export interface PayloadReport {
  scenarios: ScenarioReport[]
  envelope: EnvelopeReport
  nullFields: NullFieldReport
  mapField: MapFieldReport
  hateoasCost: HateoasCostReport
  environment: EnvironmentReport
}

const ROOT = join(__dirname, '..', '..')
const PROTO_PATH = join(ROOT, '02-grpc', 'exams.proto')

type SerializableType = { serialize(message: unknown): Buffer }

function protoTypes(): { Exam: SerializableType; ListExamsResponse: SerializableType } {
  const definition = loadSync(PROTO_PATH, LOADER_OPTIONS)
  // O proto-loader expoe serialize/deserialize no tipo de mensagem, entao da
  // para medir bytes sem subir servidor nem abrir conexao.
  //
  // ATENCAO: a API do protobufjs (`type.encode(msg).finish()`) NAO existe
  // aqui — verificado contra @grpc/proto-loader@0.8.1 na Task 1 deste plano.
  return {
    Exam: definition['exams.Exam'] as unknown as SerializableType,
    ListExamsResponse: definition['exams.ListExamsResponse'] as unknown as SerializableType,
  }
}

/** Guarda do `scenario()`, exportada para poder ser testada: a funcao em si
 *  e um closure sobre o seed e os tipos carregados, e nao da para chamar de
 *  fora. Com `restShape: 'single'` e uma lista de 50, o lado JSON mediria um
 *  exame contra 50 em Protobuf — e `sampleIds` listaria os 50, dizendo que
 *  foi tudo comparado. */
export function assertShapeMatchesList(
  name: string,
  restShape: 'single' | 'array',
  length: number,
): void {
  if (restShape === 'single' && length !== 1) {
    throw new Error(
      `scenario '${name}': restShape 'single' needs exactly one exam, got ${length}`,
    )
  }
}

const jsonBytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), 'utf8')

// Replacer que devolve `undefined` para um valor nulo: JSON.stringify omite
// a chave inteira nesse caso, simulando a ausencia que o proto3 `optional`
// ja obtem de graca. Usado so para medir o efeito, nunca para o restBytes
// publicado — aquele precisa continuar sendo o que o nivel 2 realmente emite.
const dropNulls = (_key: string, value: unknown): unknown => (value === null ? undefined : value)
const jsonBytesWithoutNulls = (value: unknown): number =>
  Buffer.byteLength(JSON.stringify(value, dropNulls), 'utf8')

// Remove so completedAt/result quando nulos no proprio exame, sem descer no
// result (ao contrario de dropNulls, que e recursivo) — a leitura "so os
// dois campos de topo" que NullFieldReport mantem ao lado da recursiva.
const stripTopLevelNulls = (exam: Exam): Omit<Exam, 'completedAt' | 'result'> & {
  completedAt?: string
  result?: Exam['result']
} => {
  const { completedAt, result, ...rest } = exam
  return {
    ...rest,
    ...(completedAt === null ? {} : { completedAt }),
    ...(result === null ? {} : { result }),
  }
}

// Nivel de compressao fixado explicitamente (6 e o padrao do zlib) para que
// o numero nao dependa silenciosamente do valor default de uma versao futura.
const gzipBytes = (value: Buffer | string): number =>
  gzipSync(Buffer.isBuffer(value) ? value : Buffer.from(value, 'utf8'), { level: 6 }).length

function installedVersion(packageName: string): string {
  const packageJsonPath = join(ROOT, 'node_modules', ...packageName.split('/'), 'package.json')
  const pkg = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as { version: string }
  return pkg.version
}

export function measurePayloads(): PayloadReport {
  const exams = generateExams()
  const one = exams.slice(0, 1)
  const fifty = exams.slice(0, 50)

  const { Exam, ListExamsResponse } = protoTypes()

  const serializeExam = (exam: (typeof exams)[number]): Buffer => Exam.serialize(toProtoExam(exam))

  // Os dois lados sao derivados da MESMA `list`. A forma do lado REST e
  // passada como tag explicita, nunca inferida de `list.length === 1`: GET
  // /exams/:id (nivel 2) devolve um objeto solto, GET /exams devolve um array
  // solto, e "array de um elemento" nao e nenhum dos dois.
  //
  // O parametro era antes um `restValue: unknown` solto, o que deixava medir
  // conjuntos diferentes dos dois lados e atribuir a diferenca ao protocolo —
  // a falha silenciosa mais provavel deste arquivo. Com uma lista so, ela
  // deixa de ser representavel em vez de ficar dependendo de um teste.
  const scenario = (
    name: string,
    list: (typeof exams)[number][],
    restShape: 'single' | 'array',
  ): ScenarioReport => {
    // Sem esta guarda, `scenario('X', fifty, 'single')` mediria 1 exame em
    // JSON contra 50 em Protobuf, com tudo verde e `sampleIds` listando os
    // 50 em silencio. A lista unica resolveu "conjuntos diferentes"; isto
    // resolve "quantidades diferentes", que e a mesma falha por outra porta.
    assertShapeMatchesList(name, restShape, list.length)
    const restValue = restShape === 'single' ? list[0] : list
    const restJson = JSON.stringify(restValue)
    const restBytes = Buffer.byteLength(restJson, 'utf8')
    const buffers = list.map(serializeExam)
    const grpcBytes = buffers.reduce((total, buf) => total + buf.length, 0)
    const grpcBuffer = Buffer.concat(buffers)
    const restBytesGzip = gzipBytes(restJson)
    const grpcBytesGzip = gzipBytes(grpcBuffer)
    return {
      name,
      restShape,
      sampleIds: list.map((e) => e.id),
      restBytes,
      grpcBytes,
      ratio: Number((grpcBytes / restBytes).toFixed(4)),
      restBytesGzip,
      grpcBytesGzip,
      gzipRatio: Number((grpcBytesGzip / restBytesGzip).toFixed(4)),
    }
  }

  const scenarios = [
    scenario('A: one exam', one, 'single'),
    scenario('B: fifty exams', fifty, 'array'),
  ]

  // Envelope real do gRPC: ListExamsResponse embute os 50 Exam como campo
  // repeated (cada um ganha um tag+length que o Exam isolado, servindo de
  // mensagem de topo, nao paga) mais o campo total. O array do REST nivel 2
  // tampouco carrega `total` — entao nenhuma das duas leituras e obviamente
  // "a" comparacao certa, e as duas ficam registradas.
  const restBytesB = scenarios[1].restBytes
  const grpcBytesConcatenated = scenarios[1].grpcBytes
  const grpcBytesEnveloped = ListExamsResponse.serialize({
    items: fifty.map(toProtoExam),
    total: fifty.length,
  }).length
  const envelope: EnvelopeReport = {
    note: 'grpcBytesConcatenated soma 50 Exam serializados isoladamente (o que grpcBytes do cenario B tambem mede); grpcBytesEnveloped serializa o ListExamsResponse real que o servico devolve, com o campo total. O array do REST nivel 2 nao carrega total — nenhuma das duas leituras e a comparacao obviamente certa.',
    grpcBytesConcatenated,
    grpcBytesEnveloped,
    envelopeOverheadBytes: grpcBytesEnveloped - grpcBytesConcatenated,
    ratioConcatenated: Number((grpcBytesConcatenated / restBytesB).toFixed(4)),
    ratioEnveloped: Number((grpcBytesEnveloped / restBytesB).toFixed(4)),
  }

  // Assimetria dos nulos: ver o comentario da interface NullFieldReport.
  const restBytesA = scenarios[0].restBytes
  const grpcBytesA = scenarios[0].grpcBytes
  const restBytesANoNulls = jsonBytesWithoutNulls(one[0])
  const gapA = restBytesA - grpcBytesA
  const overheadA = restBytesA - restBytesANoNulls
  const restBytesBNoNulls = jsonBytesWithoutNulls(fifty)
  const restBytesBTopLevelOnly = jsonBytes(fifty.map(stripTopLevelNulls))
  const nullFields: NullFieldReport = {
    note: 'scenarioBRatioWithoutNulls remove nulos recursivamente, inclusive aninhados (ex.: notes dentro de result); scenarioBRatioWithoutNullsTopLevelOnly remove so completedAt/result quando nulos no proprio exame, sem descer no result. As duas leituras ficam registradas para que o escopo da remocao seja auditavel sem depender do README.',
    scenarioAOverheadBytes: overheadA,
    scenarioAOverheadPercentOfGap: Number(((overheadA / gapA) * 100).toFixed(1)),
    scenarioBRatioWithoutNulls: Number((grpcBytesConcatenated / restBytesBNoNulls).toFixed(4)),
    scenarioBRatioWithoutNullsTopLevelOnly: Number(
      (grpcBytesConcatenated / restBytesBTopLevelOnly).toFixed(4),
    ),
    scenarioBOverheadBytes: restBytesB - restBytesBNoNulls,
    scenarioBGapBytes: restBytesB - grpcBytesConcatenated,
    scenarioBOverheadPercentOfGap: Number(
      (((restBytesB - restBytesBNoNulls) / (restBytesB - grpcBytesConcatenated)) * 100).toFixed(1),
    ),
  }

  // map<string, double>: ver o comentario da interface MapFieldReport.
  // EXM-00001 nunca tem result (seed garante isso); o primeiro exame
  // completo do seed e EXM-00004 (mesma garantia, ver shared/seed/seed.ts).
  const withoutResultExam = one[0]
  const withResultExam = exams.find((e) => e.result !== null)
  // A segunda condicao e o que estreita o tipo de `result` para o uso abaixo:
  // `find` por `e.result !== null` acha o exame certo, mas nao ensina nada ao
  // compilador sobre a propriedade.
  if (withResultExam === undefined || withResultExam.result === null) {
    throw new Error('seed produced no completed exam to measure the map field against')
  }
  const ratioFor = (exam: (typeof exams)[number]): number =>
    Number((serializeExam(exam).length / jsonBytes(exam)).toFixed(4))
  // Mesmo exame, map esvaziado: isola o custo das chaves sem mexer em mais
  // nada (completedAt, reportedBy e notes continuam identicos).
  const withEmptyMap = {
    ...withResultExam,
    result: { ...withResultExam.result, values: {} },
  }

  // Um exame completo por cardinalidade de map, com `notes` sempre nulo para
  // que a unica variavel declarada seja o numero de chaves.
  const byKeyCount = [1, 2, 3].map((keys) => {
    const exam = exams.find(
      (e) => e.result !== null && e.result.notes === null && Object.keys(e.result.values).length === keys,
    )
    if (exam === undefined) {
      throw new Error(`seed produced no completed exam with ${keys} result key(s)`)
    }
    return { keys, examId: exam.id, examType: exam.type, ratio: ratioFor(exam) }
  })

  const mapField: MapFieldReport = {
    note: 'ratioWithoutResult vs ratioWithResult compara exames diferentes e portanto NAO isola o map (difere tambem em completedAt, reportedBy e nos nulos do JSON). O isolamento e ratioWithEmptyMap: o mesmo exame de withResultExamId com result.values vazio. byKeyCount mostra a tendencia por cardinalidade sobre exames reais do seed.',
    ratioWithoutResult: ratioFor(withoutResultExam),
    ratioWithResult: ratioFor(withResultExam),
    withoutResultExamId: withoutResultExam.id,
    withResultExamId: withResultExam.id,
    ratioWithEmptyMap: ratioFor(withEmptyMap),
    byKeyCount,
  }

  // Custo do HATEOAS como distribuicao sobre os 200 exames do seed — ver o
  // comentario da interface HateoasCostReport.
  const costs = exams.map((exam) => {
    const plainBytes = jsonBytes(exam)
    const hateoasBytes = jsonBytes(withLinks(exam))
    return {
      id: exam.id,
      completed: exam.status === 'completed',
      percent: ((hateoasBytes - plainBytes) / plainBytes) * 100,
    }
  })
  const sortedByPercent = [...costs].sort((a, b) => a.percent - b.percent)
  // `Math.floor` + o ramo impar: com TOTAL_EXAMS impar, `sorted[n / 2]` seria
  // um indice fracionario, `undefined`, e a mediana sairia NaN — serializada
  // como `null` no results.json, passando por um valor legitimo.
  const mid = Math.floor(sortedByPercent.length / 2)
  const medianPercent =
    sortedByPercent.length % 2 === 0
      ? (sortedByPercent[mid - 1].percent + sortedByPercent[mid].percent) / 2
      : sortedByPercent[mid].percent
  const meanPercent = costs.reduce((total, c) => total + c.percent, 0) / costs.length
  // Os dois modos. O corte e `completed` porque e ele que muda as duas
  // variaveis ao mesmo tempo: corpo maior no denominador (ganha completedAt
  // e result inteiro) e menos links no numerador (estado terminal).
  const completed = costs.filter((c) => c.completed).map((c) => c.percent)
  const notCompleted = costs.filter((c) => !c.completed).map((c) => c.percent)
  const group = (label: string, values: number[]): HateoasCostReport['groups'][number] => ({
    label,
    count: values.length,
    minPercent: Number(Math.min(...values).toFixed(1)),
    maxPercent: Number(Math.max(...values).toFixed(1)),
  })
  const groups = [group('completed', completed), group('not completed', notCompleted)]

  const hateoasCost: HateoasCostReport = {
    sampleSize: costs.length,
    minPercent: Number(sortedByPercent[0].percent.toFixed(1)),
    minExamId: sortedByPercent[0].id,
    maxPercent: Number(sortedByPercent[sortedByPercent.length - 1].percent.toFixed(1)),
    maxExamId: sortedByPercent[sortedByPercent.length - 1].id,
    meanPercent: Number(meanPercent.toFixed(1)),
    medianPercent: Number(medianPercent.toFixed(1)),
    groups,
    gapBetweenGroupsPercent: Number(
      (Math.min(...notCompleted) - Math.max(...completed)).toFixed(1),
    ),
  }

  const environment: EnvironmentReport = {
    // So a major: um patch do Node (v24.21.0 -> v24.21.1) nao muda
    // serializacao e nao deveria derrubar o guarda de CI
    // (`git diff --exit-code benchmark/payload/results.json`). Gravar a
    // versao completa treinaria quem mantem a recommitar o results.json por
    // reflexo sempre que o runner trocar de patch, sem checar se a medicao
    // mudou de verdade — e um guarda que dispara por ruido para de proteger.
    // Se a major mudar, aí sim o diff deve falhar: major pode mexer em
    // serializacao. A versao exata de cada execucao continua no log do CI.
    node: process.version.split('.')[0],
    grpcProtoLoader: installedVersion('@grpc/proto-loader'),
    protobufjs: installedVersion('protobufjs'),
  }

  return { scenarios, envelope, nullFields, mapField, hateoasCost, environment }
}
