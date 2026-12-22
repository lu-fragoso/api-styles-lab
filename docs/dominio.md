# O domínio: exam laboratorial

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

## Ciclo de vida do exam

`requested` → `collected` → `in_analysis` → `completed`

Essa ordem é a fonte única em `shared/domain/exam.ts` (`EXAM_STATUSES`) —
o seed e os quatro níveis de REST leem dali, nunca redeclaram a lista.
Somente exames concluídos possuem `result` e `completedAt` preenchidos.

## Volume do seed

5 practitioners · 20 patients · 200 exams, dos quais 50 concluídos (1 a
cada 4, pelo ciclo acima).

## Determinismo

Todos os values derivam do índice do registro. Não há `Math.random()`
nem leitura de relógio. Duas execuções produzem bytes idênticos — sem
isso, o benchmark compararia estados diferentes a cada rodada.
