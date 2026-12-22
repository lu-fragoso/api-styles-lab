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
