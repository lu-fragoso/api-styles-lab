import type { Exam, NewExam, ExamStatus } from '@shared/domain'
import { generateExams } from '@shared/seed/seed'

export interface ExamFilter {
  patientId?: string
  status?: ExamStatus
  limit?: number
}

const clone = (exam: Exam): Exam => structuredClone(exam)

/** Fixa por determinismo: um exame criado durante o benchmark não pode
 *  alterar os bytes medidos entre uma rodada e outra. */
const CREATION_DATE = '2026-01-01T00:00:00.000Z'

export class ExamRepository {
  private exams: Exam[] = generateExams()
  private sequence = this.exams.length

  list(filter: ExamFilter = {}): Exam[] {
    let result = this.exams

    if (filter.patientId !== undefined) {
      result = result.filter((e) => e.patientId === filter.patientId)
    }
    if (filter.status !== undefined) {
      result = result.filter((e) => e.status === filter.status)
    }
    if (filter.limit !== undefined) {
      result = result.slice(0, filter.limit)
    }

    return result.map(clone)
  }

  get(id: string): Exam | undefined {
    const found = this.exams.find((e) => e.id === id)
    return found === undefined ? undefined : clone(found)
  }

  create(data: NewExam): Exam {
    this.sequence += 1
    const exam: Exam = {
      id: `EXM-${String(this.sequence).padStart(5, '0')}`,
      patientId: data.patientId,
      requesterCrm: data.requesterCrm,
      type: data.type,
      status: 'requested',
      requestedAt: CREATION_DATE,
      completedAt: null,
      result: null,
    }
    this.exams.push(exam)
    return clone(exam)
  }

  replace(id: string, data: Omit<Exam, 'id'>): Exam | undefined {
    const index = this.exams.findIndex((e) => e.id === id)
    if (index === -1) return undefined
    this.exams[index] = { ...structuredClone(data), id }
    return clone(this.exams[index])
  }

  patch(id: string, data: Partial<Omit<Exam, 'id'>>): Exam | undefined {
    const index = this.exams.findIndex((e) => e.id === id)
    if (index === -1) return undefined
    this.exams[index] = { ...this.exams[index], ...structuredClone(data), id }
    return clone(this.exams[index])
  }

  remove(id: string): boolean {
    const index = this.exams.findIndex((e) => e.id === id)
    if (index === -1) return false
    this.exams.splice(index, 1)
    return true
  }

  reset(): void {
    this.exams = generateExams()
    this.sequence = this.exams.length
  }
}
