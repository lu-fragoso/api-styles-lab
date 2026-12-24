import 'reflect-metadata'
import { NestFactory } from '@nestjs/core'
import { WsAdapter } from '@nestjs/platform-ws'
import { AppModule } from './app.module'

// Um servidor HTTP comum com um upgrade em `/events`: o WebSocket não tem
// servidor próprio, ele sobe no mesmo HTTP. A porta 3030 fecha o mapa do
// repositório — REST em 3000-3003, gRPC em 3010, GraphQL em 3020 — e os
// testes sobem na 3130 para nunca disputar esta.
//
// `useWebSocketAdapter` ANTES do `listen`, e não é detalhe: o adapter padrão
// do Nest é o do socket.io, que não fala o protocolo de um cliente `ws`. Sem
// esta linha o `yarn build` passa, o servidor sobe, e o upgrade em `/events`
// é que falha — a classe de defeito que este repositório já pagou caro para
// aprender a não aceitar.
async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule)
  app.useWebSocketAdapter(new WsAdapter(app))
  await app.listen(3030)
}

void bootstrap()
