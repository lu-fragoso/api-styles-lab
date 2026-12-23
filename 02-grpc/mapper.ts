import type { Exam, ExamStatus, ExamType } from '@shared/domain'
import { EXAM_STATUSES, EXAM_TYPES } from '@shared/domain'
import type { ProtoExam } from './proto-types'

// Tabelas derivadas das constantes do domínio: um status novo em
// EXAM_STATUSES aparece aqui automaticamente, e o .proto passa a ser o
// único lugar que precisa ser atualizado à mão.
const toProtoEnum = (prefix: string, value: string): string =>
  `${prefix}_${value.toUpperCase()}`

const STATUS_TO_PROTO = Object.fromEntries(
  EXAM_STATUSES.map((s) => [s, toProtoEnum('EXAM_STATUS', s)]),
) as Record<ExamStatus, string>

const PROTO_TO_STATUS = Object.fromEntries(
  EXAM_STATUSES.map((s) => [toProtoEnum('EXAM_STATUS', s), s]),
) as Record<string, ExamStatus>

const TYPE_TO_PROTO = Object.fromEntries(
  EXAM_TYPES.map((t) => [t, toProtoEnum('EXAM_TYPE', t)]),
) as Record<ExamType, string>

const PROTO_TO_TYPE = Object.fromEntries(
  EXAM_TYPES.map((t) => [toProtoEnum('EXAM_TYPE', t), t]),
) as Record<string, ExamType>

export function toProtoStatus(s: ExamStatus): string {
  return STATUS_TO_PROTO[s]
}

// Aceita `string | number` porque e isso que pode chegar na pratica: com
// `enums: String` o proto-loader devolve o nome declarado para todo valor
// conhecido, mas um numero fora da faixa do enum chega como numero. Os dois
// casos caem no mesmo caminho de erro.
export function fromProtoStatus(s: string | number): ExamStatus {
  const status = PROTO_TO_STATUS[s]
  if (status === undefined) {
    throw new Error(
      s === 'EXAM_STATUS_UNSPECIFIED'
        ? 'unspecified status is not a domain value'
        : `unknown protobuf status: ${s}`,
    )
  }
  return status
}

export function toProtoType(t: ExamType): string {
  return TYPE_TO_PROTO[t]
}

// Ver o comentario de fromProtoStatus sobre `string | number`.
export function fromProtoType(t: string | number): ExamType {
  const type = PROTO_TO_TYPE[t]
  if (type === undefined) {
    throw new Error(
      t === 'EXAM_TYPE_UNSPECIFIED'
        ? 'unspecified type is not a domain value'
        : `unknown protobuf type: ${t}`,
    )
  }
  return type
}

export function toProtoExam(exam: Exam): ProtoExam {
  return {
    id: exam.id,
    patientId: exam.patientId,
    requesterCrm: exam.requesterCrm,
    type: toProtoType(exam.type),
    status: toProtoStatus(exam.status),
    requestedAt: exam.requestedAt,
    ...(exam.completedAt === null ? {} : { completedAt: exam.completedAt }),
    ...(exam.result === null
      ? {}
      : {
          result: {
            values: exam.result.values,
            ...(exam.result.notes === null ? {} : { notes: exam.result.notes }),
            reportedBy: exam.result.reportedBy,
          },
        }),
  }
}

export function fromProtoExam(proto: ProtoExam): Exam {
  const status = fromProtoStatus(proto.status)
  const type = fromProtoType(proto.type)

  return {
    id: proto.id,
    patientId: proto.patientId,
    requesterCrm: proto.requesterCrm,
    type,
    status,
    requestedAt: proto.requestedAt,
    completedAt: proto.completedAt ?? null,
    result:
      proto.result === undefined
        ? null
        : {
            values: proto.result.values,
            notes: proto.result.notes ?? null,
            reportedBy: proto.result.reportedBy,
          },
  }
}

// As tabelas (STATUS_TO_PROTO, PROTO_TO_STATUS, TYPE_TO_PROTO, PROTO_TO_TYPE)
// ficam privadas ao módulo de propósito: indexá-las direto devolve
// `undefined` em silêncio para uma chave ausente, que é exatamente o que
// toProtoStatus/fromProtoStatus/toProtoType/fromProtoType existem para
// impedir. A interface pública do mapeamento termina nessas quatro funções.
