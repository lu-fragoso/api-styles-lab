import { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { AppModule } from './app.module'

// Porta de teste; não colide com a 3020 de produção — mesma convenção do
// spec do gRPC, que sobe na 3110 contra a 3010.
const PORT = 3120
const URL = `http://127.0.0.1:${PORT}`

// O alvo da visão composta inteira. A escolha dele é carregada por três
// requisitos, e o terceiro só apareceu ao quebrar o código de propósito:
//
// 1. Precisa ter `result`, senão `result.reportedBy` — a quarta travessia —
//    não é exercitada. Só exames 'completed' têm.
// 2. Precisa de pelo menos 3 outros exames do mesmo paciente, senão
//    `previousExams(limit: 3)` não enche.
// 3. Precisa ser o exame MAIS RECENTE do seu paciente. Com EXM-00004, que é
//    o mais antigo, remover a exclusão do próprio exame em `previousExams`
//    não quebrava teste nenhum: ele entraria na lista em décimo lugar e o
//    corte em 3 o descartaria de qualquer forma. A asserção de que a lista
//    não contém o próprio exame passava sem guardar nada.
//
// O seed faz o índice do paciente ser `i % 20` e o do status `i % 4`; como 20
// é múltiplo de 4, TODO exame de um mesmo paciente cai no mesmo status.
// PAT-0004 (índice 3) é um dos cinco pacientes cujos 10 exames são todos
// 'completed' — por isso o alvo está nele, e não em PAT-0001, cujos exames
// nunca têm `result`. EXM-00184 é o último deles.
const TARGET = 'EXM-00184'

// As mutações deste spec escrevem em PAT-0002 de propósito: as contagens
// fixadas abaixo usam PAT-0001 e o alvo composto usa PAT-0004, então nenhuma
// asserção de leitura muda por causa de uma escrita.
const WRITE_PATIENT = 'PAT-0002'

describe('GraphQL exams API', () => {
  let app: INestApplication

  // Um único servidor no beforeAll, como o spec do gRPC, e não um por teste
  // como os specs REST: aqui há uma porta fixa envolvida, e abrir/fechar a
  // 3120 vinte vezes seguidas é uma fonte de EADDRINUSE sem contrapartida.
  //
  // O preço é que o ExamRepository é compartilhado pelo describe inteiro. Os
  // testes que ESCREVEM estão todos declarados por último, e o único que
  // depende da contagem global deriva o id esperado do total corrente em vez
  // de fixar um literal — o mesmo arranjo que o spec do gRPC documenta.
  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile()
    app = moduleRef.createNestApplication()
    // `listen` de verdade, e não só `init()`: o defeito que custou caro neste
    // repositório (27 testes verdes com o servidor respondendo 500 em toda
    // requisição) passou por aqui. Um supertest contra uma porta real executa
    // o mesmo caminho que o `yarn start:graphql`, incluindo o registro do
    // middleware do Apollo no adapter HTTP.
    await app.listen(PORT)
  })

  afterAll(async () => {
    await app.close()
  })

  const post = (query: string) => request(URL).post('/graphql').send({ query })

  it('returns one exam by id, with the schema enum names', async () => {
    const response = await post(`{ exam(id: "${TARGET}") { id type status requestedAt } }`)

    expect(response.status).toBe(200)
    expect(response.body.data.exam).toEqual({
      id: TARGET,
      // SCREAMING_SNAKE sem prefixo e sem sentinela: o nome do fio, não o do
      // domínio ('tsh'/'completed'). Fixar os dois pega um resolver que
      // esquecesse de passar pelo mapper e devolvesse o exame cru.
      type: 'TSH',
      status: 'COMPLETED',
      requestedAt: '2026-07-03T00:00:00.000Z',
    })
  })

  // Decisão 3 do SDL. As DUAS asserções importam: checar só o `null` deixaria
  // passar uma regressão que lançasse NotFound e ainda assim serializasse
  // `exam: null` — a resposta pareceria certa com um erro pendurado ao lado.
  it('returns null without any errors for a missing id', async () => {
    const response = await post('{ exam(id: "EXM-99999") { id } }')

    expect(response.status).toBe(200)
    expect(response.body.data.exam).toBeNull()
    expect(response.body.errors).toBeUndefined()
  })

  // O cenário C: exame + paciente + médico solicitante + quem laudou +
  // histórico, tudo numa requisição só. É a afirmação que o README publica
  // sem número, e o que a Task 3 vai medir contra as cinco idas e voltas do
  // REST.
  it('answers the whole composed view in a single request', async () => {
    const response = await post(`{
      exam(id: "${TARGET}") {
        id
        status
        result { values { key value } notes reportedBy { crm name } }
        patient { id name insurance }
        requester { crm name }
        previousExams(limit: 3) { id requestedAt }
      }
    }`)

    expect(response.status).toBe(200)
    expect(response.body.errors).toBeUndefined()

    const exam = response.body.data.exam
    expect(exam.patient).toEqual({ id: 'PAT-0004', name: 'Patient 4', insurance: 'SulAmerica' })
    expect(exam.requester).toEqual({ crm: 'CRM-10003', name: 'Practitioner 4' })
    // `reportedBy` já é a entidade, não o CRM cru que o REST devolve. É a
    // travessia que custa ao cliente REST a quinta requisição.
    expect(exam.result.reportedBy).toEqual({ crm: 'CRM-10000', name: 'Practitioner 1' })
    expect(exam.result.values).toEqual([{ key: 'tsh', value: 4 }])

    // Ids literais, e não só o comprimento: o comprimento sozinho passaria
    // verde se o resolver devolvesse os TRÊS MAIS ANTIGOS, ou os três
    // primeiros na ordem de inserção do repositório. Estes são os três mais
    // recentes de PAT-0004, em ordem decrescente.
    expect(exam.previousExams.map((e: { id: string }) => e.id)).toEqual([
      'EXM-00164',
      'EXM-00144',
      'EXM-00124',
    ])
    expect(exam.previousExams).toHaveLength(3)
    expect(exam.previousExams.some((e: { id: string }) => e.id === TARGET)).toBe(false)
  })

  // Decisão 1 do SDL, cobrada pelo servidor e não só documentada: a chave
  // estrangeira não é um campo do grafo. Quem quer o id do paciente pede
  // `patient { id }`.
  it('refuses to expose the foreign key as a field, offering the edge instead', async () => {
    const response = await post(`{ exam(id: "${TARGET}") { id patientId } }`)

    expect(response.status).toBe(400)
    expect(response.body.errors[0].extensions.code).toBe('GRAPHQL_VALIDATION_FAILED')
  })

  // Daqui até o bloco de escrita, as contagens são os mesmos literais que os
  // níveis REST e o gRPC fixam: a superfície de filtro é a mesma nos três
  // transportes, e esses números são o que prova isso.
  it('lists the whole seeded collection', async () => {
    const response = await post('{ exams { id } }')
    expect(response.body.data.exams).toHaveLength(200)
  })

  it('filters by status', async () => {
    const response = await post('{ exams(status: COMPLETED) { id status } }')
    const exams = response.body.data.exams
    expect(exams).toHaveLength(50)
    expect(exams.every((e: { status: string }) => e.status === 'COMPLETED')).toBe(true)
  })

  it('filters by patient', async () => {
    // 200 exames / 20 pacientes = 10, então só contar passaria igual se o
    // filtro não filtrasse nada e devolvesse os 10 primeiros. A asserção que
    // importa é que todo item é DESTE paciente — e aqui ela só pode ser feita
    // atravessando a aresta, porque o id do paciente não é um campo.
    const response = await post('{ exams(patientId: "PAT-0001") { id patient { id } } }')
    const exams = response.body.data.exams
    expect(exams).toHaveLength(10)
    expect(exams.every((e: { patient: { id: string } }) => e.patient.id === 'PAT-0001')).toBe(true)
  })

  it('applies the limit', async () => {
    const response = await post('{ exams(limit: 10) { id } }')
    expect(response.body.data.exams).toHaveLength(10)
  })

  // Um argumento nullable do SDL tem três estados; um filtro só tem dois.
  // Sem a normalização de `null` para ausente, o `null` chegaria ao
  // ExamRepository, que testa `!== undefined`, e a resposta seria uma lista
  // VAZIA com HTTP 200 — a pior forma de falhar, porque parece legítima.
  it('treats an explicitly null filter as no filter at all', async () => {
    const response = await post('{ exams(patientId: null, status: null, limit: null) { id } }')
    expect(response.body.errors).toBeUndefined()
    expect(response.body.data.exams).toHaveLength(200)
  })

  it('treats a limit of zero as an empty page, like ?limit=0 does', async () => {
    const response = await post('{ exams(limit: 0) { id } }')
    expect(response.body.errors).toBeUndefined()
    expect(response.body.data.exams).toEqual([])
  })

  it('rejects a negative limit instead of silently dropping the tail', async () => {
    const response = await post('{ exams(limit: -5) { id } }')

    // `slice(0, -5)` devolveria 195 itens com HTTP 200 e sem erro nenhum —
    // foi o defeito que a revisão do gRPC encontrou. `data` nulo é o que
    // separa esta asserção de uma listagem bem-sucedida: um resolver sem a
    // guarda produziria `data.exams` com 195 itens e `errors` ausente.
    expect(response.body.data).toBeNull()
    expect(response.body.errors[0].extensions.code).toBe('BAD_USER_INPUT')
  })

  // O enum do schema é validado ANTES do resolver, pelo próprio servidor
  // GraphQL — o resolver nunca vê 'BOGUS'. O contraste com o gRPC é direto:
  // lá o `.proto` carregado com `enums: String` deixa passar um NÚMERO fora
  // da faixa e o controller precisa traduzir a exceção do mapper na mão.
  // Este teste fixa que a validação acontece noutro lugar, e que ela tem
  // outro código — `GRAPHQL_VALIDATION_FAILED`, não `BAD_USER_INPUT`.
  it('rejects an enum value the schema does not declare, before the resolver runs', async () => {
    const response = await post('{ exams(status: BOGUS) { id } }')

    expect(response.body.errors[0].extensions.code).toBe('GRAPHQL_VALIDATION_FAILED')
    expect(response.body.data).toBeUndefined()
  })

  it('defaults previousExams to three when the client omits the limit', async () => {
    const response = await post(`{ exam(id: "${TARGET}") { previousExams { id } } }`)
    // O default vem do SDL (`limit: Int! = 3`) e é aplicado pelo servidor
    // antes do resolver. Fixar os ids, e não só o comprimento, é o que
    // garante que o default é 3 e não um `slice` sem limite que por acaso
    // devolveu 3 itens.
    expect(response.body.data.exam.previousExams.map((e: { id: string }) => e.id)).toEqual([
      'EXM-00164',
      'EXM-00144',
      'EXM-00124',
    ])
  })

  it('rejects a negative limit on previousExams as well', async () => {
    const response = await post(`{ exam(id: "${TARGET}") { previousExams(limit: -1) { id } } }`)

    // `Exam.previousExams` é `[Exam!]!`, então o erro propaga até `exam`, que
    // é nullable — `data.exam` vira null em vez de `data` inteiro.
    expect(response.body.data.exam).toBeNull()
    expect(response.body.errors[0].extensions.code).toBe('BAD_USER_INPUT')
  })

  // A diferença mais consequente entre GraphQL e os outros dois estilos do
  // repositório, e a razão de este teste existir: o código de status HTTP
  // deixa de ser o canal de erro.
  //
  // Os números abaixo são o que o Apollo 5 DE FATO respondeu, verificado com
  // curl contra o servidor na 3020 antes de o teste ser escrito — não o que
  // se esperava que ele respondesse. A fronteira fica entre erro de EXECUÇÃO
  // (resolver) e erro de PROTOCOLO (parse/validação):
  //
  //   - erro de resolver  -> HTTP 200, com `errors` no corpo
  //   - query malformada  -> HTTP 400, sem campo `data` nenhum
  //
  // O REST responderia 400 nos dois casos e o gRPC INVALID_ARGUMENT nos
  // dois. Aqui um cliente que ramifique só no status HTTP trata um erro de
  // negócio como sucesso.
  it('stops using the HTTP status code as the error channel for execution errors', async () => {
    const executionError = await post('{ exams(limit: -5) { id } }')
    expect(executionError.status).toBe(200)
    expect(executionError.body.errors).toHaveLength(1)
    expect(executionError.body.errors[0].extensions.code).toBe('BAD_USER_INPUT')

    // É só o erro de PROTOCOLO que ainda sai pelo status: aqui a requisição
    // nem chega a ser uma operação GraphQL válida.
    const malformed = await post('{ exam(id: }')
    expect(malformed.status).toBe(400)
    expect(malformed.body.errors[0].extensions.code).toBe('GRAPHQL_PARSE_FAILED')
    expect(malformed.body.data).toBeUndefined()
  })

  // O default do Apollo 5 fora de producao e anexar `extensions.stacktrace` a
  // toda resposta de erro — com os caminhos absolutos da maquina que rodou o
  // servidor. Como o corpo de erro e parte do contrato que o README demonstra,
  // ele nao pode mudar de forma conforme `NODE_ENV`, e muito menos carregar o
  // home de quem escreveu o codigo. O `includeStacktraceInErrorResponses` do
  // `app.module.ts` desliga isso; este teste e o que impede o default de
  // voltar numa atualizacao do Apollo sem ninguem notar.
  it('leaks no stack trace in the error body, in any environment', async () => {
    const response = await post('{ exams(limit: -5) { id } }')
    const [error] = response.body.errors

    expect(error.extensions.code).toBe('BAD_USER_INPUT')
    expect(error.extensions.stacktrace).toBeUndefined()
    // A asserção sobre o corpo inteiro é o que pega a pilha reaparecendo em
    // outra chave que não `extensions.stacktrace`.
    expect(JSON.stringify(response.body)).not.toMatch(/\.ts:\d+:\d+|node_modules/)
    // O que o cliente precisa para agir continua lá.
    expect(error.message).toBe('invalid limit: -5')
    expect(error.path).toEqual(['exams'])
  })

  // --- daqui para baixo os testes ESCREVEM no repositório compartilhado ---

  it('requests a new exam and returns it already requested', async () => {
    // O id esperado é derivado do total corrente em vez de fixado em
    // 'EXM-00201' para que a asserção continue correta se outro teste de
    // escrita entrar antes dele — fixar o literal faria este teste depender
    // da ordem de declaração dos vizinhos.
    const before = await post('{ exams { id } }')
    const total = before.body.data.exams.length

    const response = await post(`mutation {
      requestExam(input: { patientId: "${WRITE_PATIENT}", requesterCrm: "CRM-10000", type: GLUCOSE }) {
        id type status requestedAt completedAt result { notes }
      }
    }`)

    expect(response.body.errors).toBeUndefined()
    expect(response.body.data.requestExam).toEqual({
      id: `EXM-${String(total + 1).padStart(5, '0')}`,
      type: 'GLUCOSE',
      status: 'REQUESTED',
      // Pino de determinismo: trocar o CREATION_DATE fixo do repositório por
      // `new Date()` precisa quebrar aqui, não no benchmark.
      requestedAt: '2026-01-01T00:00:00.000Z',
      // `null` explícito, não campo ausente — contraste direto com o
      // Protobuf, onde a omissão É a codificação da ausência.
      completedAt: null,
      result: null,
    })
  })

  // O RequestExam do gRPC ACEITA os dois valores abaixo e cria um exame com a
  // chave estrangeira vazia; `docs/dominio.md` registra isso como falha
  // conhecida. Estes dois testes são o contraste material para o ADR.
  it('rejects an empty patientId instead of creating a dangling exam', async () => {
    const response = await post(
      'mutation { requestExam(input: { patientId: "", requesterCrm: "CRM-10000", type: GLUCOSE }) { id } }',
    )

    expect(response.body.data).toBeNull()
    expect(response.body.errors[0].extensions.code).toBe('BAD_USER_INPUT')
  })

  it('rejects a blank requesterCrm, which is not a more valid key than an empty one', async () => {
    const response = await post(
      `mutation { requestExam(input: { patientId: "${WRITE_PATIENT}", requesterCrm: "   ", type: GLUCOSE }) { id } }`,
    )

    expect(response.body.data).toBeNull()
    expect(response.body.errors[0].extensions.code).toBe('BAD_USER_INPUT')
  })

  // A integridade referencial não é checada por `requestExam` — ele só recusa
  // vazio —, então um id de paciente inexistente CRIA um exame com a aresta
  // pendurada. É a única forma honesta de exercitar esse caminho sem mutilar
  // o repositório, e o que ela fixa é a escolha de lançar em vez de devolver
  // `null`: `Exam.patient` é `Patient!`, e um null ali seria uma mentira
  // sobre o schema.
  it('reports an unresolvable non-null edge as an error, not as a null patient', async () => {
    const created = await post(
      'mutation { requestExam(input: { patientId: "PAT-9999", requesterCrm: "CRM-10000", type: GLUCOSE }) { id } }',
    )
    const id = created.body.data.requestExam.id

    const response = await post(`{ exam(id: "${id}") { id patient { id } } }`)

    expect(response.status).toBe(200)
    expect(response.body.data.exam).toBeNull()
    // Não é BAD_USER_INPUT: o cliente pediu um campo que o schema promete e
    // não tem nada a corrigir na requisição dele. A chave pendurada é do
    // servidor.
    //
    // E não é `INTERNAL_SERVER_ERROR`, que foi o primeiro código escrito
    // aqui: esse é o que o Apollo carimba em TODO erro sem código, inclusive
    // no "Cannot return null for non-nullable field" que ele próprio gera.
    // Com ele, trocar o `throw` do resolver por um `return null` deixava
    // estes 19 testes verdes — o teste não distinguia a detecção deliberada
    // da queixa genérica do framework. O código próprio é o que lhe devolve
    // poder de discriminação.
    expect(response.body.errors[0].extensions.code).toBe('DANGLING_REFERENCE')
    expect(response.body.errors[0].path).toEqual(['exam', 'patient'])
  })
})
