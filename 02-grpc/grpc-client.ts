import {
  credentials,
  loadPackageDefinition,
  type Client,
  type ServiceClientConstructor,
} from '@grpc/grpc-js'
import { loadSync } from '@grpc/proto-loader'
import { join } from 'node:path'
import { LOADER_OPTIONS } from './loader-options'
import type {
  ProtoExam,
  ProtoListExamsRequest,
  ProtoListExamsResponse,
  ProtoRequestExamRequest,
} from './proto-types'

export interface ExamsClient {
  getExam(request: { id: string }): Promise<ProtoExam>
  listExams(request: ProtoListExamsRequest): Promise<ProtoListExamsResponse>
  requestExam(request: ProtoRequestExamRequest): Promise<ProtoExam>
  close(): void
}

export function createExamsClient(url: string): ExamsClient {
  const definition = loadSync(join(__dirname, 'exams.proto'), LOADER_OPTIONS)
  const proto = loadPackageDefinition(definition)
  const ExamsService = proto.exams as unknown as {
    ExamsService: ServiceClientConstructor
  }
  const raw: Client = new ExamsService.ExamsService(url, credentials.createInsecure())

  const call = <Req, Res>(method: string) => (request: Req): Promise<Res> =>
    new Promise((resolve, reject) => {
      ;(raw as any)[method](request, (error: Error | null, response: Res) =>
        error ? reject(error) : resolve(response),
      )
    })

  return {
    getExam: call('GetExam'),
    listExams: call('ListExams'),
    requestExam: call('RequestExam'),
    close: () => raw.close(),
  }
}
