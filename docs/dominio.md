# O domínio: exame laboratorial

Recurso único compartilhado pelas quatro implementações de API, para que
a comparação seja sobre o estilo de transporte e não sobre o domínio.

## Entidades

| Entidade | Identificador | Campos |
|---|---|---|
| `Exam` | `EXM-00001` | id, patientId, requesterCrm, type, status, requestedAt, completedAt, result |
| `Patient` | `PAT-0001` | id, name, birthDate, sex, insurance |
| `Practitioner` | `CRM-10000` | crm, name, specialty |

`type` é um dos cinco valores de `EXAM_TYPES` (`blood_count`, `glucose`,
`cholesterol`, `tsh`, `creatinine`). `result`, quando presente, traz
`values` (par chave/valor numérico, específico do `type`), `notes` e
`reportedBy` (o CRM de quem laudou).

## Ciclo de vida do exame

`requested` → `collected` → `in_analysis` → `completed`

A ordem está declarada uma única vez, em `shared/domain/exam.ts`
(`EXAM_STATUSES`). Dali saem:

- **o seed** (`shared/seed/seed.ts`), que distribui os quatro status em
  ciclo pelos 200 exames;
- **a validação dos níveis 2 e 3 de REST**, que leem o array em runtime
  para rejeitar um status inexistente com `400`;
- **a tabela de transições do nível 3** (`01-rest/nivel-3/hateoas.ts`),
  que é um `Record<Exam['status'], …>` — chaveada pelo *tipo*, não por
  uma lista própria de strings, então acrescentar um status ao domínio
  quebra a compilação até que o novo ramo exista.

Os níveis 0 e 1 não validam status, e isso é a especificação deles, não
um esquecimento: o contraste didático entre os quatro níveis depende de
eles serem primitivos.

No seed, somente exames `completed` têm `result` e `completedAt`
preenchidos. As escritas dos níveis 2 e 3 mexem apenas no `status` — um
exame levado a `completed` por `PATCH` continua sem laudo, porque laudar
é um fluxo que este lab não precisa modelar para comparar transportes.

## Volume do seed

5 practitioners · 20 patients · 200 exames, dos quais 50 concluídos (1 a
cada 4, pelo ciclo acima). Cada paciente tem exatamente 10 exames.

## Determinismo

Todos os valores derivam do índice do registro. Não há `Math.random()`
nem leitura de relógio. Duas execuções produzem bytes idênticos — sem
isso, o benchmark compararia estados diferentes a cada rodada.

A garantia está testada por asserção literal, e não por comparação entre
duas chamadas: comparar `generateExams()` com `generateExams()` passaria
igual se as datas viessem do relógio, porque as duas leriam o mesmo
instante. `shared/seed/seed.spec.ts` fixa
`requestedAt === '2026-01-01T00:00:00.000Z'` e
`shared/repositories/exam.repository.spec.ts` fixa o id e a data do
exame criado — trocar a constante por `Date.now()` quebra o teste.

## O contrato gRPC

`02-grpc/exams.proto` expõe o mesmo domínio e o mesmo `ExamRepository` dos
quatro níveis REST — o que muda é o transporte e a superfície, não os dados
— através de três métodos:

| Método | Entrada | Saída | Natureza |
|---|---|---|---|
| `GetExam` | `GetExamRequest` (`id`) | `Exam` | Leitura, por identificador |
| `ListExams` | `ListExamsRequest` (`patient_id?`, `status?`, `limit?` — todos `optional`) | `ListExamsResponse` (`items` + `total`) | Leitura, com filtro |
| `RequestExam` | `RequestExamRequest` (`patient_id`, `requester_crm`, `type`) | `Exam` | Comando |

A superfície é menor de propósito: três métodos contra as seis operações do
nível 2 do REST. Não há `UpdateExam`, `PatchExam` nem `DeleteExam` — o que o
serviço gRPC expõe é um subconjunto de leitura mais um comando, escolhido
para o fluxo que ele atende. O que é compartilhado palavra por palavra é a
camada de baixo: o mesmo `shared/domain`, o mesmo `ExamRepository`, o mesmo
seed. É isso que faz o benchmark medir o protocolo em vez de medir duas
camadas de dados diferentes.
### Por que `RequestExam` é um comando, não um `POST`

Em REST, criar um recurso é `POST /exams` com um corpo que descreve o
recurso a existir. `RequestExam` não descreve um estado final — ele nomeia
uma **intenção do domínio** (solicitar um exame), com um nome de método
verbal e um conjunto de parâmetros que é exatamente o que a intenção
precisa, nem mais (não há como submeter um `Exam` já com `status` ou
`result`: `RequestExamRequest` nem tem esses campos). É a mesma razão pela
qual a tabela do README aponta gRPC como o estilo que vence para "solicitar
exame": o contrato é forte o bastante para impedir, em tempo de compilação
no cliente, uma chamada que tente criar um exame já concluído — um `POST`
com corpo solto em JSON não tem como recusar isso antes de chegar ao
servidor.

### A regra do sentinela `UNSPECIFIED` — e por que ela não é a mesma nos dois lugares

Todo enum do Protocol Buffers 3 exige um valor zero — é o que a codificação
usa para representar "campo ausente" sem precisar de um bit extra de
presença. `EXAM_STATUS_UNSPECIFIED` e `EXAM_TYPE_UNSPECIFIED` existem **só**
por essa exigência da codificação; nenhum exame do domínio tem status ou
tipo "não especificado" — `shared/domain/exam.ts` não tem esse valor em
`EXAM_STATUSES` nem em `EXAM_TYPES`. Até aqui a regra é uma só. O que o
serviço faz com o sentinela, porém, **depende de o campo ser obrigatório ou
opcional** — e os dois métodos que recebem um enum do cliente divergem de
propósito:

- **`RequestExam` rejeita.** `type` ali é obrigatório — o comando não faz
  sentido sem ele. `02-grpc/mapper.ts` (`fromProtoType`, chamada a partir de
  `exams.controller.ts`) lança ao ver `EXAM_TYPE_UNSPECIFIED`, com uma
  mensagem que nomeia o sentinela explicitamente
  (`'unspecified type is not a domain value'`), distinta da mensagem para um
  valor de enum desconhecido — e o controller traduz essa exceção para
  `INVALID_ARGUMENT`, nunca para um fallback silencioso (um "tipo default",
  por exemplo). Traduzir silenciosamente esconderia um cliente que esqueceu
  de preencher o campo atrás de um comportamento que parece correto — até o
  dia em que o valor escolhido for o errado para aquele fluxo.

- **`ListExams` trata como ausência de filtro.** `status` ali é
  `optional ExamStatus status = 2` — e a palavra `optional` muda o que o
  servidor consegue saber. Ela restaura **presença explícita** no proto3:
  um campo ausente e um campo mandado com o valor zero chegam decodificados
  de formas diferentes.

  ```
  ListExamsRequest {}                                 -> {}
  ListExamsRequest {status:'EXAM_STATUS_UNSPECIFIED'} -> { status: 'EXAM_STATUS_UNSPECIFIED', _status: 'status' }
  ```

  Ou seja: aqui o servidor **consegue** distinguir os dois casos e escolhe
  colapsá-los mesmo assim, porque para um filtro as duas leituras
  significam a mesma intenção ("não quero filtrar por status"). Por isso
  `exams.controller.ts` tem duas checagens, não uma:
  `request.status !== undefined && request.status !== 'EXAM_STATUS_UNSPECIFIED'`.

  As duas não são redundantes, e só uma delas existe por causa do
  `optional`. A primeira (`!== undefined`) é a que o `optional` torna
  possível — sem ele, um pedido sem filtro chegaria sempre com o campo
  preenchido no valor zero e `undefined` nunca aconteceria. A segunda seria
  obrigatória de qualquer jeito: sem ela, toda listagem sem filtro cairia em
  `fromProtoStatus('EXAM_STATUS_UNSPECIFIED')`, que lança, e o serviço
  responderia `INVALID_ARGUMENT` para a query mais comum que ele tem.

  `02-grpc/exams.controller.spec.ts` fixa o comportamento (`'treats an
  explicit UNSPECIFIED status as no filter at all'`) para que ninguém o
  troque por engano achando que é um bug.

A assimetria não é inconsistência — ela sai de uma diferença concreta entre
os dois campos. `RequestExamRequest.type` **não** é `optional`, então vale a
presença implícita do proto3 e ausência é de fato indistinguível de zero:
aceitar significaria inventar um tipo de exame para um cliente que esqueceu
de preencher o campo, e rejeitar é a única escolha segura. Já o `status` de
`ListExamsRequest` **é** `optional`, o servidor sabe a diferença, e colapsar as duas
leituras é uma decisão de produto sobre o que um filtro vazio quer dizer —
não uma limitação da codificação.

`GetExam` não participa de nenhum dos dois casos — não recebe enum algum,
só um `id`, e devolve `NOT_FOUND` por um motivo totalmente diferente (exame
inexistente).

### O que o contrato gRPC ainda não garante

Vale dizer o que falta, já que a seção acima argumenta a favor dele:
`RequestExam` aceita `patient_id` e `requester_crm` vazios e cria o exame,
enquanto o nível 2 do REST responde `400` quando o campo não vem. É o mesmo
problema de presença do proto3 aplicado a `string` em vez de enum — uma
string obrigatória ausente chega como `""`, indistinguível de uma string
vazia mandada de propósito — e aqui ele ainda não está tratado. O contrato
forte do gRPC é forte sobre **forma** (nenhum cliente consegue mandar um
`status` num pedido de criação); sobre **conteúdo obrigatório** ele não é
melhor que o JSON validado à mão. Está registrado aqui para não virar uma
afirmação mais larga do que o código sustenta.

## O contrato GraphQL

`03-graphql/schema.graphql` expõe o mesmo domínio e os mesmos três
repositórios que os quatro níveis REST e o gRPC — de novo, o que muda é o
transporte e a superfície, não os dados. A diferença de forma salta à vista:
não há superfície por operação. Um endpoint só (`POST /graphql`), um verbo
só, e a forma da resposta escolhida pelo cliente dentro da própria
requisição.

| Entrada | Argumentos | Natureza |
|---|---|---|
| `Query.exam` | `id: ID!` | Leitura, por identificador — retorno **nullable** |
| `Query.exams` | `patientId`, `status`, `limit` — todos opcionais | Leitura, com filtro |
| `Mutation.requestExam` | `input: RequestExamInput!` | Comando — retorno **não-nullable** |

A superfície de filtro de `exams` é palavra por palavra a mesma do nível 2 e
a do `ListExams` do gRPC. Isso não é simetria estética: a medição de idas e
voltas compara os transportes sobre a mesma visão, e uma superfície
divergente creditaria ao protocolo uma diferença que é de API.

O que o GraphQL acrescenta não é uma operação — são as **travessias**:
`Exam.patient`, `Exam.requester`, `ExamResult.reportedBy` e
`Exam.previousExams`. São elas que fazem a visão composta caber numa
requisição só, e é por elas que o estilo cobra o que cobra.

### Três decisões de modelagem, e o que cada uma custa

**1. `Exam` não tem `patientId` nem `requesterCrm`.** Chave estrangeira é um
detalhe de armazenamento. Num grafo, o que existe é a **aresta**: quem quer o
id do paciente pede `patient { id }` e quem quer o nome pede
`patient { name }` — a mesma travessia, custo diferente, escolha do cliente.
O REST e o Protobuf expõem os dois campos como parte do recurso, e é por isso
que um cliente REST que só queria o nome de quem laudou recebe um CRM e
precisa de outra requisição para trocá-lo por um nome. A diferença é de
modelagem, não de transporte, e é o ponto do estilo.

O custo fica do lado de dentro: os resolvers de campo precisam das duas
chaves para fazer a travessia. Daí `graphql-types.ts` ter **dois** tipos —
`ExamSource`, o que trafega entre resolvers e carrega `patientId` e
`requesterCrm`, e `ExamGraphql`, o que o cliente vê. Um tipo só, com os dois
campos opcionais, mentiria para os dois lados.

**2. `result.values` é `[ResultValue!]!`, uma lista de pares — não um escalar
`JSON` customizado.** GraphQL não tem o `map<string, double>` do Protobuf. A
alternativa seria declarar um escalar próprio, e um escalar próprio é um
buraco no sistema de tipos: o cliente volta a não saber a forma do que
recebe, que é exatamente o que um contrato existe para evitar. A lista de
pares é mais verbosa no fio e honesta no contrato.

E o quanto ela é mais verbosa **está medido**, não estimado: **16 bytes** na
visão composta do cenário C (`bytes.pairListOverheadBytes`, em
`benchmark/roundtrips/results.json`). É o viés de **modelagem** que corre
contra o GraphQL — e não o único viés contra ele: o envelope `{"data": … }`
custa mais **9 bytes** e o `
` final do Apollo mais **1**
(`graphqlEnvelopeBytes`, `graphqlTrailingNewlineBytes`). Os três ficam
separados no artefato porque respondem a perguntas diferentes: um é escolha
de schema, os outros dois são do protocolo. Publicá-los é o que impede a
medição de listar só os vieses convenientes.

**3. `exam(id:)` é nullable; `requestExam` não é.** A assimetria é
deliberada, e é o **tipo** que a implementa.

Em GraphQL, a ausência de um recurso não é um erro — é um valor. Um exame que
não existe devolve `data.exam: null`, com `errors` ausente e HTTP 200, e o
resolver não lança: lançar faria `errors` carregar um 404 disfarçado e
obrigaria todo cliente a tratar "não achei" como falha. Já um comando que não
pode ser executado é erro de verdade, e `Mutation.requestExam: Exam!` é o que
força isso a aparecer — um retorno não-nullable não tem onde pôr um `null`,
então o erro **precisa** sair pelo array `errors`.

Os dois casos, capturados de um servidor rodando na 3020:

```
{ exam(id: "EXM-99999") { id } }
HTTP 200   {"data":{"exam":null}}

mutation { requestExam(input: {patientId: "", requesterCrm: "CRM-10000", type: GLUCOSE}) { id } }
HTTP 200   {"errors":[{"message":"patientId must not be empty",
                       "extensions":{"code":"BAD_USER_INPUT"}}],"data":null}
```

### Não há valor sentinela — o contraste direto com o `UNSPECIFIED`

A seção do `UNSPECIFIED` acima descreve uma regra que o Protocol Buffers 3
**impõe**: todo enum precisa de um valor zero. É por isso que o `.proto`
carrega `EXAM_STATUS_UNSPECIFIED` e `EXAM_TYPE_UNSPECIFIED` — dois valores
que existem para a **codificação**, não para o domínio. Nenhum exame deste
lab tem status "não especificado", e `shared/domain/exam.ts` não tem esse
valor. A consequência prática é código: o mapeamento precisa de um caso
especial para o sentinela (`fromProtoType` lança, com mensagem própria) e o
controller precisa de duas checagens onde uma bastaria.

O schema GraphQL não tem nada disso:

```graphql
enum ExamStatus { REQUESTED  COLLECTED  IN_ANALYSIS  COMPLETED }
```

Quatro valores, os mesmos quatro de `EXAM_STATUSES`, e **nenhum** deles
existe por causa da codificação. GraphQL tem ausência de verdade: um
argumento nullable que não foi mandado é ausente, e o resolver recebe
`undefined` — não um zero que ele precise interpretar. `fromGraphqlStatus`
lança para um nome desconhecido, como o par do Protobuf, mas **não tem caso
de sentinela**, porque não há sentinela a tratar.

A diferença não é de conforto. No Protobuf, "listar sem filtro de status" e
"listar com `status` mandado no valor zero" só são distinguíveis porque
alguém escreveu `optional` naquele campo; sem o `optional`, as duas intenções
chegam idênticas ao servidor, e a mais comum delas cairia no mapeamento que
lança. Em GraphQL o campo ausente é ausente por construção, e não há decisão
a tomar.

**A mesma moeda tem outro lado, e ele é do Protobuf.** O sentinela é o preço
de uma codificação que não gasta um bit para dizer que o campo está presente
— e é essa mesma codificação que omite `completedAt` e `result` de graça
quando o exame não está completo, de onde vêm ~22% da vantagem de bytes
medida em `benchmark/payload/`. O JSON que o GraphQL devolve emite
`"notes":null` por extenso, como o JSON do REST. Nenhum dos dois estilos
ganha nos dois lugares.

### O código de status HTTP deixa de ser o canal de erro

Esta é a diferença mais consequente entre GraphQL e os outros dois estilos
para quem escreve o **cliente**. A tabela abaixo foi capturada de um servidor
rodando na 3020, não deduzida da documentação do Apollo:

| Requisição | HTTP | Corpo |
|---|---|---|
| Exame inexistente | **200** | `{"data":{"exam":null}}` — sem `errors` |
| `exams(limit: -1)` — erro no resolver | **200** | `errors` com `BAD_USER_INPUT` e `"data":null` |
| `requestExam` com `patientId` vazio | **200** | `errors` com `BAD_USER_INPUT` e `"data":null` |
| Campo que não existe no schema | **400** | `errors` com `GRAPHQL_VALIDATION_FAILED`, **sem a chave `data`** |
| Query com erro de sintaxe | **400** | `errors` com `GRAPHQL_PARSE_FAILED`, **sem a chave `data`** |

Duas consequências, as duas armadilhas de verdade:

1. **Um cliente que ramifica no código de status trata erro de negócio como
   sucesso.** O mesmo erro, nos três transportes, com a mesma mensagem e três
   canais diferentes — executado contra os três servidores, não deduzido:

   | Transporte | Requisição | O que volta |
   |---|---|---|
   | REST nível 2 | `GET /exams?limit=-1` | **HTTP 400** — `{"message":"invalid limit: -1",...}` |
   | gRPC | `ListExams({limit: -1})` | **`INVALID_ARGUMENT`** (código 3) — `invalid limit: -1` |
   | GraphQL | `{ exams(limit: -1) { id } }` | **HTTP 200** — `errors[0].extensions.code` = `BAD_USER_INPUT` |

   Nos dois primeiros o canal de erro é o do transporte, e um
   `if (!response.ok)` — ou o `catch` do stub gRPC — funciona. Em GraphQL ele
   não funciona: o canal é o corpo, e quem não lê `errors` não viu o erro.

2. **A linha divisória não é "erro de negócio contra erro de transporte" —
   é "o servidor chegou a executar a query".** Erro de sintaxe e campo
   inexistente são recusados antes de qualquer resolver rodar: não houve
   execução, logo não há `data`, e aí sim o Apollo usa o 400. Um cliente que
   escreve `(await response.json()).data.exam` quebra com `TypeError` nesses
   dois casos — a chave `data` **não existe no corpo**, ela não é `null`.

O que o cliente deve ramificar é `extensions.code`, nunca a mensagem: é o
equivalente GraphQL do `INVALID_ARGUMENT` do gRPC e do `400` do REST, e é o
que `03-graphql/exams.resolver.spec.ts` assegura. A mensagem é para humanos e
pode mudar entre versões do Apollo.

### O que o contrato GraphQL ainda não garante

Na mesma linha da seção equivalente do gRPC, e pelo mesmo motivo: as seções
acima argumentam a favor dele.

**O N+1 é propriedade do estilo, não um defeito desta implementação.** A
travessia `Exam.patient` é resolvida uma vez por exame da resposta, não uma
vez por requisição — é assim que a execução de GraphQL funciona, e não há
nada no SDL que possa dizer outra coisa. Medido: uma listagem de 50 exames
pedindo `patient { name }` custa **51** chamadas ao repositório, para apenas
**20** pacientes distintos; `03-graphql/loaders.ts` derruba para **2**. Essa
é uma camada que alguém escreveu, e não vem com o estilo — tanto que o
servidor publicado na 3020 roda **sem** ela de propósito, para que a medição
tenha os dois lados vivos no mesmo processo. O SDL promete a **forma** da
resposta; sobre o **custo** de produzi-la ele é silencioso, e um cliente
consegue escrever uma query cujo custo de servidor ele não paga nem enxerga.
Este repositório também não tem limite de profundidade nem de complexidade de
query, que é a outra metade da resposta a esse problema.

**O schema não expressa "os 3 mais recentes" melhor que o REST — ele só
carrega a travessia inteira numa requisição.** Vale ser exato aqui, porque é
fácil creditar demais ao estilo. `previousExams(limit: Int! = 3)` é um campo
com um argumento, exatamente como `?limit=3` é um parâmetro de query; o que
faz a resposta trazer os **mais recentes** não é o SDL, é o resolver, que
ordena. A ordem está prometida numa docstring (`"""mais recentes primeiro"""`)
que nenhum cliente consegue verificar e nenhum sistema de tipos garante — o
mesmo grau de promessa de uma linha de documentação de API REST. O nível 2,
que não tem parâmetro de ordenação nenhum, paga **1.787 bytes** por isso na
medição de idas e voltas; o GraphQL não paga porque alguém escreveu um campo
que já sabe a ordem, não porque o SDL saiba expressá-la. A vantagem real e
medida do estilo é outra, e ela basta: **5 requisições viram 1**.

**E quem valida não é o contrato, é o código.** `Mutation.requestExam`
recusa `patientId` e `requesterCrm` vazios, e é o único dos três transportes
que faz isso: medido contra os três servidores, um pedido com
`patientId: ""` cria o exame no gRPC e responde **201** no nível 2 do REST
(que só rejeita, com `400`, quando o campo **não vem** — string vazia e
campo ausente são casos diferentes, e só o segundo está coberto lá). A
diferença, porém, não é do SDL: `ID!` garante que o campo veio, não que ele
não está vazio nem que aponta para um paciente que existe. Quem recusa a
string vazia é o resolver, em TypeScript — exatamente como do outro lado. O
sistema de tipos do GraphQL é forte sobre **forma**, como o do Protobuf;
sobre **conteúdo válido**, nenhum dos dois é melhor que um JSON validado à
mão.

## O canal de eventos

`shared/events/exam-events.ts` e `04-websocket/` trabalham sobre o mesmo
domínio e o mesmo `ExamRepository` dos quatro níveis REST, do gRPC e do
GraphQL. O que muda aqui não é só o transporte: é a **pergunta**. Os outros
três respondem onde o exame *está*; este anuncia que ele se *moveu*, e é a
única das quatro superfícies em que o cliente não pergunta nada.

| Mensagem | Sentido | Forma |
|---|---|---|
| `subscribe` | Cliente → servidor | `{ type, patientId? }` — `patientId` ausente significa "todos os pacientes" |
| `subscribed` | Servidor → cliente | `{ type, patientId? }` — confirmação, com o eco do filtro em vigor |
| `exam.status_changed` | Servidor → cliente | `{ type, examId, from, to, sequence }` |
| `error` | Servidor → cliente | `{ type, reason }` — recusa a mensagem, nunca a conexão |

Quatro mensagens, contra as seis operações do nível 2, os três métodos do gRPC
e as quatro entradas do GraphQL. A superfície é pequena porque a pergunta que
ela responde é pequena.

### O contrato do evento não tem relógio, e é esse o contrato

O evento carrega `sequence` — um inteiro monotônico começando em 1 — e **nunca
um timestamp**. São três motivos, em ordem crescente de consequência.

O primeiro é que o timestamp responderia a uma pergunta que o assinante não
fez. O que ele precisa saber é a **ordem**, e `sequence` dá ordem sem
ambiguidade: dois eventos no mesmo milissegundo continuam distinguíveis, e
nenhum relógio precisa estar sincronizado entre quem emite e quem lê.

O segundo é que `sequence` é o que torna a **perda visível**. Um cliente que
recebe o de número 3 sem ter visto o 2 sabe que ficou faltando alguma coisa.
Um timestamp não diria isso: um intervalo sem evento é indistinguível de um
intervalo em que nada mudou.

O terceiro atravessa a fronteira do contrato e vai parar no CI. **É a
`sequence` que mantém o artefato versionado livre do relógio.**
`yarn benchmark:notification` regenera `benchmark/notification/results.json`, e
o CI compara o resultado com `git diff --exit-code`. Um único campo vindo de
`Date.now()` faria esse passo falhar a *cada* execução, e um guarda que falha
sempre acaba removido por incômodo — que é como guardas morrem. Pela mesma
razão a unidade da medição é o **ciclo de polling**, discreta, e não o
milissegundo: quem quiser tempo multiplica pelo intervalo que escolher.

Quem emite não escolhe o número. `emit()` recebe `ExamEventInput`, que é o
evento *menos* a `sequence`, e devolve o evento já numerado — um emissor que
aceitasse a `sequence` do chamador teria dois donos para o mesmo campo, e a
monotonia deixaria de ser garantia para virar convenção.

### Por que o emissor mora em `shared/`, e não em `04-websocket/`

Esta é a decisão de decomposição do estilo, e é a que poderia ter quebrado o
controle metodológico do repositório inteiro.

O evento nasce de uma **mudança de estado no domínio** — hoje o
`PATCH /exams/:id/status` do nível 3 —, não de uma conexão WebSocket. Se o
emissor morasse no gateway, o nível 3 teria de importar código de
`04-websocket/` para avisar que algo mudou: um estilo de API passaria a
depender de outro, que é exatamente o que "os quatro estilos compartilham o
mesmo domínio e o mesmo seed" existe para impedir. Com a dependência nessa
direção, a medição de payload passaria a medir um REST que carrega WebSocket,
e a comparação deixaria de ser sobre o estilo.

Em `shared/`, quem muda o estado publica num emissor que **não sabe que
WebSocket existe**, e o gateway é um assinante como qualquer outro. A direção
fica `04-websocket` → `01-rest` → `shared`, e nunca o contrário. Isso não é
convenção de desenho: `shared/events/exam-events.ts` não importa
`@nestjs/common` nem `ws` — importa um tipo de `@shared/domain` e mais nada,
pelo mesmo motivo que o resto de `shared/` não importa framework nenhum. Todos
os pontos de entrada o consomem, e nenhum deles pode ser obrigado a carregar o
container de outro.

O custo dessa escolha é real, e aparece na topologia em vez de no desenho. O
emissor é singleton **por módulo**, como os repositórios, então publicador e
assinante precisam estar no mesmo container do Nest — é por isso que
`04-websocket/app.module.ts` registra os controllers do nível 3, e é por isso
que a porta 3030 serve REST além do WebSocket. A falha de não fazer isso seria
**silenciosa**: o servidor sobe, o cliente conecta, recebe `subscribed`, e
nunca recebe evento nenhum, porque o gateway assinou um emissor em que ninguém
publica. A alternativa — um emissor global, importado como singleton de
arquivo — devolveria uma porta "limpa" e traria de volta o estado compartilhado
implícito que os repositórios por fábrica existem para não ter.

### Por que o gateway é o único provider registrado pela classe

Todo provider deste repositório é registrado por fábrica, com `inject`
explícito. O gateway é a única exceção, e ela é por **impossibilidade
técnica**, não por conveniência.

A descoberta de gateways do Nest lê a metadata de `@WebSocketGateway()` a
partir do **`metatype`** do provider. Com `useFactory`, o `metatype` é a função
de fábrica, não a classe: o decorador continua escrito, a metadata continua
lá, e o Nest simplesmente não olha para o lugar onde ela está. O gateway nunca
é atachado, e o upgrade em `/events` devolve **HTTP 404**. Verificado lado a
lado antes de o gateway existir:

```
provider por fabrica   -> erro de conexao
provider por classe    -> OK  {"event":"connected"} | {"event":"pong"}
```

Repare no **modo de falhar**, que é o que torna isto digno de uma seção:
`yarn build` passa, o servidor sobe, e os logs não acusam nada. O 404 só
aparece quando alguém tenta conectar. É a mesma classe de defeito do
`useWebSocketAdapter` ausente em `main.ts` — um build verde não é prova de que
o serviço responde, e é por isso que o spec do gateway usa um cliente `ws` de
verdade em vez de um mock do framework.

A saída não é abandonar o espírito da regra. É a classe no `providers` **mais
`@Inject(X)` explícito em cada parâmetro do construtor**: a dependência
continua **escrita**, e não deduzida de `design:paramtypes`. É contra essa
dedução que a regra existe, não contra a palavra `providers` — ela já derrubou
este repositório uma vez, com 27 testes verdes e o servidor respondendo 500 em
toda requisição, porque runtime e teste usavam transforms diferentes.

### O que o canal de eventos ainda não garante

Na mesma linha das duas seções equivalentes acima, e pelo mesmo motivo. Com
uma diferença que importa: aqui, em três dos quatro casos, o que falta **não é
um defeito a consertar** — é a propriedade do estilo. O material que compara
WebSocket com polling costuma omitir exatamente esta lista.

**Um evento emitido antes de o cliente conectar não chega**, e nada no servidor
guarda o que ele perdeu. Não há replay, não há buffer, não há log de eventos.
Quem reconecta descobre a perda pelo salto na `sequence` — descobre **que**
perdeu, nunca **o que**; para saber o que, precisa voltar a perguntar ao REST,
que é o estilo que entrega estado. Está fixado por teste em
`04-websocket/events.gateway.spec.ts`, e o teste assere o **salto**, não só a
ausência: sem essa asserção ele passaria igual se o evento perdido nunca
tivesse sido emitido.

**Um cliente offline simplesmente não recebe.** Não há fila, não há
retentativa, não há confirmação de entrega. O `send()` do gateway confere
`readyState` e desiste em silêncio quando a conexão não está aberta — que é o
comportamento certo para um cliente que sumiu entre a emissão e a entrega, e
que é também a admissão de que a entrega não é garantida.

**E o servidor passa a ter estado por conexão.** Uma inscrição por cliente,
criada no `subscribe` e cancelada no `disconnect` — memória que nenhum dos
outros três estilos tem. O defeito mais comum desta classe de código é
esquecer a metade que cancela, e ele não quebra nada: o servidor apenas fica um
pouco mais lento a cada reconexão. Também está fixado por teste, com cinco
ciclos de conexão e desconexão e a contagem de listeners voltando ao que era.

**E o backpressure é a única das quatro linhas que nenhum teste toca**, o que
precisa ser dito em vez de contornado. O gateway chama `send()` sem olhar
`bufferedAmount`: um consumidor lento que não drena enche o buffer do servidor,
e **nada neste repositório exercita isso**. (O cliente offline também não tem
teste próprio, mas ele é consequência direta dos dois itens fixados — quem não
está conectado não tem inscrição, e não há nada guardado para lhe entregar
depois. O backpressure não é consequência de nada; é ausência, e é o único dos
quatro que é defeito de verdade em vez de propriedade do estilo.)
`benchmark/notification/results.json` publica a lista de custos não-fixados num
campo próprio (`connectionCost.notPinned`), e um teste assere que ela tem
**exatamente um** item e que esse item é este — implicar cobertura que não
existe seria pior que a ausência.

O polling não tem nenhum dos quatro problemas, e é por isso que ele continua
existindo. O que ele tem em troca está medido em `benchmark/notification/`: 24
requisições contra 3 mensagens para enxergar as mesmas três transições e, a
partir do intervalo em que o cliente pergunta mais devagar do que o domínio
muda, transições que ele **nunca** vê.
