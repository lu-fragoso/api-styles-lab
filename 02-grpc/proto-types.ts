/** A forma que o @grpc/proto-loader entrega em runtime, com
 *  `keepCase: false` (campos em camelCase) e `enums: String`
 *  (valores de enum como o nome declarado no .proto). */

export interface ProtoExamResult {
  values: Record<string, number>
  notes?: string
  reportedBy: string
}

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

export interface ProtoListExamsRequest {
  patientId?: string
  status?: string
  limit?: number
}

export interface ProtoListExamsResponse {
  items: ProtoExam[]
  total: number
}

export interface ProtoRequestExamRequest {
  patientId: string
  requesterCrm: string
  type: string
}
