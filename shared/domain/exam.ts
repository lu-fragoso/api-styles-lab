export type ExamStatus = 'requested' | 'collected' | 'in_analysis' | 'completed'

export type ExamType =
  | 'blood_count'
  | 'glucose'
  | 'cholesterol'
  | 'tsh'
  | 'creatinine'

export interface ExamResult {
  values: Record<string, number>
  notes: string | null
  reportedBy: string
}

export interface Exam {
  id: string
  patientId: string
  requesterCrm: string
  type: ExamType
  status: ExamStatus
  requestedAt: string
  completedAt: string | null
  result: ExamResult | null
}

export interface NewExam {
  patientId: string
  requesterCrm: string
  type: ExamType
}
