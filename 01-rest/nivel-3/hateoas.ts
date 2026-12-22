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

/** As transições disponíveis dependem do estado atual do exame.
 *
 *  Exportada porque é também a regra que `PATCH /exams/:id/status` aplica: o
 *  link que a coleção anuncia e a transição que o endpoint aceita saem da
 *  mesma tabela. Com duas listas, o nível 3 voltaria a anunciar uma affordance
 *  que o servidor recusa.
 *
 *  Chaveada por `Exam['status']` (e não por uma lista própria de strings): o
 *  compilador exige um ramo para cada status novo que entrar no domínio. */
export const TRANSITIONS: Record<Exam['status'], readonly { rel: string; next: ExamStatus }[]> = {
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
