import { Args, Mutation, Query, Resolver } from '@nestjs/graphql'
import { GraphQLError } from 'graphql'
import { ExamRepository } from '@shared/repositories'
import { fromGraphqlStatus, fromGraphqlType, toGraphqlExam } from './mapper'
import type { ExamSource, ExamsArgs, RequestExamInput } from './graphql-types'

/** O erro de entrada do cliente, na forma que o GraphQL define.
 *
 *  Não é `BadRequestException` do Nest: um erro de GraphQL viaja DENTRO do
 *  corpo da resposta, no array `errors`, com HTTP 200. Uma exceção crua do
 *  Nest sairia pelo filtro de exceção HTTP e produziria um corpo que não é
 *  uma resposta GraphQL — o cliente, que lê `data`/`errors`, veria lixo.
 *
 *  `extensions.code` é o que o cliente ramifica, não a mensagem: é o
 *  equivalente GraphQL do `status.INVALID_ARGUMENT` do gRPC e do 400 do REST.
 *  A mensagem é para humanos e pode mudar entre versões do Apollo; o código,
 *  não.
 *
 *  Exportado porque `exam-fields.resolver.ts` precisa do mesmo erro e esta
 *  task não cria um terceiro arquivo só para três linhas. Se um quarto
 *  arquivo de resolver aparecer, aí o helper se muda para um `errors.ts`. */
export function badUserInput(message: string): GraphQLError {
  return new GraphQLError(message, { extensions: { code: 'BAD_USER_INPUT' } })
}

/** Um argumento nullable do SDL distingue três estados: ausente, `null`
 *  explícito e preenchido. Para um FILTRO, ausente e `null` significam a
 *  mesma intenção — "não filtre por isto" —, e colapsá-los é a mesma decisão
 *  que o gRPC tomou ao tratar `EXAM_STATUS_UNSPECIFIED` como "sem filtro".
 *
 *  Sem esta normalização o `null` chegaria ao `ExamRepository.list`, que
 *  testa `!== undefined`: `patientId: null` filtraria por um paciente de id
 *  `null` e devolveria lista vazia com HTTP 200 — a pior forma de falhar,
 *  porque parece uma resposta legítima. */
function absent<T>(value: T | null | undefined): T | undefined {
  return value ?? undefined
}

/** As ENTRADAS do grafo: as queries nomeadas, com seus argumentos. As
 *  travessias dentro de um tipo já resolvido estão em
 *  `exam-fields.resolver.ts` — ver a decisão de decomposição no plano. */
@Resolver()
export class ExamsResolver {
  // Injeção por `inject: [...]` explícito no módulo, não por metadata de
  // decorator (ver o comentário do `app.module.ts`).
  constructor(private readonly repo: ExamRepository) {}

  // Devolve `null`, não lança. `Query.exam` é nullable no SDL de propósito
  // (decisão 3): em GraphQL a ausência de um recurso não é um erro, é um
  // valor. Lançar aqui faria `errors` carregar um 404 disfarçado e obrigaria
  // todo cliente a tratar "não achei" como falha.
  @Query('exam')
  exam(@Args('id') id: string): ExamSource | null {
    const exam = this.repo.get(id)
    return exam === undefined ? null : toGraphqlExam(exam)
  }

  // A superfície de filtro é a MESMA dos níveis REST e do gRPC: `patientId`,
  // `status`, `limit`. Isto não é simetria estética — o benchmark de idas e
  // voltas compara os dois transportes sobre a mesma visão, e se a superfície
  // divergir ele credita ao protocolo uma diferença que é de API.
  @Query('exams')
  exams(@Args() args: ExamsArgs): ExamSource[] {
    const patientId = absent(args.patientId)
    const status = absent(args.status)
    const limit = absent(args.limit)

    // `limit` negativo é erro, `limit: 0` é página vazia. `slice(0, -5)`
    // descartaria os 5 últimos e devolveria 195 itens sem erro nenhum — foi
    // exatamente o defeito que a revisão do gRPC encontrou. O nível 2 do REST
    // responde 400 para `?limit=-5`; aqui o equivalente é BAD_USER_INPUT.
    if (limit !== undefined && limit < 0) {
      throw badUserInput(`invalid limit: ${limit}`)
    }

    // `fromGraphqlStatus` não precisa de try/catch, ao contrário do que o
    // controller gRPC faz. Lá o `.proto` carregado com `enums: String` deixa
    // passar um NÚMERO fora da faixa, que só o mapper rejeita. Aqui o valor
    // chega validado: o servidor GraphQL recusa um nome que o enum do schema
    // não declara ANTES de chamar o resolver, com
    // `extensions.code: GRAPHQL_VALIDATION_FAILED`. O schema é parte da
    // validação, e isso é uma vantagem concreta do estilo.
    return this.repo
      .list({
        patientId,
        status: status === undefined ? undefined : fromGraphqlStatus(status),
        limit,
      })
      .map(toGraphqlExam)
  }

  // Valida `patientId` e `requesterCrm` não vazios. O `RequestExam` do gRPC
  // NÃO faz esta checagem, e `docs/dominio.md` registra a falha: lá um exame
  // nasce com `patientId: ''` e a aresta para o paciente fica pendurada. O
  // contraste entre os dois transportes é material para o ADR, então a falha
  // não se repete deste lado.
  //
  // O `trim()` é o que torna a checagem útil: `'   '` não é um id mais válido
  // que `''`, e aceitar espaço em branco criaria o mesmo registro quebrado
  // por um caminho diferente. O valor gravado é o já aparado, para que a
  // chave estrangeira não carregue espaço que nenhuma busca vai casar.
  @Mutation('requestExam')
  requestExam(@Args('input') input: RequestExamInput): ExamSource {
    const patientId = input.patientId.trim()
    const requesterCrm = input.requesterCrm.trim()

    if (patientId === '') {
      throw badUserInput('patientId must not be empty')
    }
    if (requesterCrm === '') {
      throw badUserInput('requesterCrm must not be empty')
    }

    // `type` é um enum do schema: ver o comentário sobre validação em
    // `exams`. Um nome não declarado não chega até aqui.
    return toGraphqlExam(
      this.repo.create({ patientId, requesterCrm, type: fromGraphqlType(input.type) }),
    )
  }
}
