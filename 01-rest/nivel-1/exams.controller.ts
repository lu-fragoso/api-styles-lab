import { Body, Controller, Post } from '@nestjs/common'
import { ExamRepository } from '@shared/repositories'

/**
 * Nível 1 de Richardson: recursos ganham URL própria, mas o verbo
 * HTTP ainda não é usado — a ação está no caminho ("/exams/list")
 * e os erros continuam no body.
 */
@Controller('exams')
export class ExamsController {
  constructor(private readonly repo: ExamRepository) {}

  @Post('list')
  list(): unknown {
    return { data: this.repo.list() }
  }

  @Post('get')
  get(@Body() body: { id?: string }): unknown {
    const exam = body.id === undefined ? undefined : this.repo.get(body.id)
    return exam === undefined ? { error: 'not found' } : { data: exam }
  }
}
