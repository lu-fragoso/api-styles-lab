import 'reflect-metadata'
import { NestFactory } from '@nestjs/core'
import { MicroserviceOptions, Transport } from '@nestjs/microservices'
import { join } from 'node:path'
import { AppModule } from './app.module'
import { LOADER_OPTIONS } from './loader-options'

async function bootstrap(): Promise<void> {
  const app = await NestFactory.createMicroservice<MicroserviceOptions>(AppModule, {
    transport: Transport.GRPC,
    options: {
      package: 'exams',
      protoPath: join(__dirname, 'exams.proto'),
      url: '0.0.0.0:3010',
      loader: LOADER_OPTIONS,
    },
  })
  await app.listen()
}

void bootstrap()
