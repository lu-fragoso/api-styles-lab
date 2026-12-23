/** A forma que o @grpc/proto-loader entrega em runtime, com
 *  `keepCase: false` (campos em camelCase) e `enums: String`
 *  (valores de enum como o nome declarado no .proto). */

export interface ProtoExamResult {
  values: Record<string, number>
  notes?: string
  reportedBy: string
}

/** Esta e a forma que ESTE servidor emite: `toProtoExam` e o unico produtor
 *  no repositorio, e ele sempre escreve o nome declarado do enum. Por isso
 *  `type` e `status` continuam `string` aqui, enquanto os tipos de REQUISICAO
 *  foram alargados para `string | number` — la a entrada vem de um cliente
 *  qualquer, aqui a saida vem de nos. A fronteira esta no consumidor:
 *  `fromProtoExam` chama `fromProtoStatus`/`fromProtoType`, que aceitam os
 *  dois casos, entao apontar `createExamsClient` para um servidor de outra
 *  implementacao continua seguro em runtime. */
export interface ProtoExam {
  id: string
  patientId: string
  requesterCrm: string
  type: string
  status: string
  requestedAt: string
  completedAt?: string
  result?: ProtoExamResult
}

/** `status` e tipado `string | number` de proposito. Com `enums: String` o
 *  proto-loader devolve o NOME declarado no .proto para todo valor conhecido
 *  — mas um cliente de outra linguagem pode mandar um numero fora da faixa do
 *  enum (`99`), e nesse caso o que chega aqui e o proprio `99`, nao uma
 *  string. Anotar so `string` seria mentir sobre a entrada; `fromProtoStatus`
 *  lida com os dois casos e o controller traduz para INVALID_ARGUMENT. E a
 *  mesma regra do nivel 2 do REST, que tipa a query string como `string`
 *  justamente por nada validar o que chega. */
export interface ProtoListExamsRequest {
  patientId?: string
  status?: string | number
  limit?: number
}

export interface ProtoListExamsResponse {
  items: ProtoExam[]
  total: number
}

export interface ProtoRequestExamRequest {
  patientId: string
  requesterCrm: string
  /** Mesmo motivo de `ProtoListExamsRequest.status`: um cliente conforme pode
   *  entregar um numero fora da faixa do enum. */
  type: string | number
}
