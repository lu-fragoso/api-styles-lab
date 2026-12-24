import { Module } from '@nestjs/common'
import { ApolloDriver, type ApolloDriverConfig } from '@nestjs/apollo'
import { Args, Context, GraphQLModule, Parent, ResolveField, Resolver } from '@nestjs/graphql'
import DataLoader from 'dataloader'
import { GraphQLError } from 'graphql'
import { join } from 'node:path'
import type { Exam, Patient, Practitioner } from '@shared/domain'
import { ExamRepository, PatientRepository, PractitionerRepository } from '@shared/repositories'
import { badUserInput, ExamsResolver } from './exams.resolver'
import { toGraphqlExam } from './mapper'
import type {
  ExamResultSource,
  ExamSource,
  PatientGraphql,
  PractitionerGraphql,
  PreviousExamsArgs,
} from './graphql-types'

/** A resposta ao N+1 que `exam-fields.resolver.ts` produz: ali cada travessia
 *  é uma chamada ao repositório POR exame da resposta, e uma listagem de 50
 *  exames pedindo `patient { name }` custa 1 + 50. Aqui as travessias de uma
 *  mesma requisição são agrupadas num lote só.
 *
 *  **Isto não é o servidor publicado na 3020.** O `app.module.ts` continua
 *  sem DataLoader de propósito: o benchmark precisa dos dois lados vivos no
 *  mesmo processo para medir o ganho e o custo lado a lado, e o lado sem
 *  loader é o que o `benchmark/roundtrips/README.md` publica como custo. Qual
 *  dos dois o servidor de verdade deve servir é uma decisão que este arquivo
 *  deixa tomada e medida, não tomada e escondida.
 *
 *  **O que o lote custa, dito aqui porque é medido lá:** os repositórios em
 *  memória não têm primitiva de busca em lote por ids (nada equivalente a um
 *  `WHERE id IN (...)`). A única leitura que responde a N chaves numa chamada
 *  é `list()`, que devolve a coleção inteira. Então o loader troca N chamadas
 *  por 1 chamada que lê TODAS as linhas — o número de chamadas despenca e o
 *  número de linhas lidas sobe. Num repositório SQL o lote leria só as chaves
 *  pedidas, e esse custo não existiria; ele é um artefato desta persistência,
 *  e `results.json` grava as duas contagens (`total` e `rows`) para que a
 *  diferença não precise ser acreditada. */
export interface ExamLoaders {
  /** Chave: id do paciente. `undefined` quando a chave não casa — o erro de
   *  aresta pendurada é do resolver, não do lote. Um `Error` devolvido pelo
   *  lote rejeitaria a promessa daquela chave com uma mensagem genérica. */
  patient: DataLoader<string, Patient | undefined>
  practitioner: DataLoader<string, Practitioner | undefined>
  /** Chave: id do paciente; valor: o histórico inteiro dele. O corte em
   *  `limit` e a exclusão do próprio exame ficam no resolver, porque dois
   *  exames do MESMO paciente compartilham esta entrada do cache e cada um
   *  exclui a si mesmo. */
  examsByPatient: DataLoader<string, Exam[]>
}

/** Cache por requisição sem escrever no objeto de contexto do framework.
 *
 *  A chave é o próprio objeto de contexto, que o Apollo cria novo a cada
 *  requisição — é isso, e só isso, que torna o cache por requisição. Um
 *  DataLoader de módulo (criado uma vez por processo) serviria dado obsoleto
 *  entre requisições e, pior para um benchmark, mostraria zero chamadas ao
 *  repositório da segunda requisição em diante. `results.json` grava as
 *  contagens de duas requisições seguidas (`perRequestIsolation`) justamente
 *  para que essa regressão apareça como número.
 *
 *  `WeakMap` em vez de uma propriedade no contexto: não depende de o objeto
 *  do framework ser mutável nem extensível, não colide com uma chave que o
 *  Nest ou o Apollo queiram usar, e a entrada morre junto com a requisição. */
const LOADERS_BY_CONTEXT = new WeakMap<object, ExamLoaders>()

export function createLoaders(
  exams: ExamRepository,
  patients: PatientRepository,
  practitioners: PractitionerRepository,
): ExamLoaders {
  return {
    patient: new DataLoader<string, Patient | undefined>(async (ids) => {
      // UMA chamada ao repositório para o lote inteiro — ver o comentário de
      // `ExamLoaders` sobre o que essa única chamada lê.
      const byId = new Map(patients.list().map((p) => [p.id, p]))
      // A ordem do retorno precisa ser a MESMA das chaves: o DataLoader casa
      // por posição, não por identidade. Devolver o resultado de um `filter`
      // entregaria o paciente errado para a chave errada, em silêncio.
      return ids.map((id) => byId.get(id))
    }),

    practitioner: new DataLoader<string, Practitioner | undefined>(async (crms) => {
      const byCrm = new Map(practitioners.list().map((p) => [p.crm, p]))
      return crms.map((crm) => byCrm.get(crm))
    }),

    examsByPatient: new DataLoader<string, Exam[]>(async (patientIds) => {
      const byPatient = new Map<string, Exam[]>()
      for (const exam of exams.list()) {
        const bucket = byPatient.get(exam.patientId)
        if (bucket === undefined) byPatient.set(exam.patientId, [exam])
        else bucket.push(exam)
      }
      // Paciente sem exame nenhum devolve lista vazia, não `undefined`: o
      // campo é `[Exam!]!` e ausência de histórico é uma lista vazia.
      return patientIds.map((id) => byPatient.get(id) ?? [])
    }),
  }
}

/** Mesma forma e mesmo `extensions.code` do `danglingEdge` de
 *  `exam-fields.resolver.ts`. Está duplicado porque aquele é privado ao
 *  módulo e esta task não altera um arquivo já commitado só para exportar
 *  três linhas — e porque o código precisa ser idêntico: o benchmark compara
 *  dois caminhos de resolução do MESMO grafo, e um erro com código diferente
 *  dos dois lados seria uma diferença de contrato criada pela medição. */
function danglingEdge(message: string): GraphQLError {
  return new GraphQLError(message, { extensions: { code: 'DANGLING_REFERENCE' } })
}

/** As mesmas travessias de `exam-fields.resolver.ts`, resolvidas por lote.
 *
 *  Os dois resolvers nunca convivem num mesmo módulo — cada um é registrado
 *  pelo seu (`app.module.ts` sem loader, `LoaderAppModule` com), porque dois
 *  `@Resolver('Exam')` disputando o mesmo campo não é uma configuração que
 *  signifique alguma coisa. */
@Resolver('Exam')
export class LoaderExamFieldsResolver {
  constructor(
    private readonly exams: ExamRepository,
    private readonly patients: PatientRepository,
    private readonly practitioners: PractitionerRepository,
  ) {}

  /** Cria os loaders na primeira travessia da requisição e os reusa nas
   *  seguintes. `context` é o objeto que o Apollo cria por requisição. */
  loadersFor(context: object): ExamLoaders {
    const existing = LOADERS_BY_CONTEXT.get(context)
    if (existing !== undefined) return existing
    const created = createLoaders(this.exams, this.patients, this.practitioners)
    LOADERS_BY_CONTEXT.set(context, created)
    return created
  }

  @ResolveField('patient')
  async patient(@Parent() exam: ExamSource, @Context() context: object): Promise<PatientGraphql> {
    const patient = await this.loadersFor(context).patient.load(exam.patientId)
    if (patient === undefined) {
      throw danglingEdge(`Patient ${exam.patientId} not found for exam ${exam.id}`)
    }
    return patient
  }

  @ResolveField('requester')
  async requester(
    @Parent() exam: ExamSource,
    @Context() context: object,
  ): Promise<PractitionerGraphql> {
    const requester = await this.loadersFor(context).practitioner.load(exam.requesterCrm)
    if (requester === undefined) {
      throw danglingEdge(`Practitioner ${exam.requesterCrm} not found for exam ${exam.id}`)
    }
    return requester
  }

  @ResolveField('previousExams')
  async previousExams(
    @Parent() exam: ExamSource,
    @Args() args: PreviousExamsArgs,
    @Context() context: object,
  ): Promise<ExamSource[]> {
    if (args.limit < 0) {
      throw badUserInput(`invalid limit: ${args.limit}`)
    }

    const history = await this.loadersFor(context).examsByPatient.load(exam.patientId)

    // `filter` antes de `sort`, e não `sort` direto: `history` é o valor
    // CACHEADO do loader, compartilhado por todos os exames deste paciente na
    // mesma requisição. `Array.prototype.sort` ordena no lugar, então ordenar
    // `history` reordenaria o cache por baixo dos outros resolvers. `filter`
    // devolve array novo e é nele que o `sort` mexe.
    return (
      history
        .filter((e) => e.id !== exam.id)
        // Ordenação idêntica à de `exam-fields.resolver.ts`, inclusive o
        // desempate por id decrescente (todo exame criado por `requestExam`
        // nasce com o mesmo `CREATION_DATE` fixo, então data repetida é o
        // caso normal). Está duplicada pelo mesmo motivo que `danglingEdge`:
        // o comparador é privado ao outro módulo, e as duas resoluções
        // PRECISAM devolver exatamente a mesma lista — é o que o benchmark
        // compara.
        .sort((a, b) => {
          if (a.requestedAt !== b.requestedAt) return a.requestedAt < b.requestedAt ? 1 : -1
          return a.id < b.id ? 1 : -1
        })
        .slice(0, args.limit)
        .map(toGraphqlExam)
    )
  }
}

/** `ExamResult.reportedBy` pelo mesmo loader de médicos que `Exam.requester`
 *  usa — e é por serem o MESMO loader que as duas travessias viram uma
 *  chamada só ao repositório quando caem no mesmo lote. */
@Resolver('ExamResult')
export class LoaderExamResultFieldsResolver {
  constructor(private readonly fields: LoaderExamFieldsResolver) {}

  @ResolveField('reportedBy')
  async reportedBy(
    @Parent() result: ExamResultSource,
    @Context() context: object,
  ): Promise<PractitionerGraphql> {
    const practitioner = await this.fields.loadersFor(context).practitioner.load(result.reportedBy)
    if (practitioner === undefined) {
      throw danglingEdge(`Practitioner ${result.reportedBy} not found as the result reporter`)
    }
    return practitioner
  }
}

/** O mesmo grafo do `app.module.ts`, servido pelos resolvers com loader.
 *
 *  É uma segunda montagem e não uma opção do módulo publicado porque o
 *  benchmark sobe os DOIS no mesmo processo e mede um contra o outro; um
 *  módulo com flag mediria duas configurações do mesmo objeto, e a flag
 *  acabaria no servidor de produção sem ninguém decidir isso.
 *
 *  `ExamsResolver` é reaproveitado inteiro, sem loader: as queries nomeadas
 *  (`exam`, `exams`) são UMA chamada ao repositório por requisição desde
 *  sempre — não há nada para agrupar ali. O N+1 nasce nas travessias, e é
 *  só elas que este módulo troca. */
@Module({
  imports: [
    GraphQLModule.forRoot<ApolloDriverConfig>({
      driver: ApolloDriver,
      // O MESMO SDL do servidor sem loader. Se os dois lados carregassem
      // schemas diferentes, a medição compararia duas APIs e creditaria a
      // diferença ao DataLoader.
      typePaths: [join(__dirname, 'schema.graphql')],
      includeStacktraceInErrorResponses: false,
    }),
  ],
  // Fábrica explícita com `inject` para todo provider, pelo mesmo motivo do
  // `app.module.ts`: a injeção fica escrita, e não deduzida de metadata que
  // já faltou em runtime neste repositório.
  providers: [
    { provide: ExamRepository, useFactory: () => new ExamRepository() },
    { provide: PatientRepository, useFactory: () => new PatientRepository() },
    { provide: PractitionerRepository, useFactory: () => new PractitionerRepository() },
    {
      provide: ExamsResolver,
      useFactory: (exams: ExamRepository) => new ExamsResolver(exams),
      inject: [ExamRepository],
    },
    {
      provide: LoaderExamFieldsResolver,
      useFactory: (
        exams: ExamRepository,
        patients: PatientRepository,
        practitioners: PractitionerRepository,
      ) => new LoaderExamFieldsResolver(exams, patients, practitioners),
      inject: [ExamRepository, PatientRepository, PractitionerRepository],
    },
    {
      // Depende do resolver de campos, e não dos repositórios: o que ele
      // precisa é do MESMO conjunto de loaders da requisição, e quem o guarda
      // é `loadersFor`. Injetar os repositórios aqui criaria um segundo
      // conjunto de loaders por requisição, e `reportedBy` voltaria a ser uma
      // chamada separada ao repositório — o N+1 pela porta dos fundos.
      provide: LoaderExamResultFieldsResolver,
      useFactory: (fields: LoaderExamFieldsResolver) => new LoaderExamResultFieldsResolver(fields),
      inject: [LoaderExamFieldsResolver],
    },
  ],
})
export class LoaderAppModule {}
