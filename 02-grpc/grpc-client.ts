import { credentials, loadPackageDefinition, type Client } from '@grpc/grpc-js'
import { loadSync } from '@grpc/proto-loader'
import { join } from 'node:path'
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

/** As mesmas opcoes de carregamento usadas pelo servidor. Divergir aqui
 *  faria cliente e servidor interpretarem o mesmo .proto de formas
 *  diferentes — o tipo de defeito que so aparece sob carga. */
export const LOADER_OPTIONS = {
  keepCase: false,
  enums: String,
  defaults: true,
  oneofs: true,
} as const

export function createExamsClient(url: string): ExamsClient {
  const definition = loadSync(join(__dirname, 'exams.proto'), LOADER_OPTIONS)
  const proto = loadPackageDefinition(definition) as any
  const raw: Client = new proto.exams.ExamsService(url, credentials.createInsecure())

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
