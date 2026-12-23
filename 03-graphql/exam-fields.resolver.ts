import { Args, Parent, ResolveField, Resolver } from '@nestjs/graphql'
import { GraphQLError } from 'graphql'
import { ExamRepository, PatientRepository, PractitionerRepository } from '@shared/repositories'
import { badUserInput } from './exams.resolver'
import { toGraphqlExam } from './mapper'
import type {
  ExamResultSource,
  ExamSource,
  PatientGraphql,
  PractitionerGraphql,
  PreviousExamsArgs,
} from './graphql-types'

/** Uma aresta não-nullable que não resolve. Não é erro do cliente — ele
 *  pediu um campo que o schema promete —, é uma chave estrangeira pendurada
 *  no repositório. Daí não ser `BAD_USER_INPUT`: o cliente não tem nada a
 *  corrigir na requisição dele.
 *
 *  Devolver `null` em vez de lançar não é opção: `Exam.patient` é `Patient!`,
 *  e o servidor GraphQL transformaria o `null` em erro de qualquer forma —
 *  só que com uma mensagem genérica que não nomeia a chave que não casou.
 *
 *  O código é próprio, e NÃO o `INTERNAL_SERVER_ERROR` padrão, por um motivo
 *  que só apareceu ao quebrar o código de propósito para ver o teste falhar:
 *  `INTERNAL_SERVER_ERROR` é exatamente o que o Apollo carimba em qualquer
 *  erro sem código — inclusive no "Cannot return null for non-nullable field"
 *  que ele mesmo gera. Com aquele código, trocar este `throw` por um `return
 *  null` produziria uma resposta indistinguível, e o teste que guarda esta
 *  decisão passaria verde nos dois casos: guardaria nada. */
function danglingEdge(message: string): GraphQLError {
  return new GraphQLError(message, { extensions: { code: 'DANGLING_REFERENCE' } })
}

/** As TRAVESSIAS dentro de um `Exam` já resolvido — e, por isso, o arquivo
 *  onde o N+1 nasce: cada um dos três métodos abaixo roda uma vez POR exame
 *  da resposta, não uma vez por requisição. Uma listagem de 50 exames pedindo
 *  `patient { name }` custa 1 + 50 chamadas ao repositório.
 *
 *  Separá-los de `exams.resolver.ts` é o que torna isso localizável: o
 *  problema está neste arquivo inteiro, e o `loaders.ts` da Task 3 é a
 *  resposta a ele. Diluído num resolver só, o custo ficaria invisível.
 *
 *  O `parent` é `ExamSource`, não `ExamGraphql`: ele carrega `patientId` e
 *  `requesterCrm`, que NÃO são campos do schema. É isso que permite a
 *  travessia sem que o cliente veja a chave estrangeira. */
@Resolver('Exam')
export class ExamFieldsResolver {
  constructor(
    private readonly exams: ExamRepository,
    private readonly patients: PatientRepository,
    private readonly practitioners: PractitionerRepository,
  ) {}

  // Nenhum mapper entre `Patient` do domínio e `Patient` do schema: as duas
  // formas coincidem campo a campo, e `sex` só alarga de união para `String`.
  // O que impede essa coincidência de se desfazer em silêncio é o teste de
  // forma de `mapper.spec.ts`, que fixa a lista de campos do SDL inteira.
  @ResolveField('patient')
  patient(@Parent() exam: ExamSource): PatientGraphql {
    const patient = this.patients.get(exam.patientId)
    if (patient === undefined) {
      throw danglingEdge(`Patient ${exam.patientId} not found for exam ${exam.id}`)
    }
    return patient
  }

  @ResolveField('requester')
  requester(@Parent() exam: ExamSource): PractitionerGraphql {
    const requester = this.practitioners.get(exam.requesterCrm)
    if (requester === undefined) {
      throw danglingEdge(`Practitioner ${exam.requesterCrm} not found for exam ${exam.id}`)
    }
    return requester
  }

  // O campo que torna o cenário C composto de verdade: o histórico do mesmo
  // paciente, mais recentes primeiro, sem o próprio exame.
  //
  // `limit` tem default `3` no SDL e o servidor GraphQL o aplica ANTES do
  // resolver, então aqui ele chega sempre preenchido — nunca `undefined`.
  @ResolveField('previousExams')
  previousExams(@Parent() exam: ExamSource, @Args() args: PreviousExamsArgs): ExamSource[] {
    // Mesma regra de `Query.exams`, pelo mesmo motivo: `slice(0, -1)`
    // devolveria o histórico inteiro menos o último item, em silêncio.
    if (args.limit < 0) {
      throw badUserInput(`invalid limit: ${args.limit}`)
    }

    return this.exams
      .list({ patientId: exam.patientId })
      .filter((e) => e.id !== exam.id)
      // Desempate por id decrescente, e não só por `requestedAt`: todo exame
      // criado por `requestExam` recebe o mesmo `CREATION_DATE` fixo (é o que
      // mantém o benchmark determinístico), então datas repetidas são o caso
      // normal, não a exceção. Sem o desempate a ordem viria da ordem de
      // inserção do repositório, que não é contrato nenhum.
      .sort((a, b) => {
        if (a.requestedAt !== b.requestedAt) return a.requestedAt < b.requestedAt ? 1 : -1
        return a.id < b.id ? 1 : -1
      })
      .slice(0, args.limit)
      .map(toGraphqlExam)
  }
}

/** `ExamResult.reportedBy` é a quarta travessia da visão composta, e ela não
 *  parte de `Exam`: parte de um tipo aninhado. Daí a classe separada — um
 *  `@Resolver` em schema-first é amarrado a UM tipo do SDL.
 *
 *  É também a aresta que custa ao REST a quinta ida e volta do cenário C: o
 *  `reportedBy` que o `GET /exams/:id` devolve é um CRM cru, e o cliente
 *  precisa de outra requisição para transformá-lo em nome de médico. */
@Resolver('ExamResult')
export class ExamResultFieldsResolver {
  constructor(private readonly practitioners: PractitionerRepository) {}

  @ResolveField('reportedBy')
  reportedBy(@Parent() result: ExamResultSource): PractitionerGraphql {
    const practitioner = this.practitioners.get(result.reportedBy)
    if (practitioner === undefined) {
      throw danglingEdge(`Practitioner ${result.reportedBy} not found as the result reporter`)
    }
    return practitioner
  }
}
