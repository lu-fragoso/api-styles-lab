import type { Exam, ExamStatus } from '@shared/domain'

export interface Link {
  rel: string
  href: string
  method: string
  /** Estado alvo da transição. Presente só em links de fluxo, para que o
   *  cliente saiba o que enviar no PATCH sem consultar documentação. */
  targetStatus?: ExamStatus
}

export interface ExamWithLinks extends Exam {
  _links: Link[]
}

/** As transições disponíveis dependem do estado atual do exame. */
const TRANSITIONS: Record<Exam['status'], { rel: string; next: ExamStatus }[]> = {
  requested: [{ rel: 'collect', next: 'collected' }],
  collected: [{ rel: 'analyze', next: 'in_analysis' }],
  in_analysis: [{ rel: 'report', next: 'completed' }],
  completed: [],
}

export function withLinks(exam: Exam): ExamWithLinks {
  const links: Link[] = [
    { rel: 'self', href: `/exams/${exam.id}`, method: 'GET' },
    { rel: 'patient', href: `/patients/${exam.patientId}`, method: 'GET' },
  ]

  for (const transition of TRANSITIONS[exam.status]) {
    links.push({
      rel: transition.rel,
      href: `/exams/${exam.id}/status`,
      method: 'PATCH',
      targetStatus: transition.next,
    })
  }

  return { ...exam, _links: links }
}
