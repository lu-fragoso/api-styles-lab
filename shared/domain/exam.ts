export const EXAM_TYPES = ['blood_count', 'glucose', 'cholesterol', 'tsh', 'creatinine'] as const
export const EXAM_STATUSES = ['requested', 'collected', 'in_analysis', 'completed'] as const

export type ExamType = (typeof EXAM_TYPES)[number]
export type ExamStatus = (typeof EXAM_STATUSES)[number]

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
