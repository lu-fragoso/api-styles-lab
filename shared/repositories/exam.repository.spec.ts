import { beforeEach, describe, expect, it } from 'vitest'
import { TOTAL_EXAMS } from '@shared/seed/seed'
import { ExamRepository } from '@shared/repositories/exam.repository'

describe('ExamRepository', () => {
  let repo: ExamRepository

  beforeEach(() => {
    repo = new ExamRepository()
  })

  it('lists every seeded exam', () => {
    expect(repo.list()).toHaveLength(TOTAL_EXAMS)
  })

  it('filters by patient', () => {
    const exams = repo.list({ patientId: 'PAT-0001' })
    expect(exams.length).toBeGreaterThan(0)
    expect(exams.every((e) => e.patientId === 'PAT-0001')).toBe(true)
  })

  it('filters by status', () => {
    const exams = repo.list({ status: 'completed' })
    expect(exams).toHaveLength(50)
  })

  it('respects the limit', () => {
    expect(repo.list({ limit: 50 })).toHaveLength(50)
  })

  it('gets an exam by id', () => {
    expect(repo.get('EXM-00001')?.id).toBe('EXM-00001')
  })

  it('returns undefined for a missing id', () => {
    expect(repo.get('EXM-99999')).toBeUndefined()
  })

  it('creates an exam with initial status requested', () => {
    const created = repo.create({
      patientId: 'PAT-0001',
      requesterCrm: 'CRM-10000',
      type: 'glucose',
    })
    expect(created.status).toBe('requested')
    expect(created.result).toBeNull()
    // literais, e não `expect.any(String)`: o id e a data de criação são o
    // contrato de determinismo do repositório — trocar CREATION_DATE por
    // `Date.now()`, ou o contador por um uuid, precisa quebrar aqui.
    expect(created.id).toBe('EXM-00201')
    expect(created.requestedAt).toBe('2026-01-01T00:00:00.000Z')
    expect(repo.list()).toHaveLength(TOTAL_EXAMS + 1)
  })

  it('patches without wiping the remaining fields', () => {
    const before = repo.get('EXM-00001')!
    const after = repo.patch('EXM-00001', { status: 'collected' })!
    expect(after.status).toBe('collected')
    expect(after.patientId).toBe(before.patientId)
    expect(after.type).toBe(before.type)
  })

  it('removes an existing exam and refuses a missing one', () => {
    expect(repo.remove('EXM-00001')).toBe(true)
    expect(repo.get('EXM-00001')).toBeUndefined()
    expect(repo.remove('EXM-99999')).toBe(false)
  })

  it('does not leak the internal reference when listing', () => {
    const items = repo.list({ status: 'completed' })
    const target = items[0]
    target.status = 'requested'
    target.result!.notes = 'mutated from outside'

    const stored = repo.get(target.id)!
    expect(stored.status).toBe('completed')
    expect(stored.result!.notes).not.toBe('mutated from outside')
  })

  it('does not adopt the caller object on patch', () => {
    const payload = {
      result: { values: { glucose: 1 }, notes: 'original', reportedBy: 'CRM-10000' },
    }
    repo.patch('EXM-00004', payload)
    payload.result.notes = 'mutated afterwards'

    expect(repo.get('EXM-00004')!.result!.notes).toBe('original')
  })

  it('resets to the seeded state', () => {
    repo.remove('EXM-00001')
    repo.reset()
    expect(repo.list()).toHaveLength(TOTAL_EXAMS)
  })
})
