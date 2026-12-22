export type Sexo = 'feminino' | 'masculino' | 'outro'

export interface Paciente {
  id: string
  nome: string
  nascimento: string
  sexo: Sexo
  convenio: string
}

export interface Profissional {
  crm: string
  nome: string
  especialidade: string
}
