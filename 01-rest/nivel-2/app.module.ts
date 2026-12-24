import { Module } from '@nestjs/common'
import { ExamRepository, PatientRepository, PractitionerRepository } from '@shared/repositories'
import { ExamsController } from './exams.controller'
import { PatientsController, PractitionersController } from './people.controller'

@Module({
  controllers: [ExamsController, PatientsController, PractitionersController],
  // factory explícita em vez de `providers: [ExamRepository]`: funcionar sem
  // construtor é um acidente, não uma garantia. Também evita decorar a classe
  // com @Injectable(), o que acoplaria shared/ ao @nestjs/common — shared/
  // precisa ficar livre de framework porque gRPC, GraphQL e WebSocket também
  // vão consumi-la.
  providers: [
    { provide: ExamRepository, useFactory: () => new ExamRepository() },
    { provide: PatientRepository, useFactory: () => new PatientRepository() },
    { provide: PractitionerRepository, useFactory: () => new PractitionerRepository() },
  ],
})
export class AppModule {}
