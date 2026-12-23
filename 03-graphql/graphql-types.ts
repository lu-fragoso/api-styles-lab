/** Os tipos que os resolvers recebem e devolvem, escritos à mão para espelhar
 *  `03-graphql/schema.graphql`. É o mesmo arranjo de `02-grpc/proto-types.ts`:
 *  o contrato é um artefato legível (SDL ali, `.proto` lá) e os tipos TS são
 *  escritos ao lado dele, não gerados a partir dele.
 *
 *  O custo desse arranjo é divergência silenciosa, e ele é pago em dois
 *  lugares: os valores de enum ficam derivados do domínio por `Uppercase<>`
 *  (abaixo) em vez de redigitados, e `mapper.spec.ts` carrega o SDL de verdade
 *  com `buildSchema` para comparar os conjuntos nos dois sentidos. */

import type { ExamStatus, ExamType } from '@shared/domain'

/** `Uppercase<'in_analysis'>` é `'IN_ANALYSIS'`: os nomes do schema saem do
 *  domínio por construção, então um status novo em EXAM_STATUSES não precisa
 *  ser redigitado aqui — e um nome errado no SDL não compila junto, ele falha
 *  no teste de drift, que é onde o erro é legível. */
export type ExamStatusGraphql = Uppercase<ExamStatus>
export type ExamTypeGraphql = Uppercase<ExamType>

export interface PatientGraphql {
  id: string
  name: string
  birthDate: string
  /** `String!` no SDL, não um enum — ver o comentário em `schema.graphql`. */
  sex: string
  insurance: string
}

export interface PractitionerGraphql {
  crm: string
  name: string
  specialty: string
}

/** O par que substitui o `map<string, double>` do Protobuf. */
export interface ResultValue {
  key: string
  value: number
}

/** A forma que `ExamResult.reportedBy` tem ENTRE resolvers: o CRM cru, como
 *  está no domínio. O resolver de campo troca a string por `Practitioner`. */
export interface ExamResultSource {
  values: ResultValue[]
  notes: string | null
  reportedBy: string
}

/** A forma que o cliente vê: `reportedBy` já é a entidade, não a chave. */
export interface ExamResultGraphql {
  values: ResultValue[]
  notes: string | null
  reportedBy: PractitionerGraphql
}

/** O objeto que trafega entre resolvers. Ele carrega `patientId` e
 *  `requesterCrm`, que NÃO existem no schema (decisão 1 do SDL): os resolvers
 *  de campo `Exam.patient` e `Exam.requester` precisam das chaves para fazer a
 *  travessia, e o cliente nunca as vê.
 *
 *  São dois tipos distintos, e não um só com `patientId?` opcional, porque um
 *  tipo com campos opcionais mentiria para os dois lados: para o resolver, que
 *  precisa da chave sempre presente, e para o cliente, que não recebe nenhuma. */
export interface ExamSource {
  id: string
  patientId: string
  requesterCrm: string
  type: ExamTypeGraphql
  status: ExamStatusGraphql
  requestedAt: string
  completedAt: string | null
  result: ExamResultSource | null
}

/** O tipo `Exam` do schema, do ponto de vista de quem consulta. As três
 *  arestas (`patient`, `requester`, `previousExams`) são resolvidas por
 *  `exam-fields.resolver.ts`, não por `toGraphqlExam`. */
export interface ExamGraphql {
  id: string
  type: ExamTypeGraphql
  status: ExamStatusGraphql
  requestedAt: string
  completedAt: string | null
  result: ExamResultGraphql | null
  patient: PatientGraphql
  requester: PractitionerGraphql
  previousExams: ExamGraphql[]
}

/** Argumentos de `Query.exam`. */
export interface ExamArgs {
  id: string
}

/** Argumentos de `Query.exams`. Os três são opcionais no SDL, então chegam
 *  `undefined` quando o cliente não os escreve — ausência de verdade, sem o
 *  sentinela que o Protobuf obriga a interpretar. */
export interface ExamsArgs {
  patientId?: string
  status?: ExamStatusGraphql
  limit?: number
}

/** Argumentos de `Exam.previousExams`. `limit` tem default `3` no SDL, e o
 *  default é aplicado pelo servidor GraphQL antes do resolver: aqui ele chega
 *  sempre preenchido, por isso não é opcional. */
export interface PreviousExamsArgs {
  limit: number
}

export interface RequestExamInput {
  patientId: string
  requesterCrm: string
  type: ExamTypeGraphql
}

export interface RequestExamArgs {
  input: RequestExamInput
}
