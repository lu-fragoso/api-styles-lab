# API Styles Lab

> O mesmo recurso exposto em quatro estilos de API, medido lado a lado.
> **Status:** planejamento — ainda sem implementação.

## A decisão que este repositório investiga

Quando um sistema precisa expor dados para outro, a pergunta não é "REST ou GraphQL?". É **qual estilo cada fluxo pede**. Um fluxo de notificação em tempo real e um fluxo de sincronização cadastral têm exigências opostas, e tratar os dois com a mesma ferramenta é onde a maioria das integrações começa a apodrecer.

Este lab implementa o **mesmo recurso** quatro vezes, para que a comparação seja sobre o estilo e não sobre o domínio.

## Alternativas implementadas

| Pasta | Estilo | O que demonstra |
|---|---|---|
| `01-rest/` | REST sobre HTTP | Os quatro níveis do **Modelo de Maturidade de Richardson** — do nível 0 (sem convenção de URL) ao nível 3 (HATEOAS), cada nível num subdiretório |
| `02-grpc/` | RPC | Contrato em Protocol Buffers sobre HTTP/2 |
| `03-graphql/` | GraphQL | Schema com tipos aninhados; o cliente define a forma da resposta |
| `04-websocket/` | WebSocket | Canal full-duplex sobre uma única conexão TCP |

## Como a decisão será medida

Opinião sem número é slide. Este repositório mede:

- **Latência** — p50 e p95 sob carga, por estilo
- **Tamanho do payload** — bytes trafegados para a mesma informação útil
- **Número de requisições** para montar uma visão composta (é aqui que GraphQL costuma ganhar e REST costuma sangrar)
- **Custo de evoluir** — adicionar um campo novo quebra clientes existentes? Quantos arquivos mudam?

Os resultados ficam versionados em `benchmark/`, com o script que os gerou. Resultado sem script reproduzível não é medição, é alegação.

## A decisão registrada

O veredito fica em `docs/adr-001-escolha-de-estilo-de-api.md`, no formato ADR: contexto, opções consideradas, escolha, e **o que foi abandonado ao escolher**. Esta última parte é a que normalmente falta — e é a única que prova que houve trade-off e não preferência.

## Origem acadêmica

Módulo 2 — Arquitetura de Back End (Prof. Marco Mendes), **Unidade 3 — Estilo Arquitetural de APIs**.

Cobre: tipos de API, táticas de API (REST/RPC/WebSocket/GraphQL), regras comuns REST (verbos, nomenclatura, códigos de resposta, relacionamentos, operações não-CRUD), Modelo de Maturidade de Richardson, vantagens e desvantagens de gRPC e GraphQL.

## Relação com os outros repositórios

Este lab é a **fundação de evidência** do [`hospital-integration`](../hospital-integration). Lá, cada fluxo escolhe um estilo diferente de API — e a justificativa de cada escolha aponta para a medição feita aqui. Decisão rastreável entre repositórios é o objetivo.

## Roadmap

- [ ] Definir o recurso de domínio único usado pelos quatro estilos
- [ ] `01-rest` — níveis 0 a 3 de Richardson
- [ ] `02-grpc` — contrato `.proto` e servidor
- [ ] `03-graphql` — schema e resolvers
- [ ] `04-websocket` — canal de eventos
- [ ] `benchmark/` — script de carga e resultados versionados
- [ ] `docs/adr-001` — decisão final
- [ ] `docker-compose.yml` — subir tudo com um comando

## Stack

TypeScript · Node.js · NestJS

## Como rodar

Ainda não aplicável — o repositório está na fase de definição de escopo.
