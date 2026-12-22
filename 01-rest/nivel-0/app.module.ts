import { Module } from '@nestjs/common'
import { ExamRepository } from '@shared/repositories'
import { ExamsController } from './exams.controller'

@Module({
  controllers: [ExamsController],
  providers: [{ provide: ExamRepository, useFactory: () => new ExamRepository() }],
})
export class AppModule {}
