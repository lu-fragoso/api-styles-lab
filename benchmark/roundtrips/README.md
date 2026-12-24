# Medição de idas e voltas — REST contra GraphQL

Mede **quantas requisições** o cenário C (visão composta) custa em cada estilo,
e o que o GraphQL cobra em troca. O README raiz afirmava "REST exige ~6 idas e
voltas; GraphQL resolve em uma" desde antes de o GraphQL existir — este
documento é o número que faltava atrás daquela frase.

## A conclusão, em três linhas

O REST nível 2 precisa de **5 requisições** onde o GraphQL precisa de **1**, e
devolve **6,1× mais bytes** (3.042 contra 500). Mas o ganho é de **rede**, não
de servidor: sem batching o GraphQL faz o mesmo número de leituras que o REST
na visão composta, e numa listagem de 50 exames pedindo o paciente de cada um
faz **51 leituras** — o N+1. Com DataLoader caem para **2**.

E duas ressalvas grandes, que as seções abaixo quantificam: **59% da diferença
de bytes vem de uma ordenação que falta no nível 2**, não do estilo REST; e o
batching, que na listagem economiza tudo (51→2 chamadas, 100→70 linhas), na
visão composta economiza chamadas (5→4) e **custa linhas** (14→226), porque
estes repositórios não sabem buscar em lote por ids.

As ressalvas abaixo são o que sustenta esses números. Nenhuma é opcional.

## Escopo — o que não está medido

**"Ida e volta" aqui é contagem, não tempo.** Os repositórios são em memória,
os servidores sobem em processo e não há rede real: nenhum RTT, nenhuma
latência, nenhum handshake. Contar requisições é exatamente o que o cenário C
pede (é o número que se multiplica pelo RTT quando a rede existe), mas não é
latência medida. Latência fica para o benchmark em k6.

Os bytes são **só o corpo das respostas** — sem cabeçalho HTTP de nenhum dos
dois lados, como na medição de payload. Num cliente real os 5 cabeçalhos de
requisição e resposta do REST contariam contra ele; a comparação sem eles é a
mais conservadora para o GraphQL.

## Método

Os dois lados derivam do **mesmo id de exame** e as duas respostas são
comparadas campo a campo antes de qualquer número ser publicado
(`assertSameComposedView`). Se os dois lados enxergarem históricos diferentes,
a medição **lança** em vez de publicar — é a mesma disciplina que a medição de
payload adotou depois que uma revisão provou que medir conjuntos diferentes
passava verde em todas as asserções.

O exame alvo é escolhido com duas exigências, as duas verificadas em código:
precisa ter `result` (senão a travessia `reportedBy` não existe e a visão não é
composta de verdade) e precisa ser o **mais recente** do paciente (senão a
exclusão do próprio exame em `previousExams` nunca é exercitada — um teste da
Task 2 passou verde sem a exclusão exatamente por esse motivo).

| | REST nível 2 | GraphQL |
|---|---|---|
| Requisições | **5** | **1** |
| Bytes de resposta | **3.042** | **500** |
| Razão | — | **0,1644** |

As cinco requisições do REST, com os bytes de cada uma:

| Requisição | Bytes |
|---|---|
| `GET /exams/EXM-00184` | 252 |
| `GET /patients/PAT-0004` | 101 |
| `GET /practitioners/CRM-10003` (solicitante) | 68 |
| `GET /practitioners/CRM-10000` (quem laudou) | 74 |
| `GET /exams?patientId=PAT-0004` | 2.547 |

A contagem não é um número que alguém escreveu: é o comprimento da lista de
requisições executadas, e `results.json` guarda a lista.

## Por que o REST busca o histórico inteiro

A quinta requisição busca **todos os 10** exames do paciente para usar 3. Não é
desleixo do benchmark — é o que a API permite.

O caminho óbvio seria `GET /exams?patientId=PAT-0004&limit=4`. Ele foi
**executado**, e devolve `EXM-00004, EXM-00024, EXM-00044, EXM-00064`: os
quatro exames **mais antigos**, porque `ExamRepository.list` corta em ordem de
inserção. O GraphQL devolve os três mais recentes. Medir um contra o outro
compararia dados diferentes e creditaria ao protocolo uma diferença que é de
ordenação — o mesmo defeito que a revisão do gRPC encontrou no `limit`. Os ids
rejeitados ficam gravados no `results.json` para quem quiser conferir.

**A alternativa descartada foi acrescentar um parâmetro de ordenação ao nível
2.** Ela resolveria o problema e foi recusada por duas razões: mudar a linha de
base no meio da medição é pior que o problema, e o nível 2 existe para
representar REST idiomático de CRUD — dar a ele exatamente a capacidade que
falta para a comparação ficar favorável seria escolher o resultado.

Então o achado fica: **o nível 2 não consegue expressar "os 3 mais recentes"**,
e quem precisa disso carrega o histórico inteiro e ordena no cliente,
duplicando a regra do servidor. Dos 10 exames trazidos, 3 são usados, 1 é o
próprio exame alvo e **6 são desperdício**.

## Os dois vieses, decompostos

Os vieses correm nos dois sentidos e os dois têm número. Importante: eles
**decompõem** o total em vez de se sobreporem — o segundo é medido contra a
linha de base já corrigida do primeiro, senão o histórico inflado contaria duas
vezes.

| Parcela | Bytes | A favor de quem |
|---|---|---|
| Resposta REST com só os campos pedidos e só 3 exames | 485 | — |
| Histórico inteiro, por falta de ordenação | **+1.787** | favorece o GraphQL |
| Campos que o cliente não pediu (over-fetching) | **+770** | favorece o GraphQL |
| **Total REST** | **3.042** | |

Ou seja: **1.787 dos 3.042 bytes — 59% — existem por causa da ordenação que
falta**, não por causa do estilo. Tirando os dois vieses, o REST entregaria 485
bytes contra os 500 do GraphQL. A diferença de 6,1× é real como custo que o
cliente paga hoje, e **não** é uma propriedade do REST como estilo.

No sentido contrário, e é o único: o GraphQL paga **16 bytes** por
`result.values` ser uma lista de pares `{key, value}` em vez de um mapa. É o
custo da decisão de modelagem registrada no `schema.graphql` — um escalar JSON
customizado seria mais barato e abriria um buraco no sistema de tipos.

## O N+1, que é o que o GraphQL cobra

A travessia `Exam.patient` roda **uma vez por exame da resposta**, não uma vez
por requisição. Numa listagem de 50 exames pedindo `patient { name }`:

| | Chamadas ao repositório | Linhas lidas |
|---|---|---|
| Sem DataLoader | **51** (1 + 50) | 100 |
| Com DataLoader | **2** | 70 |

São 50 chamadas para **20 pacientes distintos** — a travessia não sabe que já
viu aquele paciente. É isso que o DataLoader resolve, agrupando as 50 chaves
numa leitura só por requisição.

**O loader é por requisição, não por processo**, e isso está medido: duas
requisições seguidas contra o mesmo servidor produzem contagens idênticas. Se a
segunda fosse menor, haveria cache entre requisições — servindo dado obsoleto e
inflando o ganho medido.

**O loader não pode mudar o que o cliente vê.** Os dois corpos de resposta são
comparados byte a byte (`assertLoaderChangedNothing`). Sem isso, "o loader
economizou chamadas" e "o loader devolveu outra coisa, mais barata" seriam
indistinguíveis.

### A ressalva que contraria a conclusão fácil

Na **visão composta**, o DataLoader derruba as chamadas de 5 para 4 — e sobe as
linhas lidas de **14 para 226**.

Isso não é defeito do DataLoader: é defeito da persistência. Os repositórios em
memória não têm busca em lote por ids, então a única leitura capaz de responder
N chaves numa chamada é `list()`, que varre a coleção inteira. Trocar 2 `get()`
por 1 `list()` economiza uma chamada e lê 200 linhas para usar 2.

Num repositório SQL o lote seria `WHERE id IN (...)` e esse custo não
existiria. **A direção do achado (batching elimina o N+1) é robusta; a
magnitude em linhas é artefato desta persistência** — exatamente como o
`gzipRatio` da medição de payload é um teto otimista por causa do seed
sintético.

Um teste fixa `PatientRepository.list` sendo chamado uma vez na versão com
loader. Se algum repositório ganhar `getMany(ids)`, esse teste falha — e falhar
é o comportamento certo, porque esta seção terá deixado de valer e precisa ser
reescrita junto com o código.

## Resultado

Ver `results.json`. Reproduzir com `yarn benchmark:roundtrips` — rodado duas
vezes, o arquivo não muda, e o CI falha se o arquivo versionado ficar
desatualizado.

Todo número deste README tem um campo correspondente no `results.json`. Não é
estilo: as duas afirmações de distribuição erradas que a medição de payload
publicou sobreviveram justamente por morarem só na prosa, onde o
`git diff --exit-code` não alcança.

**Reproduza com Node 24**, pelo mesmo motivo que a medição de payload: o
`environment.node` grava só a major, e o CI roda em 24.
