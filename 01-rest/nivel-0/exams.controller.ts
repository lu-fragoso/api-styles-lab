import { Body, Controller, Post } from '@nestjs/common'
import { ExamRepository } from '@shared/repositories'

interface ExamRequest {
  action: string
  id?: string
}

/**
 * Nível 0 de Richardson: HTTP usado como túnel de transporte.
 * Uma única URL, um único verbo, a operação vai no body e o error
 * também — status HTTP não carrega semântica.
 */
@Controller('api')
export class ExamsController {
  constructor(private readonly repo: ExamRepository) {}

  @Post()
  execute(@Body() req: ExamRequest): unknown {
    switch (req.action) {
      case 'listExams':
        return { data: this.repo.list() }
      case 'getExam': {
        const exam = req.id === undefined ? undefined : this.repo.get(req.id)
        return exam === undefined ? { error: 'not found' } : { data: exam }
      }
      default:
        return { error: 'unknown action' }
    }
  }
}
