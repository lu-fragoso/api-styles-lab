import type { Exam, Patient, Practitioner, ExamResult, Sex, ExamType } from '@shared/domain'
import { EXAM_STATUSES, EXAM_TYPES } from '@shared/domain'

export const TOTAL_PRACTITIONERS = 5
export const TOTAL_PATIENTS = 20
export const TOTAL_EXAMS = 200

const SEXES: Sex[] = ['female', 'male', 'other']
const SPECIALTIES = [
  'General Practice',
  'Cardiology',
  'Endocrinology',
  'Nephrology',
  'Hematology',
]
const INSURANCES = ['Self-pay', 'Unimed', 'Bradesco Saude', 'SulAmerica']

const DAY_MS = 86_400_000
const START_MS = Date.parse('2026-01-01T00:00:00.000Z')

/** Todos os valores derivam do índice. Sem aleatoriedade, sem relógio. */
const iso = (days: number): string => new Date(START_MS + days * DAY_MS).toISOString()

const pad = (n: number, width: number): string => String(n).padStart(width, '0')

export function generatePractitioners(): Practitioner[] {
  return Array.from({ length: TOTAL_PRACTITIONERS }, (_, i) => ({
    crm: `CRM-${pad(10_000 + i, 5)}`,
    name: `Practitioner ${i + 1}`,
    specialty: SPECIALTIES[i % SPECIALTIES.length],
  }))
}

export function generatePatients(): Patient[] {
  return Array.from({ length: TOTAL_PATIENTS }, (_, i) => ({
    id: `PAT-${pad(i + 1, 4)}`,
    name: `Patient ${i + 1}`,
    birthDate: iso(-((20 + i) * 365)).slice(0, 10),
    sex: SEXES[i % SEXES.length],
    insurance: INSURANCES[i % INSURANCES.length],
  }))
}

function valuesFor(type: ExamType, i: number): Record<string, number> {
  switch (type) {
    case 'blood_count':
      return { hemoglobin: 12 + (i % 5), leukocytes: 5000 + (i % 10) * 250 }
    case 'glucose':
      return { fasting: 80 + (i % 40) }
    case 'cholesterol':
      return { total: 150 + (i % 60), hdl: 40 + (i % 20), ldl: 90 + (i % 50) }
    case 'tsh':
      return { tsh: 1 + (i % 4) }
    case 'creatinine':
      // a divisão fica por último de propósito: `0.7 + (i % 6) / 10` soma dois
      // floats e devolve 0.7999999999999999 quando i % 6 === 1 — sujeira de
      // ponto flutuante que vazaria direto para o payload do benchmark.
      return { creatinine: (7 + (i % 6)) / 10 }
  }
}

export function generateExams(): Exam[] {
  const practitioners = generatePractitioners()
  const patients = generatePatients()

  return Array.from({ length: TOTAL_EXAMS }, (_, i) => {
    // EXAM_TYPES e EXAM_STATUSES são a fonte única (shared/domain/exam.ts);
    // a ORDEM de EXAM_STATUSES é contrato — EXM-00001 precisa continuar
    // 'requested' e EXM-00004 'completed', testes de outras tasks dependem disso.
    const type = EXAM_TYPES[i % EXAM_TYPES.length]
    const status = EXAM_STATUSES[i % EXAM_STATUSES.length]
    const isCompleted = status === 'completed'
    const reportedBy = practitioners[(i + 2) % TOTAL_PRACTITIONERS].crm

    const result: ExamResult | null = isCompleted
      ? {
          values: valuesFor(type, i),
          notes: i % 7 === 0 ? 'Repeat in 30 days.' : null,
          reportedBy,
        }
      : null

    return {
      id: `EXM-${pad(i + 1, 5)}`,
      patientId: patients[i % TOTAL_PATIENTS].id,
      requesterCrm: practitioners[i % TOTAL_PRACTITIONERS].crm,
      type,
      status,
      requestedAt: iso(i),
      completedAt: isCompleted ? iso(i + 2) : null,
      result,
    }
  })
}
