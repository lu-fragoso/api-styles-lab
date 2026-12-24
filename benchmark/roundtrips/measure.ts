import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import request from 'supertest'
import { readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import type { Exam } from '@shared/domain'
import type { ExamFilter } from '@shared/repositories'
import { ExamRepository, PatientRepository, PractitionerRepository } from '@shared/repositories'
import { AppModule as RestAppModule } from '../../01-rest/nivel-2/app.module'
import { AppModule as GraphqlAppModule } from '../../03-graphql/app.module'
import { LoaderAppModule } from '../../03-graphql/loaders'

/** O exame que a visão composta resolve. É o MESMO alvo de
 *  `03-graphql/exams.resolver.spec.ts`, e a escolha dele não é livre:
 *
 *  1. precisa ter `result`, senão a travessia `result.reportedBy` não existe
 *     e o REST custaria quatro requisições em vez de cinco;
 *  2. precisa de pelo menos 3 outros exames do mesmo paciente, senão
 *     `previousExams(limit: 3)` não enche;
 *  3. precisa ser o exame MAIS RECENTE do seu paciente, senão a exclusão do
 *     próprio exame do histórico não é exercitada — ele cairia fora do corte
 *     de qualquer forma.
 *
 *  Os dois lados da medição derivam deste único id. Medir conjuntos
 *  diferentes e creditar a diferença ao protocolo é a falha mais fácil de
 *  cometer aqui, e `assertSameComposedView` é o que a torna impossível de
 *  passar despercebida. */
const TARGET_EXAM_ID = 'EXM-00184'

/** Quantos exames anteriores a visão composta pede. Um número só, usado pelos
 *  dois lados: o argumento do campo GraphQL e o corte local do cliente REST. */
const PREVIOUS_LIMIT = 3

/** O tamanho da listagem que expõe o N+1. 50 exames de 20 pacientes: sem
 *  DataLoader são 1 + 50 chamadas ao repositório. */
const LIST_LIMIT = 50

/** O limite que um cliente REST ingênuo pediria para obter 3 anteriores: 4
 *  itens, descartando o próprio exame. Ele NÃO é usado na medição — ver
 *  `rejectedHistoryWindow` e o README. */
const NAIVE_HISTORY_LIMIT = PREVIOUS_LIMIT + 1

/** A query composta. É literalmente a mesma de
 *  `03-graphql/exams.resolver.spec.ts`: o cenário C do repositório tem UMA
 *  forma, e tê-la escrita duas vezes com campos diferentes faria o número
 *  publicado medir uma visão que teste nenhum fixa. */
const COMPOSED_QUERY = `{
  exam(id: "${TARGET_EXAM_ID}") {
    id
    status
    result { values { key value } notes reportedBy { crm name } }
    patient { id name insurance }
    requester { crm name }
    previousExams(limit: ${PREVIOUS_LIMIT}) { id requestedAt }
  }
}`

/** A listagem onde o N+1 aparece: uma travessia por item da resposta. */
const LIST_QUERY = `{ exams(limit: ${LIST_LIMIT}) { id patient { name } } }`

// ---------------------------------------------------------------------------
// Contagem de chamadas ao repositório
// ---------------------------------------------------------------------------

export interface RepositoryCallCount {
  /** Quantas chamadas de método foram feitas. É o número que o DataLoader
   *  existe para derrubar. */
  total: number
  /** Quantas linhas essas chamadas devolveram (`get` que acha conta 1, `get`
   *  que não acha conta 0, `list` conta o tamanho da lista). É o número que o
   *  DataLoader faz SUBIR nesta persistência, e publicá-lo ao lado do total é
   *  o que impede o benchmark de só contar a metade favorável. */
  rows: number
  /** Chaves ordenadas alfabeticamente: um `Record` serializado precisa ter
   *  ordem estável para o `git diff --exit-code` do CI significar alguma
   *  coisa. */
  byMethod: Record<string, number>
}

/** O contador. Vive fora dos repositórios: quem conta é um WRAPPER, não uma
 *  mutação global nem um monkey-patch no protótipo — uma medição que altera o
 *  objeto medido para todo mundo no processo não é uma medição, é um efeito
 *  colateral que por acaso devolve número. */
export class RepositoryCallCounter {
  private readonly byMethod = new Map<string, number>()
  private total = 0
  private rows = 0

  record(method: string, rowCount: number): void {
    this.total += 1
    this.rows += rowCount
    this.byMethod.set(method, (this.byMethod.get(method) ?? 0) + 1)
  }

  reset(): void {
    this.byMethod.clear()
    this.total = 0
    this.rows = 0
  }

  snapshot(): RepositoryCallCount {
    const sorted = [...this.byMethod.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))
    return { total: this.total, rows: this.rows, byMethod: Object.fromEntries(sorted) }
  }
}

/** Subclasses que delegam ao `super` e contam. São wrappers por herança, e
 *  não por composição, por uma razão de tipo e não de gosto: `ExamRepository`
 *  tem campos privados, então um objeto que apenas reimplemente os métodos
 *  públicos NÃO é atribuível ao token de injeção. Herdar mantém o tipo e
 *  mantém o comportamento — `super` faz todo o trabalho.
 *
 *  Só os métodos de LEITURA são instrumentados. Nenhuma das duas visões
 *  medidas escreve, e instrumentar `create`/`patch`/`remove` daria a
 *  impressão de uma cobertura que o contador não tem: se um resolver passar a
 *  escrever, o certo é o número aparecer como chamada não contada e alguém
 *  notar, não um zero bonito ao lado. */
export class CountingExamRepository extends ExamRepository {
  constructor(private readonly counter: RepositoryCallCounter) {
    super()
  }

  override list(filter: ExamFilter = {}): Exam[] {
    const result = super.list(filter)
    this.counter.record('ExamRepository.list', result.length)
    return result
  }

  override get(id: string): Exam | undefined {
    const result = super.get(id)
    this.counter.record('ExamRepository.get', result === undefined ? 0 : 1)
    return result
  }
}

export class CountingPatientRepository extends PatientRepository {
  constructor(private readonly counter: RepositoryCallCounter) {
    super()
  }

  override list(): ReturnType<PatientRepository['list']> {
    const result = super.list()
    this.counter.record('PatientRepository.list', result.length)
    return result
  }

  override get(id: string): ReturnType<PatientRepository['get']> {
    const result = super.get(id)
    this.counter.record('PatientRepository.get', result === undefined ? 0 : 1)
    return result
  }
}

export class CountingPractitionerRepository extends PractitionerRepository {
  constructor(private readonly counter: RepositoryCallCounter) {
    super()
  }

  override list(): ReturnType<PractitionerRepository['list']> {
    const result = super.list()
    this.counter.record('PractitionerRepository.list', result.length)
    return result
  }

  override get(crm: string): ReturnType<PractitionerRepository['get']> {
    const result = super.get(crm)
    this.counter.record('PractitionerRepository.get', result === undefined ? 0 : 1)
    return result
  }
}

// ---------------------------------------------------------------------------
// As guardas. Exportadas porque uma guarda que ninguém consegue testar é uma
// convenção com nome de função.
// ---------------------------------------------------------------------------

/** O cliente REST precisa das MESMAS três chaves que o GraphQL atravessa. Se
 *  o exame alvo não tivesse `result`, a quarta requisição (`reportedBy`)
 *  simplesmente não aconteceria e a contagem publicada cairia de 5 para 4 sem
 *  nada ficar vermelho — o número mudaria por causa dos dados, e seria lido
 *  como uma propriedade do protocolo. */
export function assertComposedViewIsComplete(exam: Exam): void {
  if (exam.result === null) {
    throw new Error(
      `exam ${exam.id} has no result: the composed view needs the reportedBy traversal`,
    )
  }
}

/** A guarda central: os dois lados mediram a MESMA visão.
 *
 *  Não é uma formalidade. O `ExamRepository.list` corta em ordem de inserção
 *  (crescente) e `Exam.previousExams` ordena por `requestedAt` decrescente —
 *  um cliente REST que pedisse `?patientId=X&limit=4` receberia os quatro
 *  exames MAIS ANTIGOS do paciente enquanto o GraphQL devolve os três mais
 *  recentes, e o benchmark estaria comparando dados diferentes e creditando a
 *  diferença ao protocolo. É o mesmo defeito que a revisão do gRPC pegou no
 *  `limit`. */
export function assertSameComposedView(
  rest: { patientId: string; requesterCrm: string; reportedBy: string; previousExamIds: string[] },
  graphql: {
    patientId: string
    requesterCrm: string
    reportedBy: string
    previousExamIds: string[]
  },
): void {
  const mismatch = (field: string, a: string, b: string): Error =>
    new Error(`composed view mismatch on ${field}: REST saw ${a} and GraphQL saw ${b}`)

  if (rest.patientId !== graphql.patientId) {
    throw mismatch('patientId', rest.patientId, graphql.patientId)
  }
  if (rest.requesterCrm !== graphql.requesterCrm) {
    throw mismatch('requesterCrm', rest.requesterCrm, graphql.requesterCrm)
  }
  if (rest.reportedBy !== graphql.reportedBy) {
    throw mismatch('reportedBy', rest.reportedBy, graphql.reportedBy)
  }
  if (rest.previousExamIds.join(',') !== graphql.previousExamIds.join(',')) {
    throw mismatch(
      'previousExams',
      `[${rest.previousExamIds.join(', ')}]`,
      `[${graphql.previousExamIds.join(', ')}]`,
    )
  }
}

/** O DataLoader não pode mudar NADA do que o cliente vê — ele agrupa leituras,
 *  não altera o grafo. Comparar os dois corpos byte a byte é o que separa "o
 *  loader economizou chamadas" de "o loader devolveu outra coisa, mais
 *  barata". */
export function assertLoaderChangedNothing(withoutLoader: string, withLoader: string): void {
  if (withoutLoader !== withLoader) {
    throw new Error(
      'the DataLoader build answered a different body than the plain one; the gain would be measured against a different response',
    )
  }
}

/** A ordenação que o cliente REST precisa fazer SOZINHO, porque o nível 2 não
 *  tem parâmetro de ordenação. É a duplicação da regra do servidor dentro do
 *  cliente — e é o achado, não um detalhe de implementação: a API não
 *  consegue expressar "os 3 mais recentes", então quem precisa disso
 *  reimplementa o critério e carrega o histórico inteiro para aplicá-lo.
 *
 *  O critério é idêntico ao de `Exam.previousExams` (`requestedAt`
 *  decrescente, desempate por id decrescente). Precisa ser: é o que torna os
 *  dois lados comparáveis. */
export function sortMostRecentFirst(exams: Exam[]): Exam[] {
  return [...exams].sort((a, b) => {
    if (a.requestedAt !== b.requestedAt) return a.requestedAt < b.requestedAt ? 1 : -1
    return a.id < b.id ? 1 : -1
  })
}

// ---------------------------------------------------------------------------
// Forma do relatório
// ---------------------------------------------------------------------------

export interface HttpCall {
  request: string
  bytes: number
}

export interface RoundtripCount {
  note: string
  /** Requisições HTTP de verdade, executadas e contadas uma a uma — nunca
   *  derivadas da leitura do código. */
  rest: number
  graphql: number
  restRequests: HttpCall[]
  graphqlRequests: HttpCall[]
}

export interface SameDataGuard {
  note: string
  restPatientId: string
  graphqlPatientId: string
  restPreviousExamIds: string[]
  graphqlPreviousExamIds: string[]
  match: boolean
}

export interface HistoryWindowReport {
  note: string
  strategy: string
  /** Quantos exames o `GET /exams?patientId=X` devolveu... */
  examsReturned: number
  /** ...contra quantos a visão composta usa. A diferença é over-fetching
   *  causado pela ausência de parâmetro de ordenação, e não pelo verbo HTTP. */
  examsUsed: number
  overFetchedExams: number
  /** A alternativa recusada: `?limit=4`. Os ids que ela devolveria ficam
   *  gravados para que "ela mediria outros exames" seja um fato verificável e
   *  não uma afirmação do README. */
  rejectedAlternativeRequest: string
  rejectedAlternativeIds: string[]
  rejectedAlternativeMatchesGraphql: boolean
}

export interface RepositoryCallReport {
  note: string
  composedView: {
    rest: RepositoryCallCount
    graphqlWithoutLoader: RepositoryCallCount
    graphqlWithLoader: RepositoryCallCount
  }
  listWithNestedPatient: {
    note: string
    query: string
    examsRequested: number
    distinctPatients: number
    graphqlWithoutLoader: RepositoryCallCount
    graphqlWithLoader: RepositoryCallCount
  }
  /** Duas requisições seguidas contra o MESMO servidor com loader. Iguais
   *  significa cache por requisição; a segunda menor significaria um
   *  DataLoader de processo, que serve dado obsoleto e inflaria o ganho
   *  medido. */
  perRequestIsolation: {
    note: string
    firstRequest: RepositoryCallCount
    secondRequest: RepositoryCallCount
    identical: boolean
  }
}

export interface BytesReport {
  note: string
  /** Soma dos corpos das cinco respostas REST, como o nível 2 os emite. */
  rest: number
  restByRequest: HttpCall[]
  /** O corpo único do `POST /graphql`, como o Apollo o emite. */
  graphql: number
  ratio: number
  /** Viés 1, a favor do GraphQL: o REST devolve o histórico INTEIRO do
   *  paciente porque o nível 2 não tem ordenação. Este é o total que o REST
   *  teria gasto se a quinta resposta trouxesse só os 3 exames usados. */
  restIfHistoryWereThree: number
  missingSortOverheadBytes: number
  /** Viés 1 (continuação): o REST também devolve campos que a visão composta
   *  não pede. Este é o total com TODAS as respostas projetadas nos campos
   *  que a query GraphQL pede — o piso do REST sob seleção perfeita de campos.
   *  As chaves estrangeiras (`patientId`, `requesterCrm`, `result.reportedBy`)
   *  continuam na projeção: elas não são campo supérfluo, são o mecanismo da
   *  travessia. */
  restWithOnlyRequestedFields: number
  unrequestedFieldOverheadBytes: number
  /** Viés 2, contra o GraphQL: `result.values` é uma lista de pares
   *  (`[{key,value}]`) porque GraphQL não tem `map<string, double>` — decisão
   *  2 do SDL. Os dois números abaixo são RE-SERIALIZAÇÕES do mesmo corpo,
   *  comparáveis entre si; o publicado em `graphql` é o corpo real do fio. */
  graphqlReserialized: number
  graphqlWithMapValues: number
  pairListOverheadBytes: number
  /** Viés 3, contra o GraphQL: o envelope `{"data":…}`, que o REST não paga —
   *  e que cada uma das cinco respostas REST também não paga cinco vezes,
   *  porque elas não têm envelope nenhum. */
  graphqlEnvelopeBytes: number
  /** Viés 4, contra o GraphQL, e minúsculo de propósito: o Apollo termina o
   *  corpo com `\n` e o Express do nível 2 não. É 1 byte, e ele está aqui em
   *  vez de escondido dentro do envelope porque `pairListOverheadBytes` é da
   *  ordem de 16 — num comparativo dessa granularidade, um byte não
   *  atribuído é um byte atribuído errado. */
  graphqlTrailingNewlineBytes: number
}

export interface EnvironmentReport {
  /** Só a major, pelo mesmo motivo do benchmark de payload: um bump de patch
   *  não muda contagem nenhuma e não deve derrubar o `git diff` do CI. */
  node: string
  graphql: string
  apolloServer: string
  dataloader: string
}

export interface RoundtripReport {
  scenario: {
    note: string
    examId: string
    patientId: string
    requesterCrm: string
    reportedByCrm: string
    previousExamIds: string[]
    graphqlQuery: string
  }
  httpRoundtrips: RoundtripCount
  sameDataGuard: SameDataGuard
  historyWindow: HistoryWindowReport
  repositoryCalls: RepositoryCallReport
  bytes: BytesReport
  environment: EnvironmentReport
}

// ---------------------------------------------------------------------------
// Infraestrutura da medição
// ---------------------------------------------------------------------------

const ROOT = join(__dirname, '..', '..')

function installedVersion(packageName: string): string {
  const packageJsonPath = join(ROOT, 'node_modules', ...packageName.split('/'), 'package.json')
  const pkg = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as { version: string }
  return pkg.version
}

const jsonBytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), 'utf8')

interface BootedApp {
  app: INestApplication
  url: string
  counter: RepositoryCallCounter
}

/** Sobe um dos três servidores em processo, com os repositórios trocados
 *  pelos que contam.
 *
 *  `listen(0)` e não uma porta fixa: o benchmark pode rodar ao lado dos
 *  testes e de um servidor de desenvolvimento, e uma porta fixa transformaria
 *  isso num EADDRINUSE intermitente. Mas é `listen` de verdade, e não só
 *  `init()` — é o mesmo caminho que `yarn start:graphql` percorre, incluindo
 *  o registro do middleware do Apollo no adapter HTTP. A lição do plano REST
 *  (27 testes verdes com o servidor respondendo 500 em toda requisição) foi
 *  cara o bastante para não ser desaprendida num benchmark.
 *
 *  `overrideProvider` em vez de um módulo próprio: o que sobe é o MESMO
 *  `AppModule` que o `main.ts` sobe, com a única diferença sendo a instância
 *  do repositório. Um módulo paralelo mediria uma montagem que ninguém
 *  publica. */
async function boot(module: unknown): Promise<BootedApp> {
  const counter = new RepositoryCallCounter()
  const moduleRef = await Test.createTestingModule({ imports: [module as never] })
    .overrideProvider(ExamRepository)
    .useValue(new CountingExamRepository(counter))
    .overrideProvider(PatientRepository)
    .useValue(new CountingPatientRepository(counter))
    .overrideProvider(PractitionerRepository)
    .useValue(new CountingPractitionerRepository(counter))
    .compile()

  // `logger: false`: a saída de `yarn benchmark:roundtrips` é o JSON medido,
  // não o banner de três servidores Nest subindo.
  const app = moduleRef.createNestApplication({ logger: false })
  await app.listen(0)
  const { port } = app.getHttpServer().address() as AddressInfo
  return { app, url: `http://127.0.0.1:${port}`, counter }
}

/** O cliente REST. Conta as requisições que FAZ, uma a uma — é essa contagem
 *  que vira o número publicado, e não uma leitura do código do controller. */
class CountingRestClient {
  readonly calls: HttpCall[] = []

  constructor(private readonly url: string) {}

  async get<T>(path: string): Promise<T> {
    const response = await request(this.url).get(path)
    // Um 500 silencioso viraria um corpo pequeno e um número bonito. O
    // benchmark precisa quebrar aqui, não publicar.
    if (response.status !== 200) {
      throw new Error(`GET ${path} answered ${response.status}, expected 200`)
    }
    this.calls.push({ request: `GET ${path}`, bytes: Buffer.byteLength(response.text, 'utf8') })
    return response.body as T
  }
}

interface GraphqlResponse<T> {
  data?: T
  errors?: { message: string; extensions?: { code?: string } }[]
}

interface GraphqlCall<T> {
  data: T
  text: string
  bytes: number
}

async function postGraphql<T>(url: string, query: string): Promise<GraphqlCall<T>> {
  const response = await request(url).post('/graphql').send({ query })
  if (response.status !== 200) {
    throw new Error(`POST /graphql answered ${response.status}, expected 200`)
  }
  const body = response.body as GraphqlResponse<T>
  // Em GraphQL o status HTTP deixa de ser o canal de erro: um 200 pode
  // carregar `errors` e `data: null`. Checar só o status mediria o tamanho de
  // uma mensagem de erro e chamaria isso de visão composta.
  if (body.errors !== undefined || body.data === undefined || body.data === null) {
    throw new Error(`POST /graphql answered with errors: ${JSON.stringify(body.errors)}`)
  }
  return {
    data: body.data,
    text: response.text,
    bytes: Buffer.byteLength(response.text, 'utf8'),
  }
}

interface ComposedExamGraphql {
  id: string
  status: string
  result: {
    values: { key: string; value: number }[]
    notes: string | null
    reportedBy: { crm: string; name: string }
  } | null
  patient: { id: string; name: string; insurance: string }
  requester: { crm: string; name: string }
  previousExams: { id: string; requestedAt: string }[]
}

interface ListedExamGraphql {
  id: string
  patient: { name: string }
}

// ---------------------------------------------------------------------------
// A medição
// ---------------------------------------------------------------------------

export async function measureRoundtrips(): Promise<RoundtripReport> {
  const rest = await boot(RestAppModule)
  const graphql = await boot(GraphqlAppModule)
  const loaded = await boot(LoaderAppModule)

  try {
    // --- (a) idas e voltas HTTP, lado REST ---------------------------------
    //
    // O cliente faz exatamente o que um cliente REST precisa fazer: pega o
    // exame, segue cada chave estrangeira e busca o histórico. Nada aqui é
    // estimado.
    rest.counter.reset()
    const client = new CountingRestClient(rest.url)

    const restExam = await client.get<Exam>(`/exams/${TARGET_EXAM_ID}`)
    assertComposedViewIsComplete(restExam)
    const restResult = restExam.result
    if (restResult === null) throw new Error('unreachable: guarded above')

    const restPatient = await client.get<{ id: string; name: string; insurance: string }>(
      `/patients/${restExam.patientId}`,
    )
    const restRequester = await client.get<{ crm: string; name: string }>(
      `/practitioners/${restExam.requesterCrm}`,
    )
    const restReporter = await client.get<{ crm: string; name: string }>(
      `/practitioners/${restResult.reportedBy}`,
    )

    // A requisição que o nível 2 NÃO consegue estreitar: sem parâmetro de
    // ordenação, pedir `?limit=4` devolveria os quatro exames mais ANTIGOS do
    // paciente (o repositório corta em ordem de inserção). O cliente REST
    // real carrega o histórico inteiro e ordena localmente. A contagem de
    // idas e voltas não muda; os bytes, sim — e os dois ficam medidos.
    const restHistory = await client.get<Exam[]>(`/exams?patientId=${restExam.patientId}`)
    const restPrevious = sortMostRecentFirst(
      restHistory.filter((e) => e.id !== TARGET_EXAM_ID),
    ).slice(0, PREVIOUS_LIMIT)

    const restCalls = rest.counter.snapshot()
    const restRequests = [...client.calls]

    // A alternativa recusada, executada de verdade para ficar registrada —
    // e DEPOIS do snapshot, para não entrar em nenhuma contagem publicada.
    const windowClient = new CountingRestClient(rest.url)
    const naiveWindow = await windowClient.get<Exam[]>(
      `/exams?patientId=${restExam.patientId}&limit=${NAIVE_HISTORY_LIMIT}`,
    )
    const naiveWindowIds = naiveWindow.filter((e) => e.id !== TARGET_EXAM_ID).map((e) => e.id)
    rest.counter.reset()

    // --- (a) idas e voltas HTTP, lado GraphQL, e (b) sem DataLoader --------
    graphql.counter.reset()
    const composed = await postGraphql<{ exam: ComposedExamGraphql }>(graphql.url, COMPOSED_QUERY)
    const composedCalls = graphql.counter.snapshot()
    const graphqlExam = composed.data.exam
    const graphqlResult = graphqlExam.result
    if (graphqlResult === null) {
      throw new Error(`exam ${graphqlExam.id} answered without a result over GraphQL`)
    }

    // A guarda que torna a comparação válida. Ver `assertSameComposedView`.
    const restView = {
      patientId: restExam.patientId,
      requesterCrm: restExam.requesterCrm,
      reportedBy: restResult.reportedBy,
      previousExamIds: restPrevious.map((e) => e.id),
    }
    const graphqlView = {
      patientId: graphqlExam.patient.id,
      requesterCrm: graphqlExam.requester.crm,
      reportedBy: graphqlResult.reportedBy.crm,
      previousExamIds: graphqlExam.previousExams.map((e) => e.id),
    }
    assertSameComposedView(restView, graphqlView)

    // --- (c) a mesma visão composta, com DataLoader por requisição ---------
    loaded.counter.reset()
    const composedLoaded = await postGraphql<{ exam: ComposedExamGraphql }>(
      loaded.url,
      COMPOSED_QUERY,
    )
    const composedLoadedCalls = loaded.counter.snapshot()
    assertLoaderChangedNothing(composed.text, composedLoaded.text)

    // Segunda requisição contra o MESMO servidor: as contagens precisam
    // repetir. Se os loaders fossem de processo em vez de por requisição,
    // esta segunda rodada acusaria menos chamadas — e o ganho publicado seria
    // o de um cache que serve dado obsoleto.
    loaded.counter.reset()
    await postGraphql<{ exam: ComposedExamGraphql }>(loaded.url, COMPOSED_QUERY)
    const secondRequestCalls = loaded.counter.snapshot()

    // --- (b) e (c) na listagem: onde o N+1 é visível ----------------------
    graphql.counter.reset()
    const listed = await postGraphql<{ exams: ListedExamGraphql[] }>(graphql.url, LIST_QUERY)
    const listCalls = graphql.counter.snapshot()

    loaded.counter.reset()
    const listedLoaded = await postGraphql<{ exams: ListedExamGraphql[] }>(loaded.url, LIST_QUERY)
    const listLoadedCalls = loaded.counter.snapshot()
    assertLoaderChangedNothing(listed.text, listedLoaded.text)

    const distinctPatients = new Set(listed.data.exams.map((e) => e.patient.name)).size

    // --- (d) bytes ---------------------------------------------------------
    const restBytes = restRequests.reduce((total, call) => total + call.bytes, 0)
    const historyBytes = restRequests[restRequests.length - 1].bytes
    const restIfHistoryWereThree = restBytes - historyBytes + jsonBytes(restPrevious)

    // Projeção nos campos que a query GraphQL pede. As três chaves
    // estrangeiras ficam: sem elas o cliente REST não chega nas requisições
    // 2, 3 e 4 — elas são o mecanismo da travessia, não campo supérfluo.
    const restWithOnlyRequestedFields =
      jsonBytes({
        id: restExam.id,
        patientId: restExam.patientId,
        requesterCrm: restExam.requesterCrm,
        status: restExam.status,
        result: {
          values: restResult.values,
          notes: restResult.notes,
          reportedBy: restResult.reportedBy,
        },
      }) +
      jsonBytes({ id: restPatient.id, name: restPatient.name, insurance: restPatient.insurance }) +
      jsonBytes({ crm: restRequester.crm, name: restRequester.name }) +
      jsonBytes({ crm: restReporter.crm, name: restReporter.name }) +
      jsonBytes(restPrevious.map((e) => ({ id: e.id, requestedAt: e.requestedAt })))

    // O custo da decisão 2 do SDL, isolado: o MESMO corpo com `values` como
    // mapa. Os dois são re-serializações, comparáveis entre si.
    const graphqlReserialized = jsonBytes(composed.data)
    const withMapValues = {
      exam: {
        ...graphqlExam,
        result: {
          ...graphqlResult,
          values: Object.fromEntries(graphqlResult.values.map((v) => [v.key, v.value])),
        },
      },
    }
    const graphqlWithMapValues = jsonBytes(withMapValues)

    // O Apollo termina o corpo com `\n`; o Express do nível 2 não. Fica
    // separado do envelope para que `graphqlEnvelopeBytes` seja exatamente
    // `{"data":` + `}` e não um número com um byte de origem desconhecida
    // dentro.
    const graphqlTrailingNewlineBytes = composed.text.endsWith('\n') ? 1 : 0

    const report: RoundtripReport = {
      scenario: {
        note: 'Os dois lados derivam do mesmo id de exame e a guarda assertSameComposedView recusa a medicao se eles enxergarem historicos diferentes. O alvo precisa ter result (senao a travessia reportedBy nao existe) e ser o exame mais recente do paciente (senao a exclusao do proprio exame nao e exercitada).',
        examId: TARGET_EXAM_ID,
        patientId: restExam.patientId,
        requesterCrm: restExam.requesterCrm,
        reportedByCrm: restResult.reportedBy,
        previousExamIds: graphqlView.previousExamIds,
        graphqlQuery: COMPOSED_QUERY,
      },
      httpRoundtrips: {
        note: 'Requisicoes HTTP executadas de verdade contra servidores em processo e contadas uma a uma. "Ida e volta" aqui e CONTAGEM, nao tempo: os repositorios sao em memoria e nao ha rede real nem latencia envolvida.',
        rest: restRequests.length,
        graphql: 1,
        restRequests,
        graphqlRequests: [{ request: 'POST /graphql', bytes: composed.bytes }],
      },
      sameDataGuard: {
        note: 'Se estes dois conjuntos divergirem, a medicao compara dados diferentes e credita a diferenca ao protocolo. A guarda lanca em vez de publicar.',
        restPatientId: restView.patientId,
        graphqlPatientId: graphqlView.patientId,
        restPreviousExamIds: restView.previousExamIds,
        graphqlPreviousExamIds: graphqlView.previousExamIds,
        match: true,
      },
      historyWindow: {
        note: 'O nivel 2 nao tem parametro de ordenacao, entao o cliente REST busca o historico inteiro do paciente e ordena localmente. A alternativa (?limit=4) devolveria os exames mais ANTIGOS, porque ExamRepository.list corta em ordem de insercao — ela foi executada e seus ids ficam gravados abaixo.',
        strategy: 'full history, sorted on the client',
        examsReturned: restHistory.length,
        examsUsed: restPrevious.length,
        overFetchedExams: restHistory.length - restPrevious.length - 1,
        rejectedAlternativeRequest: `GET /exams?patientId=${restExam.patientId}&limit=${NAIVE_HISTORY_LIMIT}`,
        rejectedAlternativeIds: naiveWindowIds,
        rejectedAlternativeMatchesGraphql:
          naiveWindowIds.slice(0, PREVIOUS_LIMIT).join(',') ===
          graphqlView.previousExamIds.join(','),
      },
      repositoryCalls: {
        note: 'total conta chamadas de metodo; rows conta as linhas que elas devolveram. O DataLoader derruba o primeiro e, nesta persistencia, SOBE o segundo: os repositorios em memoria nao tem busca em lote por ids, entao a unica leitura que responde N chaves numa chamada e list(), que le a colecao inteira. Num repositorio SQL o lote seria um WHERE id IN (...) e esse custo nao existiria.',
        composedView: {
          rest: restCalls,
          graphqlWithoutLoader: composedCalls,
          graphqlWithLoader: composedLoadedCalls,
        },
        listWithNestedPatient: {
          note: 'Uma travessia por item da resposta: e aqui que o N+1 aparece como 1 + N.',
          query: LIST_QUERY,
          examsRequested: LIST_LIMIT,
          distinctPatients,
          graphqlWithoutLoader: listCalls,
          graphqlWithLoader: listLoadedCalls,
        },
        perRequestIsolation: {
          note: 'Duas requisicoes seguidas contra o mesmo servidor com loader. Contagens iguais significam cache por requisicao; a segunda menor significaria um DataLoader de processo, servindo dado obsoleto e inflando o ganho medido.',
          firstRequest: composedLoadedCalls,
          secondRequest: secondRequestCalls,
          identical: JSON.stringify(composedLoadedCalls) === JSON.stringify(secondRequestCalls),
        },
      },
      bytes: {
        note: 'So o corpo das respostas: sem cabecalho HTTP de nenhum dos dois lados, como na medicao de payload. Os vieses correm nos dois sentidos e estao quantificados nos campos abaixo.',
        rest: restBytes,
        restByRequest: restRequests,
        graphql: composed.bytes,
        ratio: Number((composed.bytes / restBytes).toFixed(4)),
        restIfHistoryWereThree,
        missingSortOverheadBytes: restBytes - restIfHistoryWereThree,
        restWithOnlyRequestedFields,
        unrequestedFieldOverheadBytes: restIfHistoryWereThree - restWithOnlyRequestedFields,
        graphqlReserialized,
        graphqlWithMapValues,
        pairListOverheadBytes: graphqlReserialized - graphqlWithMapValues,
        graphqlEnvelopeBytes:
          composed.bytes - graphqlReserialized - graphqlTrailingNewlineBytes,
        graphqlTrailingNewlineBytes,
      },
      environment: {
        node: process.version.split('.')[0],
        graphql: installedVersion('graphql'),
        apolloServer: installedVersion('@apollo/server'),
        dataloader: installedVersion('dataloader'),
      },
    }

    return report
  } finally {
    // Sem isto o `yarn benchmark:roundtrips` escreveria o arquivo e ficaria
    // pendurado com três servidores HTTP vivos.
    await rest.app.close()
    await graphql.app.close()
    await loaded.app.close()
  }
}
