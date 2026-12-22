export type StatusExame = 'solicitado' | 'coletado' | 'em_analise' | 'concluido'

export type TipoExame =
  | 'hemograma'
  | 'glicemia'
  | 'colesterol'
  | 'tsh'
  | 'creatinina'

export interface ResultadoExame {
  valores: Record<string, number>
  observacoes: string | null
  laudadoPor: string
}

export interface Exame {
  id: string
  pacienteId: string
  solicitanteCrm: string
  tipo: TipoExame
  status: StatusExame
  solicitadoEm: string
  concluidoEm: string | null
  resultado: ResultadoExame | null
}

export interface NovoExame {
  pacienteId: string
  solicitanteCrm: string
  tipo: TipoExame
}
