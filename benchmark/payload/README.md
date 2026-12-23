# Medição de payload — Protobuf contra JSON

Mede **bytes serializados**, não latência. Latência exige carga, aquecimento
e isolamento de ruído; isso fica para o benchmark em k6. Bytes são
determinísticos e reproduzíveis sob o mesmo `yarn.lock` — é ele que fixa as
versões de `@grpc/proto-loader` e `protobufjs`, não a máquina em que o
comando roda. O bloco `environment` do `results.json` registra a versão do
Node e das duas dependências usadas para gerar o número publicado.

## Escopo — o que não está medido

Os dois lados contam **só o payload serializado**: sem o frame de 5 bytes
que o gRPC prefixa em cada mensagem sobre HTTP/2, sem HPACK, sem cabeçalho
HTTP de nenhum dos dois lados. É uma comparação defensável — nenhum dos
dois leva vantagem por causa de um envelope que o outro não paga — mas
precisa estar dita, porque "bytes transmitidos" e "bytes de payload" não
são a mesma pergunta.

## Método

Os dois lados serializam **exatamente os mesmos exames**, vindos do mesmo
seed determinístico. O campo `sampleIds` de cada cenário registra quais —
um teste verifica isso, porque medir conjuntos diferentes e atribuir a
diferença ao protocolo é a forma mais fácil de produzir um número errado
que parece certo.

| Cenário | Dados |
|---|---|
| A | 1 exame (`EXM-00001`) |
| B | 50 exames (`EXM-00001` a `EXM-00050`) |

O lado REST serializa o(s) exame(s) tal como viriam do nível 2 (um objeto
solto para o cenário A, um array solto para o cenário B — nunca um array de
um único elemento, que infla artificialmente o JSON com colchetes que o
nível 2 nunca emitiria). Essa forma vem **explícita** de qual endpoint cada
cenário representa, não inferida do tamanho da lista — inferir pelo
tamanho confundiria "endpoint de recurso único" com "lista com um
elemento", que são perguntas diferentes mesmo quando a lista tem tamanho 1.

O lado gRPC serializa a mesma lista convertida por `toProtoExam` e
codificada pelo tipo `exams.Exam` carregado via `@grpc/proto-loader`, sem
servidor nem conexão de rede — `serialize` devolve o `Buffer` diretamente a
partir da definição carregada por `loadSync`.

## Os números principais são sem compressão — e o que a compressão muda

`restBytes`/`grpcBytes` e a `ratio` de cada cenário são bytes **brutos**,
sem gzip. Uma API REST de produção normalmente comprime a resposta por
padrão, então a pergunta "e com gzip?" é a primeira que um leitor cético
faz — `restBytesGzip`, `grpcBytesGzip` e `gzipRatio` respondem:

| Cenário | ratio (bruto) | gzipRatio |
|---|---|---|
| A | 0,337 | 0,4837 |
| B | 0,3892 | 0,8229 |

No cenário B, a margem bruta de **2,57×** (1/0,3892) cai para **~1,22×**
(1/0,8229) depois do gzip — a maior parte da vantagem do Protobuf é coisa
que a compressão genérica já resolve, porque nomes de campo repetidos
(`"patientId"`, `"requesterCrm"`, ...) são exatamente o tipo de redundância
que o gzip captura bem.

Duas ressalvas importantes:

1. **O mecanismo continua sendo estrutural** (schema compartilhado), não um
   truque de compressão — isso não muda. O que muda é o quanto dele
   sobrevive depois que outra técnica já ataca o mesmo problema por outro
   caminho.
2. **O seed é sintético e repetitivo** — 5 médicos, 20 pacientes, 4
   convênios, 5 especialidades, todos reciclados a cada poucos exames. Isso
   deixa o JSON do cenário B artificialmente compressível (muita string
   repetida), o que infla o `gzipRatio` medido para mais perto de 1 do que
   dados reais de produção produziriam. A **direção** do achado (gzip
   encolhe muito a margem) é robusta; a **magnitude exata** (0,8229) não é
   — é mais um teto otimista para o quanto o gzip ajuda o JSON do que uma
   previsão de produção.

Curiosidade do cenário A: o protobuf de 62 bytes **cresce** para 74 bytes
depois do gzip (`grpcBytesGzip > grpcBytes`, testado explicitamente). Não é
bug do benchmark — o formato gzip tem overhead fixo de cabeçalho/rodapé
(~18-20 bytes) que supera o ganho de compressão em payloads tão pequenos. O
JSON do mesmo cenário ainda encolhe (184 → 153) porque tem mais
redundância textual (aspas, chaves, nomes de campo) para cortar.

## O envelope real do gRPC no cenário B

Somar 50 `Exam` serializados isoladamente (`grpcBytes` do cenário B,
`envelope.grpcBytesConcatenated`) não é a mensagem que o serviço de fato
devolve. `ListExamsResponse` embute os itens num campo `repeated Exam items`
mais um `int32 total` — cada item embutido paga um tag+length que o `Exam`
isolado, servindo de mensagem de topo, não paga.

| Leitura | Bytes | Razão contra `restBytes` (10.236) |
|---|---|---|
| Concatenação ingênua (`grpcBytesConcatenated`) | 3.984 | 0,3892 |
| `ListExamsResponse` real (`grpcBytesEnveloped`) | 4.091 | 0,3997 |

O envelope custa **107 bytes**. Mas o array que o REST nível 2 devolve
também não carrega `total` — então nenhuma das duas leituras é obviamente
"a" comparação certa; as duas ficam registradas em `results.json` para que
o leitor escolha.

## A assimetria dos nulos

O JSON paga por `"completedAt":null,"result":null` sempre que o exame não
está completo; o `optional` do proto3 omite o campo de graça quando ele não
está presente. É o comportamento correto dos dois stacks — o nível 2 do
REST realmente emite esses nulos — então isto é uma declaração do efeito,
não uma mudança no que os dois lados emitem de verdade.

- Cenário A (`EXM-00001`, não completo): os nulos custam **33 bytes**, que
  são **27%** da diferença de 122 bytes entre `restBytes` (184) e
  `grpcBytes` (62).
- Cenário B (50 exames, a maioria não completa): sem os nulos, a razão do
  JSON contra o Protobuf sobe de 0,3892 — ainda favorável ao Protobuf, mas
  entre 5,4 e 6,1 pontos de razão a menos de vantagem vêm só desses campos
  nulos, dependendo de **o quão fundo a remoção desce**:

  | Remoção | Razão | Campo em `results.json` |
  |---|---|---|
  | Recursiva (desce em nulos aninhados) | **0,4501** | `scenarioBRatioWithoutNulls` |
  | Só os dois campos de topo | **0,4436** | `scenarioBRatioWithoutNullsTopLevelOnly` |

  **O escopo da remoção não é um detalhe de implementação — é uma escolha
  que muda o número de forma visível.** `dropNulls` usa o *replacer* do
  `JSON.stringify`, que o motor invoca recursivamente para cada par
  chave/valor da árvore — então ele também some com `notes: null` dentro
  de `result`, não só com `completedAt`/`result` no próprio exame. Remover
  só os dois campos de topo (sem descer em `result`) dá 0,4436 em vez de
  0,4501. Os dois números estão certos; respondem perguntas ligeiramente
  diferentes sobre "o que conta como nulo". Por isso `nullFields` guarda as
  duas leituras — e um `note` próprio no `results.json` explica a diferença
  sem depender deste README ao lado.

## Onde a vantagem do Protobuf desaba: `map<string, double>`

Chave de mapa é **dado**, não schema — `"hemoglobin"`, `"fasting"`,
`"tsh"` trafegam por extenso nos dois lados, do mesmo jeito. Comparando um
exame sem `result` (`EXM-00001`) com o primeiro exame completo do seed
(`EXM-00004`, que tem um `ExamResult` com `values`, `notes` e
`reportedBy`):

| Exame | Razão (grpcBytes / restBytes) |
|---|---|
| `EXM-00001` (sem `result`) | 0,337 |
| `EXM-00004` (com `result`) | 0,4643 |

A razão sobe quase 13 pontos quando o map entra em jogo — é a prova, com os
dados do próprio benchmark, de que a vantagem do Protobuf vem de comprimir
**estrutura conhecida antecipadamente**, não dado arbitrário.

## Por que o Protobuf ganha — e o que isso significa

A vantagem não vem de inteiros em varint: no domínio deste benchmark, os
únicos varints são os enums (status, tipo); a carga numérica de verdade
(`result.values`, um `map<string, double>`) é `double` de 8 bytes fixos nos
dois protocolos — aqui o Protobuf não ganha nada por codificação, só paga
o custo da chave do map (ver seção acima).

A vantagem real vem de algo que não é truque de compressão: **o schema é
compartilhado, então os nomes dos campos não trafegam**. O JSON repete
`"patientId"` em cada objeto; o Protobuf envia o número do campo.

Essa é a propriedade da abordagem, não da serialização. É também o custo:
cliente e servidor precisam do mesmo `.proto`, e um contrato desalinhado
falha de formas mais difíceis de diagnosticar que um JSON com campo a mais.

Os enums contribuem pelo mesmo motivo. `EXAM_STATUS_REQUESTED` é um varint
de 1 byte no fio; `"requested"` são nove bytes mais aspas (11 ao todo).

## Resultado

Ver `results.json`. Reproduzir com `yarn benchmark:payload` — rodado duas
vezes, o arquivo não deve mudar (byte a byte, confirmado com `diff`).

## O custo do HATEOAS

O nível 3 do REST acrescenta `_links` sobre o nível 2. Em vez de medir isso
num exame só — `EXM-00001` sozinho dá 121,2%, que fica no decil superior da
distribuição real e seria lido como regra — `hateoasCost` mede os **200**
exames do seed e reporta a distribuição:

| Estatística | Valor | Exame |
|---|---|---|
| Mínimo | 42,4% | `EXM-00036` |
| Máximo | 127,8% | `EXM-00194` |
| Média | 103,8% | — |
| Mediana | 121,5% | — |

Achado interessante, verificado exame a exame: `EXM-00036` é **completo**
(`status: 'completed'`) — tem o corpo maior (ganha `completedAt` e um
`result` inteiro, inclusive `notes`) e uma transição a menos (0 em vez de
1, porque `completed` é estado terminal — 2 links em vez de 3). Corpo
maior no denominador e menos bytes de link no numerador fazem o custo
percentual do HATEOAS cair exatamente para exames completos.

`EXM-00194`, o máximo, está `collected` — corpo pequeno (sem `result`,
`completedAt: null`) e 3 links, um deles com `targetStatus: "in_analysis"`
(11 caracteres, o mais longo dos três valores possíveis de transição).
Corpo pequeno no denominador e o link mais "caro" no numerador — a mesma
mecânica do mínimo, em sentido contrário.
