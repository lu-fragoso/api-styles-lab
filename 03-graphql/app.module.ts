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
      // schema-first: o SDL do disco Ã© a fonte, e `typePaths` Ã© o que o lÃª.
      // Sem `definitions`, de propÃ³sito â€” `definitions` geraria tipos TS a
      // partir do SDL e eles colidiriam com os de `graphql-types.ts`, que sÃ£o
      // escritos Ã  mÃ£o justamente para espelhar `02-grpc/proto-types.ts`.
      //
      // ATENÃ‡ÃƒO: `join(__dirname, ...)` significa que `schema.graphql` Ã© lido
      // do disco quando o servidor SOBE, exatamente como o `loadSync` do
      // `.proto` faz no gRPC. Um empacotamento que nÃ£o copie `03-graphql/`
      // junto nÃ£o falha no build, falha no `listen` â€” foi o que custou caro
      // no plano anterior, e o `COPY 03-graphql` da Task 4 existe por isso.
      typePaths: [join(__dirname, 'schema.graphql')],

      // Sem isto, TODA resposta de erro carrega `extensions.stacktrace` com
      // caminhos absolutos da mÃ¡quina que rodou o servidor
      // (`C:\Users\...\exams.resolver.ts:23:10`) e os frames internos do
      // Apollo e do Nest. O default do Apollo 5 Ã© ligado fora de produÃ§Ã£o, o
      // que torna a forma do corpo de erro dependente de `NODE_ENV`.
      //
      // Desligado incondicionalmente, e nÃ£o por ambiente, por dois motivos: a
      // forma da resposta de erro Ã© parte do contrato que este repositÃ³rio
      // PUBLICA e demonstra no README â€” um corpo que muda de forma conforme
      // uma variÃ¡vel de ambiente Ã© um contrato pior â€”, e um repositÃ³rio de
      // portfÃ³lio nÃ£o deve devolver o caminho do home de quem o escreveu.
      //
      // O custo Ã© real e fica dito: ao depurar um resolver, a pilha deixa de
      // vir na resposta HTTP. `message` e `path` continuam, e sÃ£o o que
      // identifica o campo que falhou.
      includeStacktraceInErrorResponses: false,
    }),
  ],
  // FÃ¡brica explÃ­cita para TODO provider, inclusive os resolvers, em vez de
  // `providers: [ExamsResolver]`.
  //
  // Nos repositÃ³rios o motivo Ã© o de sempre: funcionar sem construtor Ã© um
  // acidente, nÃ£o uma garantia, e decorar a classe com @Injectable()
  // acoplaria `shared/` ao @nestjs/common â€” `shared/` precisa ficar livre de
  // framework porque os cinco pontos de entrada a consomem.
  //
  // Nos resolvers o motivo Ã© mais forte. Com `inject: [...]` as dependÃªncias
  // ficam escritas, e nÃ£o deduzidas do `design:paramtypes` que o transform
  // emite. Esse detalhe jÃ¡ derrubou este repositÃ³rio uma vez: 27 testes
  // verdes enquanto o servidor respondia 500 em toda requisiÃ§Ã£o, porque o
  // runtime e os testes usavam transforms diferentes e a metadata nÃ£o existia
  // em runtime â€” a injeÃ§Ã£o entregava `undefined` e ninguÃ©m via. Com a lista
  // explÃ­cita, a injeÃ§Ã£o nÃ£o depende de metadata nenhuma.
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
