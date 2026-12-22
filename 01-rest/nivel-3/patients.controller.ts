import { Controller, Get, NotFoundException, Param } from '@nestjs/common'
import type { Patient } from '@shared/domain'
import { PatientRepository } from '@shared/repositories'

/**
 * Existe para que o rel `patient` dos `_links` do exame resolva de verdade.
 * Um link que devolve 404 é pior do que link nenhum: o cliente que confia no
 * hipertexto — o ponto inteiro do nível 3 — segue direto para um erro.
 *
 * Deliberadamente mínimo: só leitura de um paciente. O que o nível 3 precisa
 * demonstrar é o exame; o paciente é o destino do link, não um segundo
 * exercício de HATEOAS.
 */
@Controller('patients')
export class PatientsController {
  constructor(private readonly repo: PatientRepository) {}

  @Get(':id')
  get(@Param('id') id: string): Patient {
    const patient = this.repo.get(id)
    if (patient === undefined) throw new NotFoundException(`Patient ${id} not found`)
    return patient
  }
}
