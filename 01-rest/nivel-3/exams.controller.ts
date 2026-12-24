import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Query,
} from '@nestjs/common'
import type { ExamStatus } from '@shared/domain'
import { EXAM_STATUSES } from '@shared/domain'
import { EXAM_STATUS_CHANGED, ExamEventEmitter } from '@shared/events/exam-events'
import { ExamRepository } from '@shared/repositories'
import { TRANSITIONS, withLinks, type ExamWithLinks, type Link } from './hateoas'

interface Collection {
  items: ExamWithLinks[]
  total: number
  _links: Link[]
}

// Guards repetidos do nível 2 de propósito: o nível 3 é uma cópia independente
// do nível 2, e extrair uma base comum apagaria justamente a diferença que os
// dois diretórios existem para mostrar. EXAM_STATUSES continua sendo a fonte
// única dos valores (shared/domain/exam.ts).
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
  // `@Inject` explícito em cada parâmetro, e não a dedução por
  // `design:paramtypes`. Controller não se registra por fábrica — não há onde
  // escrever `inject: [...]` —, então este é o único lugar onde a dependência
  // pode ficar escrita em vez de deduzida da metadata que o transform emite.
  // Essa metadata já derrubou este repositório uma vez: testes verdes com o
  // servidor respondendo 500 em toda requisição, porque runtime e teste usavam
  // transforms diferentes e a injeção entregava `undefined`.
  constructor(
    @Inject(ExamRepository) private readonly repo: ExamRepository,
    @Inject(ExamEventEmitter) private readonly events: ExamEventEmitter,
  ) {}

  // A superfície de filtro é a mesma do nível 2 (patientId, status, limit) de
  // propósito: o benchmark compara os dois com a mesma query, e um filtro a
  // menos aqui faria `?patientId=PAT-0001` devolver 10 exames do nível 2 e 200
  // do nível 3 — uma diferença de payload de 20x que seria creditada ao
  // overhead do HATEOAS.
  @Get()
  list(
    @Query('patientId') patientId?: string,
    @Query('status') status?: string,
    @Query('limit') limit?: string,
  ): Collection {
    if (status !== undefined && !isExamStatus(status)) {
      throw new BadRequestException(`invalid status: ${status}`)
    }
    const parsedLimit = parseLimit(limit)

    // `total` conta a coleção filtrada inteira, antes do limite. Com
    // `total: items.length`, `?limit=10` reportaria `total: 10` para 200
    // exames e o cliente não teria como saber que existe mais coisa.
    const matching = this.repo.list({ patientId, status })
    const page = parsedLimit === undefined ? matching : matching.slice(0, parsedLimit)

    return {
      items: page.map(withLinks),
      total: matching.length,
      // A coleção anuncia só `self`: a única escrita deste nível é a transição
      // de estado de um exame, que é affordance do item e já aparece nos
      // `_links` dele. Não existe `POST /exams` aqui, então a coleção não
      // anuncia `create` — anunciar uma affordance inexistente é o anti-padrão
      // que HATEOAS promete eliminar.
      _links: [{ rel: 'self', href: '/exams', method: 'GET' }],
    }
  }

  @Get(':id')
  get(@Param('id') id: string): ExamWithLinks {
    const exam = this.repo.get(id)
    if (exam === undefined) throw new NotFoundException(`Exam ${id} not found`)
    return withLinks(exam)
  }

  // Destino dos links de fluxo (`collect`, `analyze`, `report`) que o GET
  // anuncia. A legalidade da transição é decidida por TRANSITIONS — a mesma
  // tabela que gera o link —, então o que o servidor oferece e o que ele
  // aceita não têm como divergir.
  //
  // É também o único lugar do repositório que muda status, e por isso o único
  // que emite `exam.status_changed`. Se o GraphQL ganhar uma mutation de
  // transição, ela emite igual — decisão registrada, não implementada aqui.
  @Patch(':id/status')
  updateStatus(@Param('id') id: string, @Body() body: { status?: unknown }): ExamWithLinks {
    const exam = this.repo.get(id)
    if (exam === undefined) throw new NotFoundException(`Exam ${id} not found`)

    const { status } = body
    if (!isExamStatus(status)) {
      throw new BadRequestException(`invalid status: ${String(status)}`)
    }

    const allowed = TRANSITIONS[exam.status]
    if (!allowed.some((transition) => transition.next === status)) {
      throw new BadRequestException(
        allowed.length === 0
          ? `exam ${id} is ${exam.status} and accepts no further status transition`
          : `illegal transition from ${exam.status} to ${status}: the only allowed next status is ${allowed
              .map((transition) => transition.next)
              .join(', ')}`,
      )
    }

    // Lido ANTES do `patch`. Depois dele o estado anterior não existe mais em
    // lugar nenhum — o repositório não guarda histórico —, e um `from` colhido
    // da leitura seguinte sairia igual ao `to`: um evento que parece plausível
    // e não informa nada.
    const from = exam.status

    const updated = this.repo.patch(id, { status })
    if (updated === undefined) throw new NotFoundException(`Exam ${id} not found`)

    // Só aqui: a transição já foi aceita e já está gravada. Emitir antes de
    // qualquer uma das recusas acima anunciaria uma mudança que não aconteceu,
    // e um assinante não tem como desfazer o que já ouviu.
    //
    // `emit` não lança por causa de assinante — é contrato do emissor (Task 1)
    // e está testado aqui também: um assinante quebrado não pode transformar
    // um PATCH bem-sucedido em erro para o cliente. O evento tampouco entra na
    // resposta: ele sai pelo canal de eventos, e o corpo continua sendo o
    // mesmo recurso HATEOAS de antes.
    this.events.emit({
      type: EXAM_STATUS_CHANGED,
      examId: updated.id,
      from,
      to: updated.status,
    })

    return withLinks(updated)
  }
}
