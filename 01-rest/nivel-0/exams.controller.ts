import { Body, Controller, HttpCode, Post } from '@nestjs/common'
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

  // 201 em tudo, inclusive no erro e na leitura. Está declarado — e não
  // herdado do default do Nest para @Post — porque é a característica que o
  // nível 0 existe para mostrar: o status HTTP não significa nada aqui, quem
  // informa o resultado é o body. Deixar como default faria parecer descuido
  // do framework em vez da escolha didática que é.
  @Post()
  @HttpCode(201)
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
