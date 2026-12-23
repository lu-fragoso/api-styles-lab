import 'reflect-metadata'
import { NestFactory } from '@nestjs/core'
import { AppModule } from './app.module'

// Um servidor HTTP comum, não um microsserviço: GraphQL é um único endpoint
// `POST /graphql` sobre o mesmo Express dos níveis REST. A porta 3020 segue o
// mapa do repositório — REST em 3000-3003, gRPC em 3010, WebSocket reservará
// a 3030 — e os testes sobem na 3120 para nunca disputar esta.
async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule)
  await app.listen(3020)
}

void bootstrap()
