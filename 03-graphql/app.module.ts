import { Module } from '@nestjs/common'
import { ApolloDriver, type ApolloDriverConfig } from '@nestjs/apollo'
import { GraphQLModule } from '@nestjs/graphql'
import { join } from 'node:path'
import { ExamRepository, PatientRepository, PractitionerRepository } from '@shared/repositories'
import { ExamFieldsResolver, ExamResultFieldsResolver } from './exam-fields.resolver'
import { ExamsResolver } from './exams.resolver'

@Module({
  imports: [
    GraphQLModule.forRoot<ApolloDriverConfig>({
      driver: ApolloDriver,
      // schema-first: o SDL do disco é a fonte, e `typePaths` é o que o lê.
      // Sem `definitions`, de propósito — `definitions` geraria tipos TS a
      // partir do SDL e eles colidiriam com os de `graphql-types.ts`, que são
      // escritos à mão justamente para espelhar `02-grpc/proto-types.ts`.
      //
      // ATENÇÃO: `join(__dirname, ...)` significa que `schema.graphql` é lido
      // do disco quando o servidor SOBE, exatamente como o `loadSync` do
      // `.proto` faz no gRPC. Um empacotamento que não copie `03-graphql/`
      // junto não falha no build, falha no `listen` — foi o que custou caro
      // no plano anterior, e o `COPY 03-graphql` da Task 4 existe por isso.
      typePaths: [join(__dirname, 'schema.graphql')],

      // Sem isto, TODA resposta de erro carrega `extensions.stacktrace` com
      // caminhos absolutos da máquina que rodou o servidor
      // (`C:\Users\...\exams.resolver.ts:23:10`) e os frames internos do
      // Apollo e do Nest. O default do Apollo 5 é ligado fora de produção, o
      // que torna a forma do corpo de erro dependente de `NODE_ENV`.
      //
      // Desligado incondicionalmente, e não por ambiente, por dois motivos: a
      // forma da resposta de erro é parte do contrato que este repositório
      // PUBLICA e demonstra no README — um corpo que muda de forma conforme
      // uma variável de ambiente é um contrato pior —, e um repositório de
      // portfólio não deve devolver o caminho do home de quem o escreveu.
      //
      // O custo é real e fica dito: ao depurar um resolver, a pilha deixa de
      // vir na resposta HTTP. `message` e `path` continuam, e são o que
      // identifica o campo que falhou.
      includeStacktraceInErrorResponses: false,
    }),
  ],
  // Fábrica explícita para TODO provider, inclusive os resolvers, em vez de
  // `providers: [ExamsResolver]`.
  //
  // Nos repositórios o motivo é o de sempre: funcionar sem construtor é um
  // acidente, não uma garantia, e decorar a classe com @Injectable()
  // acoplaria `shared/` ao @nestjs/common — `shared/` precisa ficar livre de
  // framework porque os cinco pontos de entrada a consomem.
  //
  // Nos resolvers o motivo é mais forte. Com `inject: [...]` as dependências
  // ficam escritas, e não deduzidas do `design:paramtypes` que o transform
  // emite. Esse detalhe já derrubou este repositório uma vez: 27 testes
  // verdes enquanto o servidor respondia 500 em toda requisição, porque o
  // runtime e os testes usavam transforms diferentes e a metadata não existia
  // em runtime — a injeção entregava `undefined` e ninguém via. Com a lista
  // explícita, a injeção não depende de metadata nenhuma.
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
      provide: ExamFieldsResolver,
      useFactory: (
        exams: ExamRepository,
        patients: PatientRepository,
        practitioners: PractitionerRepository,
      ) => new ExamFieldsResolver(exams, patients, practitioners),
      inject: [ExamRepository, PatientRepository, PractitionerRepository],
    },
    {
      provide: ExamResultFieldsResolver,
      useFactory: (practitioners: PractitionerRepository) =>
        new ExamResultFieldsResolver(practitioners),
      inject: [PractitionerRepository],
    },
  ],
})
export class AppModule {}
