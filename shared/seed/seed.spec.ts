import { describe, expect, it } from 'vitest'
import {
  TOTAL_EXAMES,
  TOTAL_PACIENTES,
  TOTAL_PROFISSIONAIS,
  gerarExames,
  gerarPacientes,
  gerarProfissionais,
} from '@shared/seed/seed'

describe('seed determinístico', () => {
  it('gera a quantidade declarada de cada entidade', () => {
    expect(gerarProfissionais()).toHaveLength(TOTAL_PROFISSIONAIS)
    expect(gerarPacientes()).toHaveLength(TOTAL_PACIENTES)
    expect(gerarExames()).toHaveLength(TOTAL_EXAMES)
  })

  it('produz exatamente o mesmo resultado em chamadas sucessivas', () => {
    expect(gerarExames()).toEqual(gerarExames())
  })

  it('referencia apenas pacientes e profissionais existentes', () => {
    const pacientes = new Set(gerarPacientes().map((p) => p.id))
    const crms = new Set(gerarProfissionais().map((p) => p.crm))
    for (const exame of gerarExames()) {
      expect(pacientes.has(exame.pacienteId)).toBe(true)
      expect(crms.has(exame.solicitanteCrm)).toBe(true)
    }
  })

  it('preenche resultado somente em exames concluídos', () => {
    for (const exame of gerarExames()) {
      if (exame.status === 'concluido') {
        expect(exame.resultado).not.toBeNull()
        expect(exame.concluidoEm).not.toBeNull()
      } else {
        expect(exame.resultado).toBeNull()
        expect(exame.concluidoEm).toBeNull()
      }
    }
  })

  it('gera ao menos 50 exames concluídos, suficientes para o cenário B do benchmark', () => {
    const concluidos = gerarExames().filter((e) => e.status === 'concluido')
    expect(concluidos.length).toBeGreaterThanOrEqual(50)
  })
})
