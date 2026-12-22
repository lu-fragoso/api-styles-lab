import { status as GrpcStatus } from '@grpc/grpc-js'
import { INestMicroservice } from '@nestjs/common'
import { MicroserviceOptions, Transport } from '@nestjs/microservices'
import { Test } from '@nestjs/testing'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { AppModule } from './app.module'
import { createExamsClient, LOADER_OPTIONS, type ExamsClient } from './grpc-client'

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
  // erro: proto3 nao distingue um enum ausente de um enum no valor zero, e
  // listar e um caso onde "nenhum filtro" e a leitura mais util dessa
  // ambiguidade. Este teste registra a decisao para que ninguem a troque por
  // engano achando que e um bug (RequestExam, ao contrario, rejeita o mesmo
  // valor porque ali ele significaria "tipo de exame nao informado").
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
    expect(response.items).toHaveLength(10)
  })

  it('requests a new exam and returns it already requested', async () => {
    const exam = await client.requestExam({
      patientId: 'PAT-0001',
      requesterCrm: 'CRM-10000',
      type: 'EXAM_TYPE_GLUCOSE',
    })
    expect(exam.status).toBe('EXAM_STATUS_REQUESTED')
    expect(exam.id).toBe('EXM-00201')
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
