import { Module } from '@nestjs/common'
import { ExamRepository } from '@shared/repositories'
import { ExamsController } from './exams.controller'

@Module({
  controllers: [ExamsController],
  // factory explícita em vez de `providers: [ExamRepository]`: funcionar sem
  // construtor é um acidente, não uma garantia. Também evita decorar a classe
  // com @Injectable(), o que acoplaria shared/ ao @nestjs/common — shared/
  // precisa ficar livre de framework porque gRPC, GraphQL e WebSocket também
  // vão consumi-la.
  providers: [{ provide: ExamRepository, useFactory: () => new ExamRepository() }],
})
export class AppModule {}
