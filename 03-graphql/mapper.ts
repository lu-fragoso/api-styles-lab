import type { Exam, ExamStatus, ExamType } from '@shared/domain'
import { EXAM_STATUSES, EXAM_TYPES } from '@shared/domain'
import type {
  ExamSource,
  ExamStatusGraphql,
  ExamTypeGraphql,
  ResultValue,
} from './graphql-types'

// Tabelas derivadas das constantes do domínio: um status novo em
// EXAM_STATUSES aparece aqui automaticamente, e `schema.graphql` passa a ser
// o único lugar que precisa ser atualizado à mão — com o teste de drift de
// mapper.spec.ts cobrando isso.
//
// Os nomes não levam prefixo (`COMPLETED`, não `EXAM_STATUS_COMPLETED`):
// enums do GraphQL vivem num namespace por tipo, enquanto os do Protobuf
// compartilham o escopo do pacote e precisam do prefixo para não colidir.
const toGraphqlEnum = (value: string): string => value.toUpperCase()

const STATUS_TO_GRAPHQL = Object.fromEntries(
  EXAM_STATUSES.map((s) => [s, toGraphqlEnum(s)]),
) as Record<ExamStatus, ExamStatusGraphql>

const GRAPHQL_TO_STATUS = Object.fromEntries(
  EXAM_STATUSES.map((s) => [toGraphqlEnum(s), s]),
) as Record<string, ExamStatus>

const TYPE_TO_GRAPHQL = Object.fromEntries(
  EXAM_TYPES.map((t) => [t, toGraphqlEnum(t)]),
) as Record<ExamType, ExamTypeGraphql>

const GRAPHQL_TO_TYPE = Object.fromEntries(
  EXAM_TYPES.map((t) => [toGraphqlEnum(t), t]),
) as Record<string, ExamType>

export function toGraphqlStatus(s: ExamStatus): ExamStatusGraphql {
  return STATUS_TO_GRAPHQL[s]
}

// Recebe `string`, e não `string | number` como o par do Protobuf: no fio do
// GraphQL um enum é sempre o nome declarado, nunca um número, e um nome que o
// schema não declara é recusado pela validação antes de chegar ao resolver.
// Mesmo assim a função lança em vez de devolver `undefined` — a validação do
// servidor cobre a borda HTTP, não uma chamada interna com um valor
// construído em código.
//
// E não há caso especial de sentinela. `fromProtoStatus` precisa de um, porque
// proto3 obriga todo enum a ter um valor zero e esse valor chega em toda
// mensagem que omite o campo. GraphQL tem ausência de verdade: o campo
// nullable ausente é ausente, e nenhum valor do enum existe para representar
// "não preenchido". É uma vantagem concreta deste estilo sobre o Protobuf.
export function fromGraphqlStatus(s: string): ExamStatus {
  const status = GRAPHQL_TO_STATUS[s]
  if (status === undefined) {
    throw new Error(`unknown graphql status: ${s}`)
  }
  return status
}

export function toGraphqlType(t: ExamType): ExamTypeGraphql {
  return TYPE_TO_GRAPHQL[t]
}

// Ver o comentário de fromGraphqlStatus sobre `string` e sobre a ausência de
// valor sentinela.
export function fromGraphqlType(t: string): ExamType {
  const type = GRAPHQL_TO_TYPE[t]
  if (type === undefined) {
    throw new Error(`unknown graphql type: ${t}`)
  }
  return type
}

// O `map<string, double>` do Protobuf não tem equivalente em GraphQL, então
// `values` vira uma lista de pares (decisão 2 do SDL).
//
// A ordenação por chave é o que torna a saída determinística. A ordem de
// inserção de um objeto JS é estável para chaves string, mas ela é a ordem em
// que o seed (ou, amanhã, o banco) por acaso escreveu as chaves — depender
// disso faria o payload versionado do benchmark mudar por um motivo que não
// é uma mudança de contrato.
//
// A comparação é por code unit (`<` e `>`), não `localeCompare`: ordenação
// por locale depende da versão do ICU embutida no Node e deixaria de ser
// reproduzível entre máquinas.
function toResultValues(values: Record<string, number>): ResultValue[] {
  return Object.entries(values)
    .map(([key, value]) => ({ key, value }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
}

function fromResultValues(values: ResultValue[]): Record<string, number> {
  return Object.fromEntries(values.map((v) => [v.key, v.value]))
}

// Devolve `ExamSource`, não `ExamGraphql`: `patientId` e `requesterCrm` não
// são campos do schema, mas os resolvers de campo precisam deles para fazer a
// travessia até `patient` e `requester`. O cliente nunca os vê.
//
// `completedAt` e `result` ausentes saem como `null` explícito. `toProtoExam`
// faz o contrário (omite o campo), e os dois estão certos para o seu
// transporte: no Protobuf a omissão é a codificação da ausência; aqui o
// `null` é o valor que o schema promete em `completedAt: String`.
export function toGraphqlExam(exam: Exam): ExamSource {
  return {
    id: exam.id,
    patientId: exam.patientId,
    requesterCrm: exam.requesterCrm,
    type: toGraphqlType(exam.type),
    status: toGraphqlStatus(exam.status),
    requestedAt: exam.requestedAt,
    completedAt: exam.completedAt,
    result:
      exam.result === null
        ? null
        : {
            values: toResultValues(exam.result.values),
            notes: exam.result.notes,
            reportedBy: exam.result.reportedBy,
          },
  }
}

export function fromGraphqlExam(source: ExamSource): Exam {
  const status = fromGraphqlStatus(source.status)
  const type = fromGraphqlType(source.type)

  return {
    id: source.id,
    patientId: source.patientId,
    requesterCrm: source.requesterCrm,
    type,
    status,
    requestedAt: source.requestedAt,
    completedAt: source.completedAt,
    result:
      source.result === null
        ? null
        : {
            values: fromResultValues(source.result.values),
            notes: source.result.notes,
            reportedBy: source.result.reportedBy,
          },
  }
}

// As quatro tabelas acima não são exportadas, e nem `toResultValues` /
// `fromResultValues`. O motivo é o mesmo do mapeamento do gRPC: uma tabela
// exportada convida a ser indexada direto, e indexar direto devolve
// `undefined` para uma chave ausente sem avisar ninguém — o valor some no
// meio de um objeto montado e reaparece como `null` na resposta, longe de
// onde o erro foi cometido. As funções que lançam só protegem quem passa por
// elas, então a superfície pública termina nelas.
