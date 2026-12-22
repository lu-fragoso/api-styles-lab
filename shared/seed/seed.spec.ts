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
