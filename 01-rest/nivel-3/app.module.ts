import { Module } from '@nestjs/common'
import { ExamEventEmitter } from '@shared/events/exam-events'
import { ExamRepository, PatientRepository } from '@shared/repositories'
import { ExamsController } from './exams.controller'
import { PatientsController } from './patients.controller'

@Module({
  controllers: [ExamsController, PatientsController],
  // factory explícita em vez de `providers: [ExamRepository]`: funcionar sem
  // construtor é um acidente, não uma garantia. Também evita decorar a classe
  // com @Injectable(), o que acoplaria shared/ ao @nestjs/common — shared/
  // precisa ficar livre de framework porque gRPC, GraphQL e WebSocket também
  // vão consumi-la.
  //
  // O emissor entra aqui pela mesma razão e com o mesmo formato. Ele é um
  // singleton POR MÓDULO, como os repositórios: quem muda o estado e quem
  // ouve a mudança precisam estar no mesmo container para que o evento chegue
  // — é o que o gateway da Task 3 vai ter de observar quando montar o módulo
  // dele. A classe fica sem decorador nenhum; `shared/` continua livre de
  // framework.
  providers: [
    { provide: ExamRepository, useFactory: () => new ExamRepository() },
    { provide: PatientRepository, useFactory: () => new PatientRepository() },
    { provide: ExamEventEmitter, useFactory: () => new ExamEventEmitter() },
  ],
})
export class AppModule {}
