import { Controller, Get, NotFoundException, Param } from '@nestjs/common'
import type { Patient, Practitioner } from '@shared/domain'
import { PatientRepository, PractitionerRepository } from '@shared/repositories'

/**
 * Os dois destinos das chaves estrangeiras que `GET /exams/:id` devolve.
 *
 * Existem porque o nível 2 é a linha de base de TODAS as medições do
 * repositório, e uma linha de base precisa ser executável: sem estes
 * endpoints, a contagem de idas e voltas do cenário C seria lida no código em
 * vez de contada sobre requisições reais — exatamente o número hipotético que
 * este repositório não publica. `benchmark/roundtrips` executa quatro das
 * cinco requisições que conta contra este arquivo.
 *
 * O nível 3 já tem um `PatientsController` próprio, e ele continua separado:
 * lá o controller existe para que o rel `patient` dos `_links` resolva, aqui
 * para que o cliente consiga montar a visão composta. Compartilhar a classe
 * entre os dois níveis apagaria a diferença que os níveis existem para
 * mostrar — o nível 3 anuncia o caminho, o nível 2 obriga o cliente a
 * conhecê-lo.
 *
 * Deliberadamente só leitura por id. Paciente e médico não são o recurso que
 * este repositório exercita; são o destino da travessia.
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

@Controller('practitioners')
export class PractitionersController {
  constructor(private readonly repo: PractitionerRepository) {}

  // O parâmetro é `crm` e não `id`: o CRM é a identidade do médico no domínio
  // (shared/domain/people.ts), e chamar a rota de `:id` obrigaria quem lê a
  // URL a adivinhar qual dos dois campos entra ali.
  @Get(':crm')
  get(@Param('crm') crm: string): Practitioner {
    const practitioner = this.repo.get(crm)
    if (practitioner === undefined) throw new NotFoundException(`Practitioner ${crm} not found`)
    return practitioner
  }
}
