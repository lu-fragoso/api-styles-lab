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
