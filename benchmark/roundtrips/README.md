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

E duas ressalvas grandes, que as seções abaixo quantificam: **1.787 dos 3.042 bytes do lado
REST — 59% — vêm de uma ordenação que falta no nível 2**, não do estilo REST; e o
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

No sentido contrário correm **três** vieses, não um:

| Viés contra o GraphQL | Bytes | Campo em `results.json` |
|---|---|---|
| `result.values` como lista de pares em vez de mapa | **16** | `pairListOverheadBytes` |
| O envelope `{"data": … }` | **9** | `graphqlEnvelopeBytes` |
| O `\n` final escrito pelo Apollo | **1** | `graphqlTrailingNewlineBytes` |

O primeiro é modelagem; os outros dois são protocolo. E eles mudam a leitura
do desfecho: os **485 contra 500** são **15 bytes** de diferença, e **10
deles são envelope e quebra de linha**. O corpo que o GraphQL realmente
carrega são **490 bytes** (`graphqlReserialized`) contra os 485 do REST —
**cinco bytes**. Nesta granularidade, um byte não atribuído é um byte
atribuído errado, e é por isso que os três estão separados no artefato em vez
de somados num número só.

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

São **duas** causas diferentes, e juntá-las numa só esconde a mais
interessante:

| Leitura | Sem loader | Com loader | Chamada economizada |
|---|---|---|---|
| `get` do exame alvo | 1 linha | 1 linha | não |
| Médicos: 2 `get` → 1 `list` | 2 linhas | **5 linhas** | **sim** |
| Paciente: 1 `get` → 1 `list` | 1 linha | **20 linhas** | não |
| Histórico: `list` filtrado → `list` sem filtro | 10 linhas | **200 linhas** | não |
| | 5 / 14 | 4 / 226 | |

**O par de médicos é o caso clássico** e o único que economiza chamada: duas
leituras viram uma, lendo 5 linhas para usar 2. Aí sim é a persistência — não
há busca em lote por ids, e `list()` varre tudo. Num repositório SQL seria
`WHERE crm IN (...)` e o custo sumiria. O mesmo vale para o paciente, sem
economia de chamada porque já era uma só.

**Mas 190 das 212 linhas extras — 90% — vêm do histórico, e ali a explicação
é outra.** É uma `list()` antes e depois; o que muda é o filtro. Agrupar
exames por paciente em lote obriga a ler todos os exames, então
`03-graphql/loaders.ts` chama `exams.list()` sem filtro. Isso **não** é
limitação da persistência: `list({ patientId })` existe e leria 10.

O código fica como está. Ler tudo e agrupar é a estratégia certa quando o lote
tem muitas chaves; trocá-la por um limiar faria esta medição falar do limiar
escolhido em vez de falar de batching. O achado publicável é melhor que
"a persistência é ruim": **batching tem ponto de equilíbrio**. Com ~10 exames
por paciente contra 200 no total, ele fica perto de 20 chaves — e a visão
composta pede **uma**.

**A direção do achado (batching elimina o N+1) é robusta.** A magnitude em
linhas tem duas parcelas: uma é artefato da persistência (médicos, paciente) e
some num banco de verdade; a outra é o preço de agrupar um lote pequeno demais
e não some em banco nenhum.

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
