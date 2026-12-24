import { Module } from '@nestjs/common'
import { ExamEventEmitter } from '@shared/events/exam-events'
import { ExamRepository, PatientRepository } from '@shared/repositories'
import { ExamsController } from '../01-rest/nivel-3/exams.controller'
import { PatientsController } from '../01-rest/nivel-3/patients.controller'
import { EventsGateway } from './events.gateway'

// POR QUE O CONTROLLER DO NÍVEL 3 ESTÁ REGISTRADO AQUI
//
// O `ExamEventEmitter` é singleton POR MÓDULO, como os repositórios. Quem
// publica e quem assina precisam estar no MESMO container, ou o gateway
// assina um emissor em que ninguém publica — e o pior dessa falha é que ela
// é silenciosa: o servidor sobe, o cliente conecta, recebe `subscribed`, e
// simplesmente nunca recebe evento nenhum. Um teste de "nada chegou" passa
// com ela.
//
// `imports: [AppModule do nível 3]` NÃO resolve: um provider só atravessa a
// fronteira do módulo se o módulo dono o EXPORTAR, e o do nível 3 não exporta
// nada. O gateway continuaria com um segundo emissor, vazio.
//
// Então a composição é feita aqui: o controller que muda o status e o gateway
// que empurra a mudança, declarados no mesmo módulo, sobre a mesma instância
// de `ExamEventEmitter` e o mesmo `ExamRepository`.
//
// A direção da dependência é 04-websocket -> 01-rest, e nunca o contrário —
// que é o que o emissor em `shared/` existe para garantir. O nível 3 continua
// sem saber que WebSocket existe: ele publica em `shared/events` e pronto.
// Compor pontos de entrada é o trabalho de um módulo; se o nível 3 tivesse de
// importar `04-websocket/` para avisar que algo mudou, aí sim um estilo de
// API dependeria de outro.
//
// Consequências a ter em mente:
//   1. A porta 3030 serve as DUAS coisas: o WebSocket em `/events` e a
//      superfície REST do nível 3 que produz os eventos. É o que permite
//      verificar o caminho inteiro num processo só — e o que vai permitir à
//      medição da Task 4 fazer polling e push contra a MESMA sequência de
//      transições, sem precisar de dois servidores conversando.
//   2. O `PatientsController` vem junto, e não por simetria: sem ele o link
//      `patient` que o HATEOAS anuncia responderia 404 nesta porta. O README
//      afirma do nível 3 que "todo link anunciado resolve", e essa afirmação
//      não pode valer só na 3003 — anunciar uma affordance que o servidor
//      recusa é o defeito que uma revisão anterior já encontrou neste
//      repositório, quando três dos links do nível 3 não resolviam.
//   3. O repositório é outra instância da do nível 3 na 3003. São processos
//      diferentes, cada um com o seu seed determinístico; nenhum estado
//      atravessa de um para o outro, aqui como nos outros três estilos.
@Module({
  controllers: [ExamsController, PatientsController],
  providers: [
    // Fábrica explícita, como nos outros três pontos de entrada: funcionar
    // sem construtor é um acidente, não uma garantia, e decorar a classe com
    // @Injectable() acoplaria `shared/` ao @nestjs/common.
    { provide: ExamRepository, useFactory: () => new ExamRepository() },
    { provide: PatientRepository, useFactory: () => new PatientRepository() },
    { provide: ExamEventEmitter, useFactory: () => new ExamEventEmitter() },

    // A exceção, e a única: por fábrica, o Nest não descobre o gateway (o
    // `metatype` vira a função de fábrica) e o upgrade devolve 404. Ver o
    // comentário no topo de `events.gateway.ts`.
    EventsGateway,
  ],
})
export class AppModule {}
