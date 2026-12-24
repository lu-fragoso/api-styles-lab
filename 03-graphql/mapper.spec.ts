import { buildSchema, isEnumType, isNonNullType, isObjectType } from 'graphql'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { EXAM_STATUSES, EXAM_TYPES } from '@shared/domain'
import { generateExams } from '@shared/seed/seed'
import type { ExamSource, ExamStatusGraphql, ExamTypeGraphql } from './graphql-types'
import {
  fromGraphqlExam,
  fromGraphqlStatus,
  fromGraphqlType,
  toGraphqlExam,
  toGraphqlStatus,
  toGraphqlType,
} from './mapper'

// Os enums do schema são tipados; forçar um valor inválido exige sair do tipo
// — e sair do tipo é exatamente o que um cliente de outra implementação faz.
const withStatus = (source: ExamSource, status: string): ExamSource => ({
  ...source,
  status: status as ExamStatusGraphql,
})

const withType = (source: ExamSource, type: string): ExamSource => ({
  ...source,
  type: type as ExamTypeGraphql,
})

describe('graphql mapper', () => {
  // O seed inteiro, não objetos inventados: um objeto escrito à mão no teste
  // concorda com o mapeamento por construção e não pega divergência de
  // contrato nenhuma.
  const exams = generateExams()

  it('round-trips every seeded exam without loss', () => {
    expect(exams).toHaveLength(200)
    for (const exam of exams) {
      expect(fromGraphqlExam(toGraphqlExam(exam))).toEqual(exam)
    }
  })

  it('maps domain status to the schema enum name', () => {
    const inAnalysis = exams.find((e) => e.status === 'in_analysis')!
    expect(toGraphqlExam(inAnalysis).status).toBe('IN_ANALYSIS')
  })

  it('maps domain type to the schema enum name', () => {
    const bloodCount = exams.find((e) => e.type === 'blood_count')!
    expect(toGraphqlExam(bloodCount).type).toBe('BLOOD_COUNT')
  })

  it('carries the foreign keys the schema does not expose', () => {
    const exam = exams[0]
    const source = toGraphqlExam(exam)
    expect(source.patientId).toBe(exam.patientId)
    expect(source.requesterCrm).toBe(exam.requesterCrm)
  })

  it('preserves a completed exam result through the round trip', () => {
    const completed = exams.find((e) => e.status === 'completed' && e.result?.notes !== null)!
    const back = fromGraphqlExam(toGraphqlExam(completed))
    expect(back.result).toEqual(completed.result)
    expect(back.completedAt).toBe(completed.completedAt)
  })

  // Contraste direto com o Protobuf: lá `toProtoExam` OMITE os campos
  // ausentes, porque proto3 não distingue ausência de zero e o `optional` é o
  // que devolve a distinção. Aqui o null é o valor, e emiti-lo é o contrato —
  // um campo sumido viraria `undefined` na resposta e o cliente não saberia
  // dizer se o servidor não tem o dado ou se esqueceu de mandá-lo.
  it('emits an explicit null for an absent completedAt and result, instead of dropping the fields', () => {
    const pending = exams.find((e) => e.status === 'requested')!
    const source = toGraphqlExam(pending)
    expect(source.completedAt).toBeNull()
    expect(source.result).toBeNull()
    expect(Object.hasOwn(source, 'completedAt')).toBe(true)
    expect(Object.hasOwn(source, 'result')).toBe(true)
  })

  it('emits an explicit null for a result without notes', () => {
    const withoutNotes = exams.find((e) => e.result !== null && e.result.notes === null)!
    const result = toGraphqlExam(withoutNotes).result!
    expect(result.notes).toBeNull()
    expect(Object.hasOwn(result, 'notes')).toBe(true)
  })

  it('orders result values by key for every seeded exam', () => {
    const completed = exams.filter((e) => e.result !== null)
    expect(completed.length).toBeGreaterThan(0)
    for (const exam of completed) {
      const result = toGraphqlExam(exam).result
      expect(result).not.toBeNull()
      // Compara com as chaves do domínio ordenadas: pega tanto uma ordem
      // errada quanto uma chave perdida no caminho.
      expect(result!.values.map((v) => v.key)).toEqual(Object.keys(exam.result!.values).sort())
    }
  })

  it('orders a three-key result by key, not by insertion order', () => {
    const cholesterol = exams.find((e) => e.type === 'cholesterol' && e.result !== null)!
    const values = toGraphqlExam(cholesterol).result!.values

    expect(values.map((v) => v.key)).toEqual(['hdl', 'ldl', 'total'])
    // A ordem de inserção do seed é outra. Sem esta asserção o expect acima
    // poderia estar passando por coincidência, e o teste não guardaria nada.
    expect(Object.keys(cholesterol.result!.values)).toEqual(['total', 'hdl', 'ldl'])
    expect(values.map((v) => v.value)).toEqual([
      cholesterol.result!.values['hdl'],
      cholesterol.result!.values['ldl'],
      cholesterol.result!.values['total'],
    ])
  })

  it('rebuilds the result values record from the pair list', () => {
    const cholesterol = exams.find((e) => e.type === 'cholesterol' && e.result !== null)!
    const back = fromGraphqlExam(toGraphqlExam(cholesterol))
    expect(back.result!.values).toEqual(cholesterol.result!.values)
  })

  it('throws naming the value it received, for an unknown status', () => {
    expect(() => fromGraphqlStatus('ARCHIVED')).toThrow('unknown graphql status: ARCHIVED')
  })

  it('throws naming the value it received, for an unknown type', () => {
    expect(() => fromGraphqlType('MRI')).toThrow('unknown graphql type: MRI')
  })

  // O nome de domínio ('completed') não é o nome do fio ('COMPLETED'). Se o
  // mapeamento inverso fizesse um toLowerCase cego em vez de consultar a
  // tabela, este caso passaria em silêncio — e o domínio aceitaria como
  // válido um valor que o schema não declara.
  it('rejects the domain spelling of an enum value, which is not the wire name', () => {
    expect(() => fromGraphqlStatus('completed')).toThrow('unknown graphql status: completed')
    expect(() => fromGraphqlType('cholesterol')).toThrow('unknown graphql type: cholesterol')
  })

  it('rejects an unknown enum name on a whole exam instead of returning undefined', () => {
    const source = toGraphqlExam(exams[0])
    expect(() => fromGraphqlExam(withStatus(source, 'ARCHIVED'))).toThrow(/unknown graphql status/)
    expect(() => fromGraphqlExam(withType(source, 'MRI'))).toThrow(/unknown graphql type/)
  })
})

describe('graphql schema contract', () => {
  // Carrega o SDL de verdade do disco e o constrói com o pacote `graphql`.
  // Este é o único teste da suíte que prova que `schema.graphql` analisa: um
  // erro de sintaxe no contrato quebra aqui, não só quando o servidor sobe.
  const schema = buildSchema(readFileSync(resolve(__dirname, 'schema.graphql'), 'utf8'))

  const schemaEnumValues = (name: string): string[] => {
    const type = schema.getType(name)
    if (!isEnumType(type)) {
      throw new Error(`${name} is not an enum type in schema.graphql`)
    }
    return type.getValues().map((v) => v.name)
  }

  // Comparar os dois conjuntos ORDENADOS pega as duas direções de drift numa
  // asserção só: um valor novo no domínio sem entrada no SDL aparece só de um
  // lado; um valor órfão no SDL sem contraparte no domínio aparece só do
  // outro. Uma checagem de uma direção só ("todo valor do domínio está no
  // schema") passaria verde com um valor a mais no schema.
  it('has exactly the schema status enum values the domain declares, and no orphans', () => {
    const fromDomain = EXAM_STATUSES.map((s) => toGraphqlStatus(s)).sort()
    const fromSchema = schemaEnumValues('ExamStatus').sort()
    expect(fromSchema).toEqual(fromDomain)
  })

  it('has exactly the schema type enum values the domain declares, and no orphans', () => {
    const fromDomain = EXAM_TYPES.map((t) => toGraphqlType(t)).sort()
    const fromSchema = schemaEnumValues('ExamType').sort()
    expect(fromSchema).toEqual(fromDomain)
  })

  // Ver o comentário de `fromGraphqlStatus` em `mapper.ts` sobre por que não
  // há sentinela. Aqui o ponto é só travá-lo: um `UNSPECIFIED` que aparecesse
  // no SDL por hábito de Protobuf falha este teste.
  it('declares no sentinel value in either enum', () => {
    const allValues = [...schemaEnumValues('ExamStatus'), ...schemaEnumValues('ExamType')]
    expect(allValues.filter((v) => v.includes('UNSPECIFIED'))).toEqual([])
    expect(allValues).toHaveLength(EXAM_STATUSES.length + EXAM_TYPES.length)
  })

  const schemaFieldNames = (name: string): string[] => {
    const type = schema.getType(name)
    if (!isObjectType(type)) {
      throw new Error(`${name} is not an object type in schema.graphql`)
    }
    return Object.keys(type.getFields())
  }

  // Decisão 1 do SDL: a chave estrangeira não é um campo do grafo. Quem quer
  // o id do paciente pede `patient { id }`.
  //
  // O conjunto é fixado INTEIRO, não por `toContain` de alguns nomes. Checar
  // só a presença de cinco campos deixaria passar renomear `birthDate` em
  // `Patient` sem tocar em `graphql-types.ts` — o SDL e os tipos TS
  // divergiriam em silêncio, que é exatamente o custo que a decisão
  // schema-first assume e que estes testes existem para cobrir. O drift de
  // enum já é coberto acima; este cobre o drift de forma.
  it('exposes exactly the declared fields on every type, edges and not foreign keys', () => {
    expect(schemaFieldNames('Exam')).toEqual([
      'id',
      'type',
      'status',
      'requestedAt',
      'completedAt',
      'result',
      'patient',
      'requester',
      'previousExams',
    ])
    expect(schemaFieldNames('Patient')).toEqual([
      'id',
      'name',
      'birthDate',
      'sex',
      'insurance',
    ])
    expect(schemaFieldNames('Practitioner')).toEqual(['crm', 'name', 'specialty'])
    expect(schemaFieldNames('ExamResult')).toEqual(['values', 'notes', 'reportedBy'])
    expect(schemaFieldNames('ResultValue')).toEqual(['key', 'value'])
  })

  // Decisão 3 do SDL: ausência de recurso é `null`, não erro; comando que
  // falha é erro. A assimetria está no tipo de retorno, e é aqui que ela fica
  // fixada — trocar `Exam` por `Exam!` em `Query.exam` obrigaria o servidor a
  // responder com `errors` para um id que não existe.
  it('declares exam(id:) nullable and requestExam non-null', () => {
    const queryExam = schema.getQueryType()!.getFields()['exam']!
    const requestExam = schema.getMutationType()!.getFields()['requestExam']!

    expect(isNonNullType(queryExam.type)).toBe(false)
    expect(String(queryExam.type)).toBe('Exam')
    expect(isNonNullType(requestExam.type)).toBe(true)
    expect(String(requestExam.type)).toBe('Exam!')
  })
})
