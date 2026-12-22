import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common'
import type { Exam, NewExam, ExamStatus, ExamType } from '@shared/domain'
import { EXAM_STATUSES, EXAM_TYPES } from '@shared/domain'
import { ExamRepository } from '@shared/repositories'

// EXAM_TYPES e EXAM_STATUSES são a fonte única de valores de domínio
// (shared/domain/exam.ts) — evita que este controller tenha sua própria
// lista desincronizada da que o seed usa.
function isExamType(value: unknown): value is ExamType {
  return typeof value === 'string' && (EXAM_TYPES as readonly string[]).includes(value)
}

function isExamStatus(value: unknown): value is ExamStatus {
  return typeof value === 'string' && (EXAM_STATUSES as readonly string[]).includes(value)
}

// `?limit=abc` vira NaN, e `slice(0, NaN)` devolve lista vazia com 200 — ou
// seja, a query errada se passaria por "nenhum resultado". String vazia é
// Number('') === 0, que também não é um limite que alguém quis pedir.
function parseLimit(value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  const parsed = Number(value)
  if (value.trim() === '' || !Number.isInteger(parsed) || parsed < 0) {
    throw new BadRequestException(`invalid limit: ${value}`)
  }
  return parsed
}

@Controller('exams')
export class ExamsController {
  // injeção por tipo (sem @Inject explícito): funciona porque o runtime
  // agora roda sob o mesmo transform do SWC que o Vitest usa (ver
  // tools/swc-register.cjs), que emite decorator metadata — o mesmo que
  // antes faltava sob tsx/esbuild.
  constructor(private readonly repo: ExamRepository) {}

  // Query string é texto arbitrário: anotar `status?: ExamStatus` seria mentir
  // sobre a entrada, porque nada valida o que chega. Daí `?status=bogus`
  // devolver `200 []` enquanto o PATCH com o mesmo valor devolve 400 — o mesmo
  // controller tratando o mesmo valor inválido de duas formas. Tipamos como
  // string e validamos com o mesmo guard do corpo.
  @Get()
  list(
    @Query('patientId') patientId?: string,
    @Query('status') status?: string,
    @Query('limit') limit?: string,
  ): Exam[] {
    if (status !== undefined && !isExamStatus(status)) {
      throw new BadRequestException(`invalid status: ${status}`)
    }
    return this.repo.list({
      patientId,
      status,
      limit: parseLimit(limit),
    })
  }

  @Get(':id')
  get(@Param('id') id: string): Exam {
    const exam = this.repo.get(id)
    if (exam === undefined) throw new NotFoundException(`Exam ${id} not found`)
    return exam
  }

  @Post()
  create(@Body() body: Partial<NewExam>): Exam {
    const { patientId, requesterCrm, type } = body
    if (patientId === undefined || requesterCrm === undefined || type === undefined) {
      throw new BadRequestException(
        'patientId, requesterCrm and type are required',
      )
    }
    if (!isExamType(type)) {
      throw new BadRequestException(`invalid type: ${type}`)
    }
    return this.repo.create({ patientId, requesterCrm, type })
  }

  // PUT substitui o recurso inteiro, então exige o corpo completo — um campo
  // ausente corromperia o registro em silêncio (ex.: requestedAt: undefined)
  // se fosse repassado direto ao repositório sem validar.
  @Put(':id')
  replace(@Param('id') id: string, @Body() body: Partial<Omit<Exam, 'id'>>): Exam {
    const { patientId, requesterCrm, type, status, requestedAt, completedAt, result } = body
    if (
      patientId === undefined ||
      requesterCrm === undefined ||
      type === undefined ||
      status === undefined ||
      requestedAt === undefined ||
      completedAt === undefined ||
      result === undefined
    ) {
      throw new BadRequestException(
        'patientId, requesterCrm, type, status, requestedAt, completedAt and result are required',
      )
    }
    if (!isExamType(type)) {
      throw new BadRequestException(`invalid type: ${type}`)
    }
    if (!isExamStatus(status)) {
      throw new BadRequestException(`invalid status: ${status}`)
    }
    const exam = this.repo.replace(id, {
      patientId,
      requesterCrm,
      type,
      status,
      requestedAt,
      completedAt,
      result,
    })
    if (exam === undefined) throw new NotFoundException(`Exam ${id} not found`)
    return exam
  }

  // PATCH é parcial: só valida os campos que efetivamente vieram no corpo.
  @Patch(':id')
  patch(@Param('id') id: string, @Body() body: Partial<Exam>): Exam {
    const { type, status } = body
    if (type !== undefined && !isExamType(type)) {
      throw new BadRequestException(`invalid type: ${type}`)
    }
    if (status !== undefined && !isExamStatus(status)) {
      throw new BadRequestException(`invalid status: ${status}`)
    }
    const exam = this.repo.patch(id, body)
    if (exam === undefined) throw new NotFoundException(`Exam ${id} not found`)
    return exam
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Param('id') id: string): void {
    if (!this.repo.remove(id)) {
      throw new NotFoundException(`Exam ${id} not found`)
    }
  }
}
