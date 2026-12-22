import type {
  Exame,
  Paciente,
  Profissional,
  ResultadoExame,
  Sexo,
  StatusExame,
  TipoExame,
} from '@shared/domain'

export const TOTAL_PROFISSIONAIS = 5
export const TOTAL_PACIENTES = 20
export const TOTAL_EXAMES = 200

const TIPOS: TipoExame[] = ['hemograma', 'glicemia', 'colesterol', 'tsh', 'creatinina']
const STATUS: StatusExame[] = ['solicitado', 'coletado', 'em_analise', 'concluido']
const SEXOS: Sexo[] = ['feminino', 'masculino', 'outro']
const ESPECIALIDADES = [
  'Clinica Geral',
  'Cardiologia',
  'Endocrinologia',
  'Nefrologia',
  'Hematologia',
]
const CONVENIOS = ['Particular', 'Unimed', 'Bradesco Saude', 'SulAmerica']

const DIA_MS = 86_400_000
const INICIO_MS = Date.parse('2026-01-01T00:00:00.000Z')

/** Todos os valores derivam do índice. Sem aleatoriedade, sem relógio. */
const iso = (dias: number): string => new Date(INICIO_MS + dias * DIA_MS).toISOString()

const pad = (n: number, largura: number): string => String(n).padStart(largura, '0')

export function gerarProfissionais(): Profissional[] {
  return Array.from({ length: TOTAL_PROFISSIONAIS }, (_, i) => ({
    crm: `CRM-${pad(10_000 + i, 5)}`,
    nome: `Profissional ${i + 1}`,
    especialidade: ESPECIALIDADES[i % ESPECIALIDADES.length],
  }))
}

export function gerarPacientes(): Paciente[] {
  return Array.from({ length: TOTAL_PACIENTES }, (_, i) => ({
    id: `PAC-${pad(i + 1, 4)}`,
    nome: `Paciente ${i + 1}`,
    nascimento: iso(-((20 + i) * 365)).slice(0, 10),
    sexo: SEXOS[i % SEXOS.length],
    convenio: CONVENIOS[i % CONVENIOS.length],
  }))
}

function valoresDe(tipo: TipoExame, i: number): Record<string, number> {
  switch (tipo) {
    case 'hemograma':
      return { hemoglobina: 12 + (i % 5), leucocitos: 5000 + (i % 10) * 250 }
    case 'glicemia':
      return { jejum: 80 + (i % 40) }
    case 'colesterol':
      return { total: 150 + (i % 60), hdl: 40 + (i % 20), ldl: 90 + (i % 50) }
    case 'tsh':
      return { tsh: 1 + (i % 4) }
    case 'creatinina':
      return { creatinina: 0.7 + (i % 6) / 10 }
  }
}

export function gerarExames(): Exame[] {
  const profissionais = gerarProfissionais()
  const pacientes = gerarPacientes()

  return Array.from({ length: TOTAL_EXAMES }, (_, i) => {
    const tipo = TIPOS[i % TIPOS.length]
    const status = STATUS[i % STATUS.length]
    const concluido = status === 'concluido'
    const laudadoPor = profissionais[(i + 2) % TOTAL_PROFISSIONAIS].crm

    const resultado: ResultadoExame | null = concluido
      ? {
          valores: valoresDe(tipo, i),
          observacoes: i % 7 === 0 ? 'Repetir em 30 dias.' : null,
          laudadoPor,
        }
      : null

    return {
      id: `EXA-${pad(i + 1, 5)}`,
      pacienteId: pacientes[i % TOTAL_PACIENTES].id,
      solicitanteCrm: profissionais[i % TOTAL_PROFISSIONAIS].crm,
      tipo,
      status,
      solicitadoEm: iso(i),
      concluidoEm: concluido ? iso(i + 2) : null,
      resultado,
    }
  })
}
