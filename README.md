# API Styles Lab

[![CI](https://github.com/lu-fragoso/api-styles-lab/actions/workflows/ci.yml/badge.svg)](https://github.com/lu-fragoso/api-styles-lab/actions/workflows/ci.yml)

> O mesmo recurso exposto em quatro estilos de API, medido lado a lado.
> **Status:** REST implementado nos quatro níveis de Richardson. gRPC, GraphQL, WebSocket e benchmark pendentes.

## A decisão que este repositório investiga

Quando um sistema precisa expor dados para outro, a pergunta não é "REST ou GraphQL?". É **qual estilo cada fluxo pede**. Um fluxo de notificação em tempo real e um fluxo de sincronização cadastral têm exigências opostas, e tratar os dois com a mesma ferramenta é onde a maioria das integrações começa a apodrecer.

Este lab implementa o **mesmo recurso** quatro vezes, para que a comparação seja sobre o estilo e não sobre o domínio.

## O recurso: exame laboratorial

Escolhido porque cada estilo tem um fluxo em que genuinamente vence e outro em que sofre — o que torna a conclusão defensável em vez de arbitrária:

| Operação | Estilo que vence | Razão |
|---|---|---|
| Ler / listar exames | **REST** | Recurso identificável por URL; CRUD puro |
| Solicitar exame | **gRPC** | É um comando, não um recurso; contrato forte |
| Visão composta: exame + paciente + médico + 3 anteriores | **GraphQL** | REST exige ~6 idas e voltas; GraphQL resolve em uma |
| "Resultado ficou pronto" | **WebSocket** | O servidor empurra; o cliente não fica perguntando |

Um recurso só, quatro fluxos, quatro vencedores diferentes.

## O controle metodológico

**Os quatro estilos compartilham o mesmo domínio e o mesmo seed de dados**, em `shared/` — entidades, ciclo de vida e garantia de determinismo estão em [`docs/dominio.md`](docs/dominio.md).

Este é o ponto mais importante do repositório. Se cada implementação tiver sua própria camada de dados, o benchmark mede **a camada de dados** e não o estilo de API — e a conclusão vira ruído com aparência de rigor. Com o domínio fixo, a única variável é o transporte. É a diferença entre medição e alegação.

## As quatro alternativas

| Pasta | Estilo | Status | O que demonstra |
|---|---|---|---|
| `01-rest/` | REST sobre HTTP | **Implementado** | Os quatro níveis do **Modelo de Maturidade de Richardson** — do nível 0 (sem convenção de URL) ao nível 3 (HATEOAS), cada nível num subdiretório |
| `02-grpc/` | RPC | Pendente | Contrato em Protocol Buffers sobre HTTP/2 |
| `03-graphql/` | GraphQL | Pendente | Schema com tipos aninhados; o cliente define a forma da resposta |
| `04-websocket/` | WebSocket | Pendente | Canal full-duplex sobre uma única conexão TCP |

## Como a decisão será medida

Opinião sem número é slide. Este repositório mede:

| Cenário | O que expõe |
|---|---|
| **A** — ler 1 exame | Linha de base; overhead puro de cada protocolo |
| **B** — listar 50 exames | Tamanho de payload (JSON vs Protobuf) |
| **C** — visão composta | Número de idas e voltas. É aqui que REST sangra e GraphQL justifica sua existência |
| **D** — notificar resultado | Latência do evento: WebSocket vs polling REST |

Métricas: latência **p50 e p95**, bytes trafegados, número de round-trips, uso de CPU. Ferramenta: **k6**.

O cenário C é o que carrega o repositório — é onde a diferença deixa de ser percentual e vira ordem de grandeza.

Os resultados ficam versionados em `benchmark/`, com o script que os gerou — a primeira medição (bytes serializados, Protobuf contra JSON) está em [`benchmark/payload/`](benchmark/payload/README.md). Resultado sem script reproduzível não é medição, é alegação.

## A decisão registrada

O veredito fica em `docs/adr-001-escolha-de-estilo-de-api.md`, no formato ADR: contexto, opções consideradas, escolha, e **o que foi abandonado ao escolher**. Esta última parte é a que normalmente falta — e é a única que prova que houve trade-off e não preferência.

## Origem acadêmica

Módulo 2 — Arquitetura de Back End (Prof. Marco Mendes), **Unidade 3 — Estilo Arquitetural de APIs**.

Cobre: tipos de API, táticas de API (REST/RPC/WebSocket/GraphQL), regras comuns REST (verbos, nomenclatura, códigos de resposta, relacionamentos, operações não-CRUD), Modelo de Maturidade de Richardson, vantagens e desvantagens de gRPC e GraphQL.

## Relação com os outros repositórios

Este lab é a **fundação de evidência** do [`hospital-integration`](../hospital-integration). Lá, cada fluxo escolhe um estilo diferente de API — e a justificativa de cada escolha aponta para a medição feita aqui. Decisão rastreável entre repositórios é o objetivo.

## Roadmap

- [x] `shared/` — domínio do exame e seed de dados, usados pelos quatro estilos
- [x] `01-rest` — níveis 0 a 3 de Richardson
- [ ] `02-grpc` — contrato `.proto` e servidor
- [ ] `03-graphql` — schema e resolvers
- [ ] `04-websocket` — canal de eventos
- [ ] `benchmark/` — os 4 cenários em k6, com resultados versionados
- [ ] `docs/adr-001` — decisão final
- [x] `docker-compose.yml` — subir tudo com um comando

## Explicitamente fora de escopo

- **Persistência real** — repositório em memória. Banco adiciona variável sem adicionar argumento, e a demonstração de persistência fica no [`hospital-integration`](../hospital-integration).
- **Autenticação** — aqui só poluiria a medição com overhead idêntico nos quatro estilos. Também fica no `hospital-integration`.

## Stack

TypeScript · Node.js · NestJS · **Yarn 4**

## Como rodar

Requisitos: Node 24+, Yarn 4 (via corepack) e Docker.

```bash
yarn install
docker compose up --build
```

Os quatro níveis de maturidade REST sobem simultaneamente:

| Nível | Porta | Característica |
|---|---|---|
| 0 | 3000 | Endpoint único (`POST /api`); HTTP como túnel, a ação vai no body |
| 1 | 3001 | Recursos com URL própria (`/exams/list`, `/exams/get`); verbo único (POST) |
| 2 | 3002 | Verbos HTTP e códigos de status corretos (GET/POST/PUT/PATCH/DELETE) |
| 3 | 3003 | HATEOAS: cada exame expõe `_links` com as transições de estado disponíveis — e todo link anunciado resolve |

Para subir um nível só, sem Docker:

```bash
yarn start:rest:2   # nível 2 em http://localhost:3002
```

Comparação direta:

```bash
curl http://localhost:3002/exams/EXM-00001   # sem _links
curl http://localhost:3003/exams/EXM-00001   # com _links
```

No nível 3, o `_links` traz href, método e status alvo da próxima transição — o
cliente não precisa de documentação para dar o próximo passo, só seguir o link:

```bash
curl -X PATCH http://localhost:3003/exams/EXM-00001/status \
  -H 'Content-Type: application/json' -d '{"status":"collected"}'
# 200 - e os _links da resposta agora oferecem `analyze`, não mais `collect`

curl -X PATCH http://localhost:3003/exams/EXM-00001/status \
  -H 'Content-Type: application/json' -d '{"status":"completed"}'
# 400 - transição ilegal a partir de `collected`; a mensagem diz qual é a legal

curl http://localhost:3003/patients/PAT-0001   # o rel `patient` também resolve
```

Testes: `yarn test` (57 testes)
