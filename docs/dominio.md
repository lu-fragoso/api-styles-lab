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
quatro níveis REST — só o transporte muda — através de três métodos:

| Método | Entrada | Saída | Natureza |
|---|---|---|---|
| `GetExam` | `GetExamRequest` (`id`) | `Exam` | Leitura, por identificador |
| `ListExams` | `ListExamsRequest` (`patient_id?`, `status?`, `limit?` — todos `optional`) | `ListExamsResponse` (`items` + `total`) | Leitura, com filtro |
| `RequestExam` | `RequestExamRequest` (`patient_id`, `requester_crm`, `type`) | `Exam` | Comando |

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

- **`ListExams` trata como ausência de filtro.** `status` ali é opcional
  (`optional ExamStatus status = 2`), e um filtro opcional tem uma
  particularidade: proto3 não distingue, na mensagem decodificada, "o
  cliente não setou este campo" de "o cliente setou o campo com o valor
  zero" — as duas leituras chegam como `EXAM_STATUS_UNSPECIFIED`. Para um
  filtro, as duas situações significam a mesma intenção ("não quero filtrar
  por status"), então `exams.controller.ts` verifica
  `request.status !== 'EXAM_STATUS_UNSPECIFIED'` **antes** de chamar
  `fromProtoStatus` — o mapper nunca é invocado, nada é lançado, e a
  listagem segue sem filtro. `02-grpc/exams.controller.spec.ts` fixa esse
  comportamento (`'treats an explicit UNSPECIFIED status as no filter at
  all'`) exatamente para que ninguém o troque por engano achando que é um
  bug.

A assimetria não é inconsistência — é o proto3 forçando uma escolha
diferente em cada ponto: campo obrigatório sem valor é erro do chamador;
filtro opcional sem valor é "sem filtro". `GetExam` não participa de nenhum
dos dois casos — não recebe enum algum, só um `id`, e devolve `NOT_FOUND`
por um motivo totalmente diferente (exame inexistente).
