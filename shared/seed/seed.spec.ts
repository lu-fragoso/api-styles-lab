import { describe, expect, it } from 'vitest'
import {
  TOTAL_EXAMS,
  TOTAL_PATIENTS,
  TOTAL_PRACTITIONERS,
  generateExams,
  generatePatients,
  generatePractitioners,
} from '@shared/seed/seed'

describe('deterministic seed', () => {
  it('generates the declared amount of each entity', () => {
    expect(generatePractitioners()).toHaveLength(TOTAL_PRACTITIONERS)
    expect(generatePatients()).toHaveLength(TOTAL_PATIENTS)
    expect(generateExams()).toHaveLength(TOTAL_EXAMS)
  })

  it('produces identical output on successive calls', () => {
    expect(generateExams()).toEqual(generateExams())
  })

  // Comparar duas chamadas no mesmo processo passa mesmo se as datas viessem do
  // relógio: as duas leriam o mesmo instante. A asserção literal abaixo é a
  // única que quebra se alguém trocar a data fixa por `new Date()`.
  it('pins the first exam date to a literal, not to the clock', () => {
    expect(generateExams()[0].requestedAt).toBe('2026-01-01T00:00:00.000Z')
  })

  it('emits no floating-point artifacts in result values', () => {
    for (const exam of generateExams()) {
      for (const value of Object.values(exam.result?.values ?? {})) {
        expect(value).toBe(Number(value.toFixed(2)))
      }
    }
  })

  it('references only existing patients and practitioners', () => {
    const patients = new Set(generatePatients().map((p) => p.id))
    const crms = new Set(generatePractitioners().map((p) => p.crm))
    for (const exam of generateExams()) {
      expect(patients.has(exam.patientId)).toBe(true)
      expect(crms.has(exam.requesterCrm)).toBe(true)
    }
  })

  it('populates result only on completed exams', () => {
    for (const exam of generateExams()) {
      if (exam.status === 'completed') {
        expect(exam.result).not.toBeNull()
        expect(exam.completedAt).not.toBeNull()
      } else {
        expect(exam.result).toBeNull()
        expect(exam.completedAt).toBeNull()
      }
    }
  })

  it('generates at least 50 completed exams, enough for benchmark scenario B', () => {
    const completed = generateExams().filter((e) => e.status === 'completed')
    expect(completed.length).toBeGreaterThanOrEqual(50)
  })
})
