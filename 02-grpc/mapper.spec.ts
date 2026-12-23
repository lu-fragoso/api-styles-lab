import { loadSync } from '@grpc/proto-loader'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Exam } from '@shared/domain'
import { EXAM_STATUSES, EXAM_TYPES } from '@shared/domain'
import { generateExams } from '@shared/seed/seed'
import { LOADER_OPTIONS } from './loader-options'
import { fromProtoExam, toProtoExam, toProtoStatus, toProtoType } from './mapper'

// A forma que o @grpc/proto-loader devolve para um enum não é tipada em
// detalhe pelo pacote (o .d.ts declara `type: object`); na prática é um
// EnumDescriptorProto com um array `value` de { name, number }.
interface ProtoEnumDefinition {
  type: { value: Array<{ name: string }> }
}

describe('protobuf mapper', () => {
  const exams = generateExams()

  it('round-trips every seeded exam without loss', () => {
    for (const exam of exams) {
      expect(fromProtoExam(toProtoExam(exam))).toEqual(exam)
    }
  })

  it('maps domain status to the protobuf enum name', () => {
    const requested = exams.find((e) => e.status === 'requested')!
    expect(toProtoExam(requested).status).toBe('EXAM_STATUS_REQUESTED')
  })

  it('maps domain type to the protobuf enum name', () => {
    const bloodCount = exams.find((e) => e.type === 'blood_count')!
    expect(toProtoExam(bloodCount).type).toBe('EXAM_TYPE_BLOOD_COUNT')
  })

  it('preserves a completed exam result through the round trip', () => {
    const completed = exams.find((e) => e.status === 'completed')!
    const back = fromProtoExam(toProtoExam(completed))
    expect(back.result).toEqual(completed.result)
    expect(back.completedAt).toBe(completed.completedAt)
  })

  it('keeps null result and completedAt null, not undefined', () => {
    const pending = exams.find((e) => e.status === 'requested')!
    const back = fromProtoExam(toProtoExam(pending))
    expect(back.result).toBeNull()
    expect(back.completedAt).toBeNull()
  })

  it('rejects the UNSPECIFIED sentinel instead of guessing', () => {
    const proto = toProtoExam(exams[0])
    expect(() => fromProtoExam({ ...proto, status: 'EXAM_STATUS_UNSPECIFIED' })).toThrow(
      /unspecified status/i,
    )
    expect(() => fromProtoExam({ ...proto, type: 'EXAM_TYPE_UNSPECIFIED' })).toThrow(
      /unspecified type/i,
    )
  })

  it('rejects an unknown enum name instead of returning undefined', () => {
    const proto = toProtoExam(exams[0])
    expect(() => fromProtoExam({ ...proto, status: 'EXAM_STATUS_BOGUS' })).toThrow()
  })
})

describe('protobuf contract synchronization', () => {
  // Carrega o .proto de verdade com o proto-loader (não uma string hardcoded):
  // isso também confirma que o arquivo analisa sem erro, o que nenhum outro
  // teste da suíte verifica.
  // LOADER_OPTIONS vem de loader-options.ts: a mesma fonte usada por cliente e
  // servidor. Uma copia local aqui ficaria cega a uma divergencia futura — se
  // alguem mudasse LOADER_OPTIONS, este teste de drift continuaria passando
  // com a copia antiga enquanto cliente e servidor interpretassem o .proto de
  // formas diferentes.
  const packageDefinition = loadSync(resolve(__dirname, 'exams.proto'), LOADER_OPTIONS)

  const protoEnumNames = (typeName: string): string[] =>
    (packageDefinition[typeName] as unknown as ProtoEnumDefinition).type.value.map(
      (v) => v.name,
    )

  // Comparar os dois conjuntos ordenados pega as duas direções de drift numa
  // única asserção: um valor novo em EXAM_STATUSES sem entrada no .proto
  // aparece só do lado do domínio; um valor órfão no .proto sem contraparte
  // no domínio aparece só do lado do contrato. Qualquer um dos dois quebra
  // o toEqual.
  it('has exactly the protobuf status enum values the domain declares, and no orphans', () => {
    const fromDomain = EXAM_STATUSES.map((s) => toProtoStatus(s)).sort()
    const fromProto = protoEnumNames('exams.ExamStatus')
      .filter((name) => name !== 'EXAM_STATUS_UNSPECIFIED')
      .sort()
    expect(fromProto).toEqual(fromDomain)
  })

  it('has exactly the protobuf type enum values the domain declares, and no orphans', () => {
    const fromDomain = EXAM_TYPES.map((t) => toProtoType(t)).sort()
    const fromProto = protoEnumNames('exams.ExamType')
      .filter((name) => name !== 'EXAM_TYPE_UNSPECIFIED')
      .sort()
    expect(fromProto).toEqual(fromDomain)
  })
})
