# API Styles Lab

[![CI](https://github.com/lu-fragoso/api-styles-lab/actions/workflows/ci.yml/badge.svg)](https://github.com/lu-fragoso/api-styles-lab/actions/workflows/ci.yml)

> O mesmo recurso exposto em quatro estilos de API, medido lado a lado.
> **Status:** REST implementado nos quatro níveis de Richardson, gRPC e GraphQL implementados, com duas medições versionadas — bytes de payload e idas e voltas da visão composta. WebSocket e o benchmark de latência em k6 pendentes.

## A decisão que este repositório investiga

Quando um sistema precisa expor dados para outro, a pergunta não é "REST ou GraphQL?". É **qual estilo cada fluxo pede**. Um fluxo de notificação em tempo real e um fluxo de sincronização cadastral têm exigências opostas, e tratar os dois com a mesma ferramenta é onde a maioria das integrações começa a apodrecer.

Este lab implementa o **mesmo recurso** quatro vezes, para que a comparação seja sobre o estilo e não sobre o domínio.

## O recurso: exame laboratorial

Escolhido porque cada estilo tem um fluxo em que genuinamente vence e outro em que sofre — o que torna a conclusão defensável em vez de arbitrária:

| Operação | Estilo que vence | Razão |
|---|---|---|
| Ler / listar exames | **REST** | Recurso identificável por URL; CRUD puro |
| Solicitar exame | **gRPC** | É um comando, não um recurso; contrato forte |
| Visão composta: exame + paciente + médico + 3 anteriores | **GraphQL** | REST nível 2 exige **5** idas e voltas — medido, não estimado; GraphQL resolve em uma |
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
| `03-graphql/` | GraphQL | **Implementado** | Contrato schema-first em SDL (`03-graphql/schema.graphql`) servido na porta 3020 — o cliente define a forma da resposta e a visão composta inteira cabe numa requisição. É também onde o **N+1** aparece, medido com e sem DataLoader |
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

O cenário C é o que carrega o repositório. **Medido, ele não virou ordem de grandeza:** 5 requisições contra 1 e 6,1× em bytes — e o fator de bytes cai para quase nada quando os vieses saem (ver "Segundo número"). A frase que estava aqui antes prometia uma ordem de grandeza; a medição não entregou, e o texto segue o número.

Os resultados ficam versionados em `benchmark/`, com o script que os gerou. Duas medições já estão publicadas: a primeira (bytes serializados, Protobuf contra JSON) em [`benchmark/payload/`](benchmark/payload/README.md) e a segunda (idas e voltas do cenário C, REST contra GraphQL, com o N+1 que o GraphQL cobra em troca) em [`benchmark/roundtrips/`](benchmark/roundtrips/README.md). Resultado sem script reproduzível não é medição, é alegação.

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

### Segundo número

A segunda medição versionada: quantas requisições a visão composta do cenário
C custa em cada estilo, e o que o GraphQL cobra em troca. Até esta medição
existir, a tabela lá em cima dizia "REST exige **~6** idas e voltas" — uma
estimativa publicada antes de o GraphQL existir neste repositório. O número
medido é **5**, e é por isso que a tabela mudou.

**A conclusão, em três linhas:** o REST nível 2 precisa de **5 requisições**
onde o GraphQL precisa de **1**, e devolve **3.042 bytes** contra **500** —
razão **0,1644**, ou **6,1× mais bytes**. Mas **1.787 daqueles 3.042 bytes —
59%** — existem porque o nível 2 não tem parâmetro de ordenação, não porque
são REST: descontados os dois vieses, o REST entregaria **485 bytes** contra
os **500** do GraphQL. O custo que corre no sentido contrário é o **N+1**:
uma listagem de 50 exames pedindo o paciente de cada um custa **51 chamadas**
ao repositório, **2** com um DataLoader por requisição.

| Visão composta | REST nível 2 | GraphQL |
|---|---|---|
| Requisições | **5** | **1** |
| Bytes de resposta | **3.042** | **500** |

As 5 não foram lidas do código nem estimadas: são o comprimento da lista de
requisições de fato executadas contra servidores de verdade, e o
`results.json` guarda a lista inteira com os bytes de cada uma. Os dois lados
derivam do **mesmo id de exame** e as duas respostas são comparadas campo a
campo antes de qualquer número ser publicado — se os dois enxergassem
históricos diferentes, a medição lança em vez de publicar.

O resto desta seção são as ressalvas que sustentam aqueles números. Como na
primeira medição, elas vêm depois da conclusão de propósito, e nenhuma delas
é opcional.

**A maior delas desmonta a maior parte da vantagem de bytes, e não é sobre
REST.** O nível 2 não consegue expressar "os 3 exames mais recentes deste
paciente" — ele não tem parâmetro de ordenação. Então o cliente busca o
histórico inteiro do paciente (**10 exames para usar 3**, 6 de desperdício) e
ordena localmente, duplicando no cliente uma regra que é do servidor. Isso
sozinho responde por **1.787 bytes**. O over-fetching — campos que o cliente
não pediu —, medido sobre a linha de base já corrigida do primeiro viés,
responde por outros **770**. O que sobra é uma resposta REST de **485 bytes**
com só os campos pedidos e só os 3 exames, contra **500** do GraphQL. Os dois
não carregam exatamente os mesmos campos: o chão de 485 mantém `patientId`,
`requesterCrm` e `result.reportedBy`, que no REST são o mecanismo da
travessia e não campo supérfluo, enquanto o GraphQL não gasta byte nenhum com
eles. Tirá-los empurraria o chão para baixo de 485 — ou seja, a ressalva está
declarada no sentido conservador, contra o próprio REST. Os
6,1× são reais como custo que o cliente paga hoje, e **não** são uma
propriedade do estilo REST.

O caminho óbvio para evitar o histórico inteiro, `?limit=4`, foi **executado**
e descartado com os ids gravados: ele devolve os quatro exames mais
**antigos**, porque o repositório corta em ordem de inserção. Medi-lo contra
os três mais recentes do GraphQL compararia dados diferentes e creditaria ao
protocolo uma diferença que é de ordenação.

**No sentido contrário correm três vieses, não um**, e juntos eles explicam
quase todo o que sobrou daqueles 15 bytes de diferença:

| Viés contra o GraphQL | Bytes |
|---|---|
| `result.values` como lista de pares `{key, value}` em vez de mapa | **16** |
| O envelope `{"data": … }` que o REST não paga | **9** |
| O `\n` final que o Apollo escreve no corpo | **1** |

O primeiro é o preço da decisão de modelagem registrada no `schema.graphql` —
um escalar JSON customizado seria mais barato e abriria um buraco no sistema
de tipos. Os outros dois são do protocolo, não da modelagem.

Isso muda a leitura do resultado final. Os **485 contra 500** viram **15
bytes** de diferença, dos quais **10 são envelope e quebra de linha**:
descontados, o corpo que o GraphQL de fato carrega são **490 bytes** contra
os 485 do REST — **cinco bytes**. A granularidade aqui é essa mesmo, e por
isso os três números estão no `results.json`
(`pairListOverheadBytes`, `graphqlEnvelopeBytes`,
`graphqlTrailingNewlineBytes`): num comparativo deste tamanho, um byte não
atribuído é um byte atribuído errado.

**O que o GraphQL cobra em troca é o N+1.** A travessia `Exam.patient` roda
uma vez por exame da resposta, não uma vez por requisição:

| `{ exams(limit: 50) { id patient { name } } }` | Chamadas ao repositório | Linhas lidas |
|---|---|---|
| Sem DataLoader | **51** (1 + 50) | 100 |
| Com DataLoader | **2** | 70 |

São 50 chamadas para **20 pacientes distintos** — a travessia não sabe que já
viu aquele paciente. O ganho de rede vem do estilo; o conserto do servidor
não vem junto, é uma camada explícita de batching que alguém precisa
escrever. Tanto que o servidor publicado na 3020 roda **sem** ela de
propósito: `03-graphql/loaders.ts` existe, é medido, e a decisão de qual dos
dois servir fica tomada à vista em vez de escondida.

**E a ressalva que contraria a conclusão fácil:** na visão composta, o
DataLoader derruba as chamadas de **5 para 4** e **sobe as linhas lidas de 14
para 226**. A decomposição importa, porque as duas causas são diferentes:

| Leitura | Sem loader | Com loader |
|---|---|---|
| `ExamRepository.get` do exame alvo | 1 linha | 1 linha |
| Médicos (2 `get` → 1 `list`) | 2 linhas | **5 linhas** |
| Paciente (1 `get` → 1 `list`) | 1 linha | **20 linhas** |
| Histórico (`list` com filtro → `list` sem filtro) | 10 linhas | **200 linhas** |
| | 5 chamadas / 14 | 4 chamadas / 226 |

Só o par de médicos é o caso clássico: duas leituras viram uma, e é a única
chamada economizada — lendo 5 linhas para usar 2, porque não há busca em lote
por ids e `list()` varre tudo. Num repositório SQL seria `WHERE crm IN (...)`
e o custo não existiria.

**Mas 190 das 212 linhas extras — 90% — vêm do histórico**, e ali não há
chamada economizada nenhuma: é uma `list()` antes e depois. O que muda é que
o loader perde o filtro, porque agrupar por paciente em lote exige ler todos
os exames. Isso **não** é limitação da persistência: `list({ patientId })`
existe e leria 10. É o custo de agrupar um lote de **uma chave só** — e a
visão composta nunca pede mais que uma.

O código fica como está, e de propósito: ler tudo e agrupar é a estratégia
certa quando o lote tem muitas chaves, e trocá-la por um limiar faria a
medição falar do meu limiar em vez de falar de batching. O achado publicável
é outro, e é mais útil: **batching tem ponto de equilíbrio**, aqui perto de 20
chaves, e a visão composta fica muito abaixo dele.

Reproduzir: `yarn benchmark:roundtrips` — o CI roda este comando e falha se o
`results.json` versionado ficar desatualizado, como já faz com o da primeira
medição. Método, escopo do que não está medido — **"ida e volta" aqui é
contagem, não tempo** (repositórios em memória, servidores em processo,
nenhum RTT), e **os bytes são só corpo de resposta, sem cabeçalho HTTP de
nenhum dos dois lados**, o que corre a favor do REST: cinco pares de
cabeçalhos contra um não entram na conta — e cada ressalva acima, uma a uma,
em
[`benchmark/roundtrips/README.md`](benchmark/roundtrips/README.md).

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
- [x] `03-graphql` — schema SDL, resolvers e DataLoader, servindo na 3020
- [x] `benchmark/roundtrips` — a segunda medição: idas e voltas do cenário C e o N+1, versionada
- [ ] `04-websocket` — canal de eventos
- [ ] `benchmark/` — os 4 cenários em k6, com resultados versionados
- [ ] `docs/adr-001` — decisão final
- [x] `docker-compose.yml` — subir tudo com um comando, seis serviços (quatro REST + gRPC + GraphQL)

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

Sobem **seis** serviços simultaneamente — os quatro níveis de maturidade
REST, o gRPC e o GraphQL:

| Serviço | Porta | Característica |
|---|---|---|
| REST nível 0 | 3000 | Endpoint único (`POST /api`); HTTP como túnel, a ação vai no body |
| REST nível 1 | 3001 | Recursos com URL própria (`/exams/list`, `/exams/get`); verbo único (POST) |
| REST nível 2 | 3002 | Verbos HTTP e códigos de status corretos (GET/POST/PUT/PATCH/DELETE) |
| REST nível 3 | 3003 | HATEOAS: cada exame expõe `_links` com as transições de estado disponíveis — e todo link anunciado resolve |
| gRPC | 3010 | Contrato Protocol Buffers (`02-grpc/exams.proto`); três métodos — `GetExam`, `ListExams`, `RequestExam` |
| GraphQL | 3020 | Contrato SDL (`03-graphql/schema.graphql`); endpoint único `POST /graphql`, e a forma da resposta é do cliente |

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

O GraphQL sobe junto na 3020, num endpoint único — `POST /graphql`, sem URL
por recurso e com um verbo só. A query abaixo é a visão composta inteira do
cenário C: o exame, o paciente, quem pediu, quem laudou e os três exames
anteriores do mesmo paciente. É a requisição que o benchmark conta como 1
contra as 5 do REST:

```bash
yarn start:graphql   # http://localhost:3020/graphql, sem Docker

curl -s -X POST http://localhost:3020/graphql \
  -H 'Content-Type: application/json' \
  -d '{"query":"{ exam(id: \"EXM-00184\") { id status result { values { key value } notes reportedBy { crm name } } patient { id name insurance } requester { crm name } previousExams(limit: 3) { id requestedAt } } }"}'
```

A resposta — formatada aqui para leitura; no fio ela vem numa linha só, e são
exatamente os **500 bytes** que a medição conta:

```json
{
  "data": {
    "exam": {
      "id": "EXM-00184",
      "status": "COMPLETED",
      "result": {
        "values": [{ "key": "tsh", "value": 4 }],
        "notes": null,
        "reportedBy": { "crm": "CRM-10000", "name": "Practitioner 1" }
      },
      "patient": {
        "id": "PAT-0004",
        "name": "Patient 4",
        "insurance": "SulAmerica"
      },
      "requester": { "crm": "CRM-10003", "name": "Practitioner 4" },
      "previousExams": [
        { "id": "EXM-00164", "requestedAt": "2026-06-13T00:00:00.000Z" },
        { "id": "EXM-00144", "requestedAt": "2026-05-24T00:00:00.000Z" },
        { "id": "EXM-00124", "requestedAt": "2026-05-04T00:00:00.000Z" }
      ]
    }
  }
}
```

Repare no que **não** está ali, como no gRPC acima — mas por outro motivo:
não há `patientId` nem `requesterCrm`. Eles não existem no schema. Num grafo
o que existe é a aresta, e quem quer o id pede `patient { id }` — foi o que
esta query fez. Repare também em `values`: é uma lista de pares `{key,
value}` e não um mapa, porque GraphQL não tem `map<string, double>` — a
escolha e os 16 bytes que ela custa estão em
[`docs/dominio.md`](docs/dominio.md).

E repare no que está **em volta**: `"data"`. Em GraphQL o código de status
HTTP deixa de ser o canal de erro — um erro de regra de negócio volta com
**HTTP 200** e um array `errors` no corpo. O contraste medido com o `400` do
REST e o `INVALID_ARGUMENT` do gRPC está em
[`docs/dominio.md`](docs/dominio.md), na seção "O contrato GraphQL".

Testes: `yarn test` (154 testes)
