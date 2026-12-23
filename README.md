# API Styles Lab

[![CI](https://github.com/lu-fragoso/api-styles-lab/actions/workflows/ci.yml/badge.svg)](https://github.com/lu-fragoso/api-styles-lab/actions/workflows/ci.yml)

> O mesmo recurso exposto em quatro estilos de API, medido lado a lado.
> **Status:** REST implementado nos quatro níveis de Richardson; gRPC implementado, com a primeira medição de payload versionada. GraphQL, WebSocket e o benchmark de latência em k6 pendentes.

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
| `02-grpc/` | RPC | **Implementado** | Contrato em Protocol Buffers sobre HTTP/2 — mesmo domínio e repositório dos quatro níveis REST, servido na porta 3010 |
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

### Primeiro número

A primeira medição versionada do repositório: bytes serializados, Protobuf
contra JSON, nos mesmos exames do seed.

**A conclusão, em três linhas:** sem compressão, o Protobuf é **2,57× menor**
que o JSON do nível 2 ao listar 50 exames. Ligando gzip nos dois lados, a
vantagem cai para **~1,22×**. E **1.384 dos 6.252 bytes** de diferença —
cerca de **22%** — não são mérito do protocolo: vêm de um hábito do lado
REST que qualquer API JSON abandona numa linha.

| Cenário | JSON (REST) | Protobuf (gRPC) | Razão |
|---|---|---|---|
| A — 1 exame | 184 B | 62 B | 0,337 |
| B — 50 exames | 10.236 B | 3.984 B | 0,3892 |

Os dois lados contam **só o payload serializado** — sem o frame de 5 bytes do
gRPC, sem HPACK, sem cabeçalho HTTP de nenhum dos dois. É simétrico, mas
"bytes de payload" e "bytes transmitidos" não são a mesma pergunta.

O resto desta seção são as ressalvas que sustentam aqueles três números.
Elas vêm depois da conclusão de propósito — nenhuma delas é opcional, e são
elas que separam uma medição de um slide.

Sob gzip a margem encolhe bastante: no cenário B, a razão sobe de 0,3892
para **0,8229** — a vantagem bruta de 2,57× cai para ~1,22× depois que a
compressão genérica já resolve boa parte da mesma redundância (nomes de
campo repetidos) que o Protobuf também ataca. No cenário A o protobuf chega
a *crescer* sob gzip (62 → 74 bytes): no payload pequeno, o overhead fixo
do formato gzip supera o ganho de compressão. **Ressalva sobre esse 0,8229
especificamente:** o seed é sintético e repetitivo (20 ids de paciente, 5
CRMs, 5 tipos e 4 status reciclados a cada poucos exames), o que
deixa o JSON do cenário B artificialmente compressível — o número é um
**teto otimista** para o quanto o gzip ajudaria um JSON de produção, não
uma previsão. A *direção* do achado (gzip encolhe muito a margem) é
robusta; a *magnitude exata* não é.

A tabela soma 50 mensagens `Exam` isoladas. O envelope real que o serviço
devolve (`ListExamsResponse`, com o campo `total`) pesa **4.091 bytes** —
razão **0,3997** contra o mesmo REST — porque cada item embutido paga um
tag+length que o `Exam` isolado, como mensagem de topo, não paga. É um
deslocamento pequeno: a razão sobe **~2,7%** (de 0,3892 para 0,3997).

**A maior das ressalvas é outra, e não é estrutural.** O JSON do nível 2
emite `"completedAt":null,"result":null` sempre que o exame não está
completo; o `optional` do proto3 omite o campo de graça quando ele não está
presente. Removendo os nulos do lado JSON (recursivamente, inclusive os
aninhados dentro de `result`), a razão do cenário B sobe de 0,3892 para
**0,4501**. São **1.384 bytes** dos **6.252** que separam os dois lados no
cenário B — **22,1%** da diferença inteira. (Em deslocamento relativo da
razão isso dá **15,6%**, quase seis vezes os ~2,7% que o envelope causou
acima: 0,0609 de ponto de razão contra 0,0105. São duas formas de medir a
mesma coisa; a de bytes é a que responde "quanto da vantagem não é do
protocolo", e é por isso que ela vai no resumo lá em cima.) O mecanismo
importa: emitir `null` explícito para um
campo ausente é uma escolha de implementação do nível 2, não uma exigência
do JSON como formato — qualquer serialização REST pode parar de fazer isso
numa linha
(omitindo a chave em vez de emitir `null`). Então essa fatia da vantagem do
Protobuf **não vem de schema compartilhado** como o resto — vem de um
hábito do lado REST que é trivialmente evitável, e que inflaria a
comparação se fosse atribuído ao protocolo.

Medido à parte, e onde a vantagem do Protobuf mais desaba: o
`map<string, double>` de `result.values`. Chave de mapa é dado, não schema —
`"hemoglobin"`, `"fasting"` trafegam por extenso nos dois lados. Esvaziando o
map de `EXM-00004` e deixando todo o resto idêntico, a razão vai de **0,4122**
para **0,4643**; a série sobre exames reais do seed sobe monotonicamente com
a cardinalidade (1 chave 0,4643 → 2 chaves 0,5140 → 3 chaves 0,5336). O
recorte precisa ser esse: comparar um exame sem `result` com um completo
mexe em quatro variáveis ao mesmo tempo e creditaria ao map o efeito das
outras três.

Também medido à parte: o HATEOAS do nível 3 (REST) custa, sobre os 200
exames do seed, entre **42,4% e 127,8%** de overhead de payload sobre o
nível 2. A distribuição é **bimodal**, não uma faixa contínua: os 50 exames
`completed` custam de 42,4% a 50,8% (corpo maior, menos links), os outros 150
custam de 119,4% a 127,8%, e **não existe um único exame entre os dois
grupos**. A média de 103,8% cai no vazio entre eles e não descreve exame
nenhum; a mediana é 121,5%. É exatamente por isso que a medição é uma
distribuição sobre 200 exames e nunca um número só — qualquer amostra única
cairia num dos modos e esconderia o outro.

Reproduzir: `yarn benchmark:payload` — o CI roda este comando e falha se o
`results.json` versionado ficar desatualizado. Método completo, escopo do
que não está medido e cada ressalva acima, uma a uma, em
[`benchmark/payload/README.md`](benchmark/payload/README.md).

## A decisão registrada

O veredito **ficará** em `docs/adr-001-escolha-de-estilo-de-api.md` (ainda não escrito — ver o roadmap), no formato ADR: contexto, opções consideradas, escolha, e **o que foi abandonado ao escolher**. Esta última parte é a que normalmente falta — e é a única que prova que houve trade-off e não preferência. Ele vem depois do benchmark de latência, porque metade do argumento depende daqueles números.

## Origem acadêmica

Módulo 2 — Arquitetura de Back End (Prof. Marco Mendes), **Unidade 3 — Estilo Arquitetural de APIs**.

Cobre: tipos de API, táticas de API (REST/RPC/WebSocket/GraphQL), regras comuns REST (verbos, nomenclatura, códigos de resposta, relacionamentos, operações não-CRUD), Modelo de Maturidade de Richardson, vantagens e desvantagens de gRPC e GraphQL.

## Relação com os outros repositórios

Este lab é a **fundação de evidência** do [`hospital-integration`](../hospital-integration). Lá, cada fluxo escolhe um estilo diferente de API — e a justificativa de cada escolha aponta para a medição feita aqui. Decisão rastreável entre repositórios é o objetivo.

## Roadmap

- [x] `shared/` — domínio do exame e seed de dados, usados pelos quatro estilos
- [x] `01-rest` — níveis 0 a 3 de Richardson
- [x] `02-grpc` — contrato `.proto` e servidor, com a primeira medição (payload) versionada
- [ ] `03-graphql` — schema e resolvers
- [ ] `04-websocket` — canal de eventos
- [ ] `benchmark/` — os 4 cenários em k6, com resultados versionados
- [ ] `docs/adr-001` — decisão final
- [x] `docker-compose.yml` — subir tudo com um comando, cinco serviços (quatro REST + gRPC)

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

Sobem cinco serviços simultaneamente — os quatro níveis de maturidade REST
e o gRPC:

| Nível | Porta | Característica |
|---|---|---|
| 0 | 3000 | Endpoint único (`POST /api`); HTTP como túnel, a ação vai no body |
| 1 | 3001 | Recursos com URL própria (`/exams/list`, `/exams/get`); verbo único (POST) |
| 2 | 3002 | Verbos HTTP e códigos de status corretos (GET/POST/PUT/PATCH/DELETE) |
| 3 | 3003 | HATEOAS: cada exame expõe `_links` com as transições de estado disponíveis — e todo link anunciado resolve |
| gRPC | 3010 | Contrato Protocol Buffers (`02-grpc/exams.proto`); três métodos — `GetExam`, `ListExams`, `RequestExam` |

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

O gRPC sobe junto no `docker compose up`, na porta 3010. Sem HTTP nem `curl` —
o contrato é Protobuf sobre HTTP/2 —, então a chamada usa o cliente do
próprio repositório (`02-grpc/grpc-client.ts`):

```bash
yarn start:grpc   # servidor gRPC em 0.0.0.0:3010, sem Docker

node --enable-source-maps -r ./tools/swc-register.cjs -r tsconfig-paths/register -e "
  const { createExamsClient } = require('./02-grpc/grpc-client')
  const client = createExamsClient('localhost:3010')
  client.getExam({ id: 'EXM-00001' }).then((exam) => {
    console.log(exam)
    client.close()
  })
"
```

A resposta:

```js
{
  id: 'EXM-00001',
  patientId: 'PAT-0001',
  requesterCrm: 'CRM-10000',
  type: 'EXAM_TYPE_BLOOD_COUNT',
  status: 'EXAM_STATUS_REQUESTED',
  requestedAt: '2026-01-01T00:00:00.000Z'
}
```

Repare no que **não** está ali: `completedAt` e `result` sumiram em vez de
virarem `null`. São `optional` no `.proto`, e um campo ausente não custa byte
nenhum. É essa a assimetria que responde por ~22% da diferença medida
acima — e o mesmo `GET /exams/EXM-00001` no nível 2 do REST devolve
`"completedAt":null,"result":null` por extenso.

Testes: `yarn test` (97 testes)
