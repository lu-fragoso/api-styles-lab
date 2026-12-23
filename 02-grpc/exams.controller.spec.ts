import { status as GrpcStatus } from '@grpc/grpc-js'
import { INestMicroservice } from '@nestjs/common'
import { MicroserviceOptions, Transport } from '@nestjs/microservices'
import { Test } from '@nestjs/testing'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { AppModule } from './app.module'
import { createExamsClient, type ExamsClient } from './grpc-client'
import { LOADER_OPTIONS } from './loader-options'

const URL = '127.0.0.1:3110' // porta de teste, nao colide com a 3010 de producao

describe('gRPC ExamsService', () => {
  let app: INestMicroservice
  let client: ExamsClient

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile()
    app = moduleRef.createNestMicroservice<MicroserviceOptions>({
      transport: Transport.GRPC,
      options: {
        package: 'exams',
        protoPath: join(__dirname, 'exams.proto'),
        url: URL,
        // Sem isto, o loadSync do servidor cai nos defaults do
        // @grpc/proto-loader (enums numericos), enquanto o cliente usa
        // LOADER_OPTIONS (enums: String) — o mesmo .proto interpretado de
        // duas formas, o defeito que o plano avisa para evitar.
        loader: LOADER_OPTIONS,
      },
    })
    await app.listen()
    client = createExamsClient(URL)
  })

  afterAll(async () => {
    // Fecha o canal do cliente antes do servidor: caso contrario o canal gRPC
    // fica tentando reconectar/realizar keepalive contra uma porta que ja
    // nao escuta, o que pode segurar o processo do worker do Vitest aberto.
    client.close()
    await app.close()
  })

  it('returns one exam by id', async () => {
    const exam = await client.getExam({ id: 'EXM-00001' })
    expect(exam.id).toBe('EXM-00001')
    expect(exam.status).toBe('EXAM_STATUS_REQUESTED')
    expect(exam.patientId).toBe('PAT-0001')
  })

  it('fails with NOT_FOUND for a missing id', async () => {
    await expect(client.getExam({ id: 'EXM-99999' })).rejects.toThrow(/not found/i)
  })

  // O codigo gRPC e o contrato de verdade entre linguagens: um cliente em Go
  // ou Java nao le a mensagem em ingles, ele ramifica no `code`. Um teste que
  // so checa a mensagem deixaria passar uma regressao que trocasse o codigo
  // (ex.: NOT_FOUND por INVALID_ARGUMENT) mantendo um texto parecido.
  it('reports NOT_FOUND as the gRPC status code for a missing id', async () => {
    await expect(client.getExam({ id: 'EXM-99999' })).rejects.toMatchObject({
      code: GrpcStatus.NOT_FOUND,
    })
  })

  it('lists the whole collection with its real total', async () => {
    const response = await client.listExams({})
    expect(response.items).toHaveLength(200)
    expect(response.total).toBe(200)
  })

  it('filters by status', async () => {
    const response = await client.listExams({ status: 'EXAM_STATUS_COMPLETED' })
    expect(response.items).toHaveLength(50)
    expect(response.total).toBe(50)
  })

  // EXAM_STATUS_UNSPECIFIED explicito e tratado como "sem filtro", nao como
  // erro. O campo e `optional ExamStatus status = 2`, e `optional` em proto3
  // restaura presenca explicita: o servidor CONSEGUE distinguir "ausente" de
  // "mandado com o valor zero". A escolha de colapsar os dois e deliberada —
  // para um filtro, as duas leituras significam a mesma intencao. Este teste
  // registra a decisao para que ninguem a troque por engano achando que e um
  // bug (RequestExam, ao contrario, rejeita o mesmo valor: `type` la nao e
  // `optional`, entao ausencia e zero sao de fato indistinguiveis e aceitar
  // criaria um exame com tipo inventado).
  it('treats an explicit UNSPECIFIED status as no filter at all', async () => {
    const response = await client.listExams({ status: 'EXAM_STATUS_UNSPECIFIED' })
    expect(response.items).toHaveLength(200)
    expect(response.total).toBe(200)
  })

  it('reports the unlimited total when a limit is applied', async () => {
    const response = await client.listExams({ limit: 10 })
    expect(response.items).toHaveLength(10)
    expect(response.total).toBe(200)
  })

  it('filters by patient, matching the REST levels', async () => {
    const response = await client.listExams({ patientId: 'PAT-0001' })
    // 200 exames / 20 pacientes = 10, entao so contar passaria igual se o
    // filtro nao filtrasse nada e devolvesse os 10 primeiros. A assercao que
    // importa e que todo item e DESTE paciente.
    expect(response.items).toHaveLength(10)
    expect(response.items.every((e) => e.patientId === 'PAT-0001')).toBe(true)
    expect(response.total).toBe(10)
  })

  // `limit` e int32: um cliente conforme pode mandar zero ou negativo, e a
  // superficie de filtro precisa ser a mesma do REST — senao o benchmark
  // compara duas APIs diferentes e credita a diferenca ao protocolo.
  it('treats an explicit limit of zero as an empty page, like ?limit=0 does', async () => {
    const response = await client.listExams({ limit: 0 })
    expect(response.items).toHaveLength(0)
    expect(response.total).toBe(200)
  })

  it('rejects a negative limit instead of silently dropping the tail', async () => {
    // `slice(0, -5)` descartaria os 5 ultimos e devolveria 195 com
    // `total: 200` — numero errado, sem erro nenhum. Os niveis REST
    // respondem 400 para o mesmo valor.
    await expect(client.listExams({ limit: -5 })).rejects.toMatchObject({
      code: GrpcStatus.INVALID_ARGUMENT,
    })
  })

  it('reports INVALID_ARGUMENT for an out-of-range status number', async () => {
    // Um NOME desconhecido nao chega ate aqui: o protobufjs do lado do
    // cliente nao consegue codificar 'EXAM_STATUS_BOGUS' e o campo sai da
    // mensagem, entao o servidor so ve uma listagem sem filtro. O que um
    // cliente conforme de outra linguagem PODE mandar e um numero fora da
    // faixa do enum — e ai, com `enums: String`, o que chega e o proprio
    // numero, nao uma string. E por isso que `fromProtoStatus` aceita
    // `string | number` e lanca nos dois casos.
    await expect(client.listExams({ status: 99 })).rejects.toMatchObject({
      code: GrpcStatus.INVALID_ARGUMENT,
    })
  })

  it('requests a new exam and returns it already requested', async () => {
    // Um unico servidor sobe no beforeAll, entao todo o describe compartilha
    // o mesmo ExamRepository e este e o unico teste que escreve nele. O id
    // esperado e derivado do total corrente em vez de fixado em 'EXM-00201'
    // para que a assercao continue correta se outro teste de escrita entrar
    // antes dele — fixar o literal faria o teste depender da ordem de
    // declaracao dos vizinhos.
    const before = await client.listExams({})
    const exam = await client.requestExam({
      patientId: 'PAT-0001',
      requesterCrm: 'CRM-10000',
      type: 'EXAM_TYPE_GLUCOSE',
    })
    expect(exam.status).toBe('EXAM_STATUS_REQUESTED')
    expect(exam.id).toBe(`EXM-${String(before.total + 1).padStart(5, '0')}`)
    expect(exam.requestedAt).toBe('2026-01-01T00:00:00.000Z')
  })

  it('rejects an unspecified type instead of creating a malformed exam', async () => {
    await expect(
      client.requestExam({
        patientId: 'PAT-0001',
        requesterCrm: 'CRM-10000',
        type: 'EXAM_TYPE_UNSPECIFIED',
      }),
    ).rejects.toThrow()
  })

  it('reports INVALID_ARGUMENT as the gRPC status code for an unspecified type', async () => {
    await expect(
      client.requestExam({
        patientId: 'PAT-0001',
        requesterCrm: 'CRM-10000',
        type: 'EXAM_TYPE_UNSPECIFIED',
      }),
    ).rejects.toMatchObject({ code: GrpcStatus.INVALID_ARGUMENT })
  })
})
