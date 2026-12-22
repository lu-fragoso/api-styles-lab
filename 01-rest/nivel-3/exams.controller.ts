import { Controller, Get, NotFoundException, Param, Query } from '@nestjs/common'
import type { ExamStatus } from '@shared/domain'
import { ExamRepository } from '@shared/repositories'
import { withLinks, type ExamWithLinks, type Link } from './hateoas'

interface Collection {
  items: ExamWithLinks[]
  total: number
  _links: Link[]
}

@Controller('exams')
export class ExamsController {
  constructor(private readonly repo: ExamRepository) {}

  @Get()
  list(
    @Query('status') status?: ExamStatus,
    @Query('limit') limit?: string,
  ): Collection {
    const items = this.repo
      .list({ status, limit: limit === undefined ? undefined : Number(limit) })
      .map(withLinks)

    return {
      items,
      total: items.length,
      // Nível 3 demonstra HATEOAS só no caminho de leitura: não há endpoint
      // de escrita neste controller, então a coleção não anuncia `create`
      // (anunciar uma affordance inexistente é o anti-padrão que HATEOAS
      // promete eliminar).
      _links: [{ rel: 'self', href: '/exams', method: 'GET' }],
    }
  }

  @Get(':id')
  get(@Param('id') id: string): ExamWithLinks {
    const exam = this.repo.get(id)
    if (exam === undefined) throw new NotFoundException(`Exam ${id} not found`)
    return withLinks(exam)
  }
}
