import { Controller } from '@nestjs/common'
import { GrpcMethod, RpcException } from '@nestjs/microservices'
import { status as GrpcStatus } from '@grpc/grpc-js'
import { ExamRepository } from '@shared/repositories'
import { fromProtoStatus, fromProtoType, toProtoExam } from './mapper'
import type {
  ProtoExam,
  ProtoListExamsRequest,
  ProtoListExamsResponse,
  ProtoRequestExamRequest,
} from './proto-types'

@Controller()
export class ExamsController {
  constructor(private readonly repo: ExamRepository) {}

  @GrpcMethod('ExamsService', 'GetExam')
  getExam(request: { id: string }): ProtoExam {
    const exam = this.repo.get(request.id)
    if (exam === undefined) {
      throw new RpcException({
        code: GrpcStatus.NOT_FOUND,
        message: `Exam ${request.id} not found`,
      })
    }
    return toProtoExam(exam)
  }

  @GrpcMethod('ExamsService', 'ListExams')
  listExams(request: ProtoListExamsRequest): ProtoListExamsResponse {
    // fromProtoStatus ja lanca em UNSPECIFIED e em nome desconhecido; aqui so
    // traduzimos a excecao dele para o codigo gRPC correto. A validacao vive
    // num lugar so — o mapper — em vez de ser repetida no controller.
    let status
    if (request.status !== undefined && request.status !== 'EXAM_STATUS_UNSPECIFIED') {
      try {
        status = fromProtoStatus(request.status)
      } catch (error) {
        throw new RpcException({
          code: GrpcStatus.INVALID_ARGUMENT,
          message: (error as Error).message,
        })
      }
    }

    // `limit` e int32: o cliente PODE mandar negativo, e `slice(0, -5)`
    // descartaria silenciosamente os 5 ultimos em vez de falhar. Os niveis
    // REST ja respondem 400 nesse caso; a superficie de filtro precisa ser a
    // mesma nos dois transportes, senao o benchmark compara duas APIs
    // diferentes e credita a diferenca ao protocolo. Zero segue ate o
    // repositorio e devolve pagina vazia, exatamente como `?limit=0`.
    const limit = request.limit
    if (limit !== undefined && limit < 0) {
      throw new RpcException({
        code: GrpcStatus.INVALID_ARGUMENT,
        message: `invalid limit: ${limit}`,
      })
    }

    // `total` e a contagem SEM limite, igual ao nivel 3 do REST.
    const matching = this.repo.list({ patientId: request.patientId, status })
    const items = limit === undefined ? matching : matching.slice(0, limit)

    return { items: items.map(toProtoExam), total: matching.length }
  }

  @GrpcMethod('ExamsService', 'RequestExam')
  requestExam(request: ProtoRequestExamRequest): ProtoExam {
    let type
    try {
      type = fromProtoType(request.type)
    } catch (error) {
      throw new RpcException({
        code: GrpcStatus.INVALID_ARGUMENT,
        message: (error as Error).message,
      })
    }
    return toProtoExam(
      this.repo.create({
        patientId: request.patientId,
        requesterCrm: request.requesterCrm,
        type,
      }),
    )
  }
}
