# API Styles Lab

[![CI](https://github.com/lu-fragoso/api-styles-lab/actions/workflows/ci.yml/badge.svg)](https://github.com/lu-fragoso/api-styles-lab/actions/workflows/ci.yml)

> O mesmo recurso exposto em quatro estilos de API, medido lado a lado.
> **Status: terminado.** Os quatro estilos implementados — REST nos quatro níveis de Richardson, gRPC, GraphQL e WebSocket —, com **quatro medições versionadas**: bytes de payload, idas e voltas da visão composta, ciclos até descobrir uma mudança de estado e latência p50/p95 sob carga. O veredito está em [`docs/adr-001-escolha-de-estilo-de-api.md`](docs/adr-001-escolha-de-estilo-de-api.md) — escolha por fluxo, com o campo do `results.json` que sustenta cada uma, o que foi abandonado ao escolher e o que revogaria cada decisão.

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
| "Resultado ficou pronto" | **WebSocket** | O servidor empurra: **24** requisições de polling contra **3** mensagens — medido, não estimado. E o polling que pergunta menos para gastar menos deixa de ver **2 das 3** transições |

Um recurso só, quatro fluxos, quatro vencedores diferentes.

**Repare na coluna "Razão": nenhuma das quatro diz "mais rápido".** A escolha do gRPC para "solicitar exame" é de **força de contrato**, não de desempenho — e a medição de latência deste repositório **contradiria** uma justificativa de desempenho para ele, porque nesta bancada o gRPC tem a maior mediana em todas as comparações de **p50** de que participa, e a regra de indistinguibilidade nunca o coloca abaixo de nenhum outro estilo, em nenhuma das 16 comparações. (No p95 do cenário B quem tem a maior mediana é o GraphQL — a ressalva está no ADR, não omitida daqui.) O [`docs/adr-001`](docs/adr-001-escolha-de-estilo-de-api.md) tem uma seção só para isso.

## O controle metodológico

**Os quatro estilos compartilham o mesmo domínio e o mesmo seed de dados**, em `shared/` — entidades, ciclo de vida e garantia de determinismo estão em [`docs/dominio.md`](docs/dominio.md).

Este é o ponto mais importante do repositório. Se cada implementação tiver sua própria camada de dados, o benchmark mede **a camada de dados** e não o estilo de API — e a conclusão vira ruído com aparência de rigor. Com o domínio fixo, a única variável é o transporte. É a diferença entre medição e alegação.

## As quatro alternativas

| Pasta | Estilo | Status | O que demonstra |
|---|---|---|---|
| `01-rest/` | REST sobre HTTP | **Implementado** | Os quatro níveis do **Modelo de Maturidade de Richardson** — do nível 0 (sem convenção de URL) ao nível 3 (HATEOAS), cada nível num subdiretório |
| `02-grpc/` | RPC | **Implementado** | Contrato em Protocol Buffers sobre HTTP/2 — mesmo domínio e repositório dos quatro níveis REST, servido na porta 3010 |
| `03-graphql/` | GraphQL | **Implementado** | Contrato schema-first em SDL (`03-graphql/schema.graphql`) servido na porta 3020 — o cliente define a forma da resposta e a visão composta inteira cabe numa requisição. É também onde o **N+1** aparece, medido com e sem DataLoader |
| `04-websocket/` | WebSocket | **Implementado** | Canal full-duplex sobre uma única conexão TCP — upgrade em `/events` na porta 3030. É o único dos quatro que **não responde a perguntas** — e, por isso, o único que precisa compartilhar processo com quem produz o evento: a porta 3030 serve o canal **e** a superfície REST do nível 3 (ver "Como rodar"), e por isso o único que precisou de uma peça nova: um emissor de eventos em `shared/`, que não sabe que WebSocket existe, para que nenhum estilo de API dependa de outro |

## Como a decisão será medida

Opinião sem número é slide. Este repositório mede:

| Cenário | O que expõe |
|---|---|
| **A** — ler 1 exame | Linha de base; overhead puro de cada protocolo |
| **B** — listar 50 exames | Tamanho de payload (JSON vs Protobuf) |
| **C** — visão composta | Número de idas e voltas. É aqui que REST sangra e GraphQL justifica sua existência |
| **D** — notificar resultado | WebSocket contra polling REST: requisições, bytes e **ciclos** de atraso até a descoberta (ver "Terceiro número") — e o mesmo em **milissegundos** (ver "Quarto número") |

Métricas **publicadas**: bytes trafegados, número de idas e voltas, ciclos de atraso até a descoberta e **latência p50/p95 sob carga**. As três primeiras com artefato versionado e guarda de `git diff` no CI; a quarta com artefato versionado e **sem** guarda de diff, de propósito e com o motivo escrito — ver "Quarto número".

**Leia a ressalva de bancada antes de qualquer número de tempo:** sem banco, sem disco e sem rede, o que o relógio conta em [`benchmark/latency/`](benchmark/latency/README.md) é em boa parte overhead de framework. **Nenhuma das quatro escolhas da tabela acima se apoia em tempo** — e o cenário B mostra por quê: ali o lado que recebe menos bytes é o que termina mais tarde.

**"Uso de CPU" saiu desta lista, e não por esquecimento.** O k6 mede o cliente, não o servidor: ele não entrega CPU do processo sob teste. Medir direito exigiria instrumentar os serviços com `process.cpuUsage()` — código de produção que este lab não vai ganhar para um benchmark — e, ainda assim, a conta seria dominada por NestJS e V8: CPU de framework, não de protocolo. As quatro razões estão em [`benchmark/latency/README.md`](benchmark/latency/README.md). Uma linha que promete uma métrica que nenhum arquivo produz é pior que a ausência dela.

O cenário C é o que carrega o repositório. **Medido, ele não virou ordem de grandeza:** 5 requisições contra 1 e 6,1× em bytes — e o fator de bytes cai para quase nada quando os vieses saem (ver "Segundo número"). A frase que estava aqui antes prometia uma ordem de grandeza; a medição não entregou, e o texto segue o número.

Os resultados ficam versionados em `benchmark/`, com o script que os gerou. As quatro medições: a primeira (bytes serializados, Protobuf contra JSON) em [`benchmark/payload/`](benchmark/payload/README.md), a segunda (idas e voltas do cenário C, REST contra GraphQL, com o N+1 que o GraphQL cobra em troca) em [`benchmark/roundtrips/`](benchmark/roundtrips/README.md), a terceira (o custo de descobrir uma mudança de estado, polling contra push) em [`benchmark/notification/`](benchmark/notification/README.md) e a quarta (latência p50/p95 nos quatro cenários, com k6) em [`benchmark/latency/`](benchmark/latency/README.md). As três primeiras têm guarda de CI. Resultado sem script reproduzível não é medição, é alegação.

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
histórico inteiro do paciente (**10 exames para usar 3**, 6 de desperdício — o décimo é o próprio exame alvo) e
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

### Terceiro número

A terceira medição versionada: o custo de **descobrir** que um exame mudou de
estado, por polling REST contra push por WebSocket. Como nas duas anteriores, a
tabela lá em cima afirmava isso sem número — *"o servidor empurra; o cliente não
fica perguntando"* estava publicado desde antes de o WebSocket existir neste
repositório.

**A conclusão — e a razão não é ela.** Para enxergar **3 transições**, o cliente
REST mais rápido que este modelo permite gasta **24 requisições** e **8.450
bytes**, e ainda chega **1 ciclo atrasado** em cada uma; o push gasta **1
conexão, 3 mensagens, 345 bytes** e **0 ciclos** — 8× menos requisições e 24,5×
menos bytes. **Mas o achado é descontínuo, não proporcional: passado o espaço
entre as transições, o polling não chega atrasado — ele deixa de enxergar.** A
perda começa no intervalo **6** (1 das 3 transições) e chega a **2 das 3** no
intervalo 12.

E as duas curvas não coincidem, se cruzam: no intervalo 6 o cliente **ainda
desperdiça 25%** das requisições **e já perde** uma transição — paga pelos dois
defeitos ao mesmo tempo. O desperdício só zera no intervalo 8, quando a perda já
está instalada. Quem afinar o intervalo olhando só a taxa de desperdício atravessa
essa faixa sem ver.

| Descobrir 3 transições | Polling REST (intervalo 1) | Push por WebSocket |
|---|---|---|
| Requisições / mensagens | **24** | **3** |
| Bytes | **8.450** | **345** |
| Ciclos de atraso | **1, 1, 1** | **0, 0, 0** |
| Transições não enxergadas | **0** | **0** |

A manchete usa o intervalo **1** de propósito: é o caso mais favorável ao
polling, e qualquer intervalo maior melhora a comparação para o push. Os dois
lados também não são duas execuções parecidas com uma guarda conferindo depois
— a porta 3030 serve o gateway **e** a superfície REST do nível 3, então todos
os clientes deste relatório estavam ligados ao **mesmo** `PATCH`, no mesmo
processo, sobre o mesmo repositório.

O resto desta seção são as ressalvas. Como nas duas primeiras medições, elas vêm
depois da conclusão de propósito, e nenhuma delas é opcional.

**A unidade é o ciclo de polling, não o milissegundo, e isso não é detalhe de
implementação.** Nenhum campo do `results.json` vem de relógio — um que viesse
faria o `git diff --exit-code` do CI falhar a cada execução e mataria o guarda.
"Atraso zero" do push também não é afirmação sobre tempo: quer dizer que a
descoberta não foi agendada pelo cliente, porque o evento sai de dentro do
próprio `PATCH`. **Quanto isso custa em milissegundos esta medição não responde,
e não finge responder** — é o que o benchmark de latência em k6 existe para
fazer.

**A maior das ressalvas é a descontinuidade, e ela só aparece porque a varredura
inteira foi publicada em vez de um ponto.** O intervalo é o parâmetro livre, e
quem o escolhe escolhe o resultado:

| Intervalo | Requisições | Sem novidade | Bytes | Atraso por transição | Não enxergadas |
|---|---|---|---|---|---|
| **1** | **24** | 83,33% | 8.450 | 1, 1, 1 | 0 |
| 2 | 12 | 66,67% | 4.225 | 1, 1, 1 | 0 |
| 3 | 8 | 50,00% | 2.880 | 2, 1, 3 | 0 |
| 4 | 6 | 33,33% | 2.160 | 3, 3, 3 | 0 |
| 6 | 4 | 25,00% | 1.439 | —, 1, 3 | **1** |
| 8 | 3 | 0% | 1.127 | —, 3, 7 | **1** |
| 12 | 2 | 0% | 719 | —, —, 3 | **2** |
| **push** | **3 mensagens** | 0% | **345** | **0, 0, 0** | **0** |

O espaço entre transições é de **4 ciclos**. Até o intervalo 4 nada se perde:
perguntar menos custa menos e descobre mais tarde, que é o trade-off que todo
mundo espera. Do 6 em diante o trade-off muda de natureza — o cliente **nunca
vê** o estado intermediário, porque o seguinte já o substituiu antes da próxima
pergunta. No intervalo 12 ele enxerga **um** dos três estados por que o exame
passou. O push não aparece na varredura porque **ele não tem intervalo**: a
linha dele é a mesma em todas.

**Daí a diferença que a contagem de bytes não mostra: polling entrega estado,
push entrega transições.** Um cliente que precise saber que o exame *passou
por* `collected` — uma auditoria, uma régua de SLA, uma fila de trabalho — não
consegue isso de polling a intervalo nenhum, por mais barato que seja. Não é
questão de perguntar mais vezes: é que a pergunta devolve onde o recurso
**está**, nunca por onde ele **andou**.

**E o desperdício anda ao contrário da descoberta.** No intervalo 1, **20 das 24
perguntas** não trouxeram novidade nenhuma — **83,33%**, o número que torna o
polling indefensável à primeira vista. No intervalo 12 o desperdício é **0%**: o
cliente fica eficiente, cada pergunta traz novidade, e ele perde **dois terços**
das transições. Publicar só a taxa de desperdício seria publicar a metade
favorável do achado, e um teste fixa a monotonia das duas colunas em sentidos
opostos. (A primeira pergunta de cada cliente é **linha de base**: não revela
mudança nenhuma, mas também não é desperdício — é como ele descobre onde o exame
está —, e fica contada à parte para não inflar a taxa em uma unidade.)

**O atraso de 1 ciclo é piso, não acaso.** O modelo põe a mudança logo *depois*
da pergunta daquele ciclo, e essa é a sua única suposição. Em vez de argumentar
sobre ela, ela foi medida: o mesmo intervalo 4 em quatro alinhamentos dá atraso
de **1, 2, 3 ou 4** ciclos conforme a fase, com média **2,5** — isto é,
`(intervalo + 1) / 2`. Dentro dessa varredura, que roda no intervalo **4**, o deslocamento 0 dá **3** ciclos e o deslocamento 2 daria 1 — nada disso vale para a manchete, que usa o intervalo 1: a
escolha de fase não foi feita a favor da conclusão. **E no intervalo 1 não
existe liberdade de fase** — todo ciclo é ciclo de pergunta, o atraso é sempre
exatamente 1, e nenhum alinhamento o zera.

**Quase metade dos 8.450 bytes do polling não é polling, é HATEOAS.** A 3030
serve a superfície do nível 3, então cada corpo carrega `_links`. Projetando as
mesmas 24 respostas sem eles, o polling cairia para **4.424 bytes** — **4.026**
são HATEOAS, que já tem medição própria em `benchmark/payload/`. **Mesmo
descontando tudo**, a razão fica em **0,078**: **12,8×** menos bytes para o
push, contra os 24,5× do número bruto. Do outro lado, os 345 bytes do push
**incluem** o `subscribe` (20) e o `subscribed` (21) — a conexão não entra de
graça na comparação.

**Os bytes são só corpo nos dois lados**, sem cabeçalho HTTP e sem frame de
WebSocket, como nas duas medições anteriores. **Esse recorte corre contra o
push**, e está quantificado: o polling paga **24** pares de cabeçalhos e o push
paga **1**, no upgrade. Contá-los aumentaria a margem do push; a comparação sem
eles é a conservadora.

**Com 10 clientes as duas contas multiplicam por 10 — o push não é mágico
aqui.** São **240** requisições e **84.500** bytes contra **30** mensagens e
**3.450** bytes, e as razões não se mexem. **O que não multiplica é a leitura da
origem:** o polling lê o repositório uma vez por pergunta e por cliente
(**240**), e o push lê uma vez por transição, dentro do próprio `PATCH`
(**3**). Com uma condição que o plano não previu: isso vale para inscritos **sem
filtro**. O gateway resolve `patientId` lendo o exame, então 10 inscritos
filtrados custam **30** leituras de entrega — 1 por evento por cliente — contra
**0** sem filtro, medido por recorte controlado que varia só o filtro. Continua
muito abaixo das 240 do polling, mas a afirmação precisa carregar a condição.

**E a ressalva obrigatória, a que falta em quase todo material sobre o tema: o
custo que o push cobra não aparece em nenhum destes números.** Ele ganha esta
dimensão com folga porque **move o custo para outro lugar** — e o polling não
tem nenhum dos problemas abaixo, que é por que ele continua existindo:

| O que o push cobra | Fixado por teste? |
|---|---|
| **Conexão com estado**: o servidor passa a ter memória por cliente, uma inscrição por conexão, criada no `subscribe` e cancelada no `disconnect` | **Sim** — o spec do gateway conecta e desconecta **5** vezes e assere que a contagem de listeners volta ao que era |
| **O evento perdido no intervalo**: um emitido antes de o cliente conectar não chega, e nada no servidor guarda o que ele perdeu. Quem reconecta descobre a perda pelo salto na `sequence` — descobre **que** perdeu, não **o que** | **Sim** — e o teste assere o salto |
| **O cliente offline simplesmente não recebe.** Não há fila, não há retentativa, não há entrega garantida | Implícito nos dois primeiros; sem teste próprio |
| **Backpressure com um cliente lento**: o gateway chama `send()` sem olhar `bufferedAmount`, e um consumidor que não drena enche o buffer do servidor | **NÃO. Nada neste repositório exercita isso** |

**O backpressure é a única linha que nenhum teste toca, e dizê-lo é o ponto.**
O cliente offline também não tem teste próprio, mas ele é consequência direta
das duas primeiras linhas — quem não está conectado não tem inscrição, e não há
nada guardado para lhe entregar depois. O backpressure não é consequência de
nada: é ausência. O artefato publica a lista de custos não-fixados num campo
próprio (`connectionCost.notPinned`), e um teste assere que ela tem
**exatamente um** item e que esse item é este. Implicar cobertura que não existe
seria o defeito que esta ressalva existe para não ter.

**O polling paga em largura de banda e em atraso, que são caros e visíveis. O
push paga em estado, reconexão e entrega, que são baratos até não serem.**

Reproduzir: `yarn benchmark:notification` — o CI roda este comando e falha se o
`results.json` versionado ficar desatualizado, como já faz com os das duas
primeiras medições. Método, o modelo de tempo e sua única suposição, a varredura
de fase, a barreira que impede o benchmark de pendurar em vez de falhar, e cada
ressalva acima uma a uma, em
[`benchmark/notification/README.md`](benchmark/notification/README.md).

### Quarto número

A quarta e última medição versionada: **latência p50 e p95, sob carga**, nos quatro cenários, com k6. É a única das quatro em que a ressalva vem **antes** da conclusão — aqui o risco de o leitor interpretar mal é maior que o de ele não chegar ao número.

**A ressalva de bancada, primeiro, porque ela decide o que estes números significam.** Os repositórios são em memória: não há banco, não há disco, não há rede — k6 e serviços rodam na mesma rede de containers. O trabalho por requisição é achar um objeto num `Map` e serializá-lo. **O que o relógio está contando é, em boa parte, overhead de framework e de loopback, não "o protocolo".** Logo: nada aqui responde sobre **produção** (com um banco no caminho, a latência de I/O domina e a diferença entre protocolos vira ruído), nada responde sobre **rede** (sem RTT, a vantagem de 1 ida e volta contra 5 fica invisível), nada responde sobre **concorrência alta** (10 usuários virtuais nos cenários A, B e C, e **um** no D) e nada responde sobre **outra máquina**.

**E este é o único `results.json` do repositório sem `git diff --exit-code` no CI.** Tempo de parede não reproduz: rodar duas vezes dá dois arquivos diferentes, sempre. Um guarda de diff sobre p95 falharia em toda execução e treinaria quem mantém a recommitar o artefato por reflexo — que é como um guarda deixa de proteger. A resposta não foi afrouxar o guarda, foi **separar os artefatos**. No lugar dele, cinco dispositivos implementados: **5 repetições** em processos k6 separados e intercaladas em rodadas; **mediana com intervalo min–max** ao lado de todo número, nunca um p95 sozinho; **regra de indistinguibilidade aplicada em código** e testada sobre dados fixos; **afirmação ordinal, nunca cardinal**; e o **ambiente gravado no artefato**. Mais um sexto, que é o que fecha o laço: um teste lê o `results.json` publicado e o README do benchmark e **falha se eles divergirem** — toda comparação publicada precisa ter a sua frase lá, palavra por palavra.

**A conclusão, em quatro linhas — e três delas contrariam o que se esperaria:**

| Cenário | p50, mediana das 5 repetições | O que esta bancada separou |
|---|---|---|
| **A** — ler 1 exame | REST nível 2 **1,048** ms · GraphQL **1,945** · gRPC **2,665** | REST abaixo dos outros dois em 5 de 5; o gRPC tem a **maior mediana**, mas a regra **não o separa** do GraphQL |
| **B** — listar 50 exames | REST nível 2 **2,363** ms · GraphQL **6,919** · gRPC **7,904** | REST abaixo dos outros dois em 5 de 5; e aqui a regra separa também GraphQL de gRPC, com o GraphQL abaixo em 5 de 5 |
| **C** — visão composta | GraphQL **2,527** ms · REST nível 2 **4,581** | GraphQL abaixo em 5 de 5 — a **ordenação** de 5-contra-1 se mantém, a **magnitude** não |
| **D** — notificação | push **1,000** ms · polling de 50 ms **51,000** · polling de 500 ms **501,000** | push abaixo de todos em 5 de 5; **com e sem keep-alive é indistinguível** |

**O cenário B é o resultado mais útil dos quatro, e ele inverte o primeiro número deste README.** Listando os mesmos 50 exames, o cliente k6 recebeu **8.296.443** bytes do gRPC contra **20.952.000** do REST nível 2 — e **o lado que recebeu menos bytes é o que terminou mais tarde**, em 5 de 5 repetições. Sem rede, mover alguns kilobytes a mais pelo loopback custa quase nada; o que custa é construir e serializar 50 mensagens Protobuf e atravessar a pilha HTTP/2. **É a evidência de que `benchmark/payload/` mede uma dimensão que esta bancada não enxerga** — e ler qualquer um dos dois sozinho produz a conclusão errada, nos dois sentidos.

**O cenário C diz a mesma coisa sobre o segundo número.** A ordenação que a contagem de idas e voltas sugere se mantém — GraphQL abaixo do REST em 5 de 5 —, mas 5 requisições contra 1 é uma razão de **contagem**: ela vira tempo multiplicada pelo RTT, e aqui o RTT é zero. Transportar a magnitude de uma medição para a outra é o erro, e é exatamente a correção aplicada ao `hospital-integration` em 24/12.

**E o cenário D confirma o terceiro número sem acrescentar achado nenhum — ele acrescenta a unidade.** O atraso do polling é o intervalo que alguém escolheu, mais aproximadamente uma requisição; o achado forte continua sendo o de lá, que é independente de tempo: passado o vão entre transições, o polling **deixa de enxergar**. O que o relógio acrescentou de novo foi a resposta a uma objeção: o polling foi medido **com e sem keep-alive**, e os quatro pares, comparados em duas estatísticas cada, saem **indistinguíveis** nas oito comparações — o `connect` existe e está medido, mas **não é de onde vem a diferença entre os dois estilos**. A diferença vem de o push não ter intervalo nenhum.

**A afirmação aqui é ordinal, nunca cardinal.** "O gRPC ficou abaixo do REST nível 2 nesta bancada em 5 de 5 repetições" é publicável; "o gRPC é 23% mais rápido" não é — e um teste varre o README do benchmark recusando afirmação de percentual ou fator de velocidade. Quando a diferença entre duas medianas não supera a maior das duas dispersões, o resultado sai como **"indistinguível nesta bancada"**, e a regra está em código (`benchmark/latency/aggregate.ts`), testada sobre dados fixos, inclusive nos dois casos-limite.

**"Uso de CPU" saiu desta lista, e não por esquecimento.** O k6 mede o cliente, não o servidor: ele não entrega CPU do processo sob teste. Medir direito exigiria instrumentar os serviços com `process.cpuUsage()` — código de produção que este lab não vai ganhar para um benchmark — e, ainda assim, a conta seria dominada por NestJS e V8: CPU de framework, não de protocolo. As quatro razões estão em [`benchmark/latency/README.md`](benchmark/latency/README.md). Uma linha que promete uma métrica que nenhum arquivo produz é pior que a ausência dela.

Reproduzir: `yarn benchmark:latency`. Diferente das outras três medições, **rodar duas vezes produz dois arquivos diferentes** — é o comportamento esperado, e é por isso que o artefato publica dispersão ao lado de cada número e que o CI não tem `git diff` aqui. A execução completa leva da ordem de vinte a trinta minutos. O método, as guardas de "mesmos dados" contra os outros três artefatos, o que não se aplica a cada estilo e cada ressalva acima, uma a uma, em [`benchmark/latency/README.md`](benchmark/latency/README.md).

## A decisão registrada

O veredito está em [`docs/adr-001-escolha-de-estilo-de-api.md`](docs/adr-001-escolha-de-estilo-de-api.md): contexto, as opções consideradas — **incluindo "um estilo só para tudo", que é a que a maioria dos projetos adota por omissão e que estas quatro medições descartam** —, a escolha por fluxo, e **o que foi abandonado ao escolher**. Esta última parte é a que normalmente falta, e é a única que prova que houve trade-off e não preferência.

Três propriedades daquele documento, e elas são o ponto:

- **Cada recomendação cita o campo do `results.json` que a sustenta** — e diz, quando é o caso, que **não há medição atrás dela**. "Solicitar exame" em gRPC é exatamente esse caso: nenhum dos quatro benchmarks mede um caminho de escrita em gRPC, e o ADR declara isso em vez de deixar a escolha parecer medida.
- **Cada escolha vem com a condição que a revogaria** — um banco no caminho, uma rede real com RTT, mil clientes — e com o nome da medição que teria de ser refeita. Decisão sem condição de revogação é preferência com aparência de método.
- **A contradição mais incômoda está declarada, não escondida:** a tabela de abertura deste README dá "solicitar exame" ao gRPC, e a medição de latência diz que o gRPC nunca aparece abaixo de ninguém nesta bancada — inclusive no cenário onde a vantagem de bytes dele é maior. A razão da escolha nunca foi velocidade, e o ADR diz isso com todas as letras.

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
- [x] `04-websocket` — canal de eventos: gateway em `/events` na 3030, sobre o emissor de `shared/events`
- [x] `benchmark/notification` — a terceira medição: polling contra push, e o que o push cobra em troca, versionada
- [x] `benchmark/latency` — a quarta medição: os 4 cenários em k6, p50 e p95 com dispersão, versionada e **declaradamente fora** do guarda de diff
- [x] `docs/adr-001` — decisão final: escolha por fluxo, o que foi abandonado ao escolher e o que revogaria cada decisão
- [x] `docker-compose.yml` — subir tudo com um comando, sete serviços (quatro REST + gRPC + GraphQL + WebSocket)

Fechado pelos três critérios da §2.3 do spec: **os quatro estilos implementados**, **o domínio compartilhado** entre eles e **quatro benchmarks com número versionado, gerado por script reproduzível** — com a ressalva, escrita e implementada, de que o quarto reproduz a *agregação* e não a *medição*.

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

Sobem **sete** serviços simultaneamente — os quatro níveis de maturidade
REST, o gRPC, o GraphQL e o WebSocket:

| Serviço | Porta | Característica |
|---|---|---|
| REST nível 0 | 3000 | Endpoint único (`POST /api`); HTTP como túnel, a ação vai no body |
| REST nível 1 | 3001 | Recursos com URL própria (`/exams/list`, `/exams/get`); verbo único (POST) |
| REST nível 2 | 3002 | Verbos HTTP e códigos de status corretos (GET/POST/PUT/PATCH/DELETE) |
| REST nível 3 | 3003 | HATEOAS: cada exame expõe `_links` com as transições de estado disponíveis — e todo link anunciado resolve |
| gRPC | 3010 | Contrato Protocol Buffers (`02-grpc/exams.proto`); três métodos — `GetExam`, `ListExams`, `RequestExam` |
| GraphQL | 3020 | Contrato SDL (`03-graphql/schema.graphql`); endpoint único `POST /graphql`, e a forma da resposta é do cliente |
| WebSocket **+ REST nível 3** | 3030 | Upgrade em `/events`: o servidor empurra `exam.status_changed`, o cliente não pergunta. **A porta não é só WebSocket** — ela serve também `/exams` e `/patients` do nível 3, porque quem publica o evento e quem o empurra precisam do mesmo processo (ver `04-websocket/app.module.ts`). O `PATCH` que produz o evento é o **desta** porta; o da 3003 muda o estado de outro processo |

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

O WebSocket sobe junto na 3030, e é o único dos quatro que **não responde a
perguntas**. Não existe `curl` que sirva: o cliente abre a conexão, manda uma
mensagem de inscrição e depois fica calado — quem fala é o servidor. São dois
terminais de propósito, porque essa é a forma do estilo.

Primeiro terminal, o assinante (`ws` já é dependência do repositório, então o
`node -e` roda sem hook de TypeScript):

```bash
yarn start:websocket   # ws://localhost:3030/events, sem Docker

node -e "
  const { WebSocket } = require('ws')
  const socket = new WebSocket('ws://localhost:3030/events')
  socket.on('open', () => socket.send(JSON.stringify({ type: 'subscribe' })))
  socket.on('message', (data) => console.log(data.toString()))
"
```

Ele imprime a confirmação e **para**:

```
{"type":"subscribed"}
```

Segundo terminal, quem muda o estado — e repare que é o `PATCH` do **nível 3**,
na 3030, não na 3003: a mesma porta serve as duas superfícies porque quem
publica o evento e quem o empurra precisam do mesmo processo.

```bash
curl -X PATCH http://localhost:3030/exams/EXM-00001/status \
  -H 'Content-Type: application/json' -d '{"status":"collected"}'    # 200

curl -X PATCH http://localhost:3030/exams/EXM-00001/status \
  -H 'Content-Type: application/json' -d '{"status":"completed"}'    # 400 - ilegal a partir de `collected`

curl -X PATCH http://localhost:3030/exams/EXM-00001/status \
  -H 'Content-Type: application/json' -d '{"status":"in_analysis"}'  # 200

curl -X PATCH http://localhost:3030/exams/EXM-00002/status \
  -H 'Content-Type: application/json' -d '{"status":"in_analysis"}'  # 200 - outro paciente
```

O que o primeiro terminal imprimiu, sem ter perguntado nada:

```
{"type":"subscribed"}
{"type":"exam.status_changed","examId":"EXM-00001","from":"requested","to":"collected","sequence":1}
{"type":"exam.status_changed","examId":"EXM-00001","from":"collected","to":"in_analysis","sequence":2}
{"type":"exam.status_changed","examId":"EXM-00002","from":"collected","to":"in_analysis","sequence":3}
```

**Quatro `PATCH`, três eventos.** O `400` não emitiu nada, e a `sequence` é o
que prova: ela vai de 1 a 2 sem buraco. A emissão acontece **depois** de a
transição ser aceita, nunca antes — um evento anunciando uma mudança que o
servidor recusou seria pior que evento nenhum.

Repare também no que **não** está ali: nenhum timestamp. O evento carrega
`sequence`, e o motivo está em [`docs/dominio.md`](docs/dominio.md), na seção
"O canal de eventos".

A inscrição aceita um filtro por paciente. Um terceiro terminal, conectado
desde antes do primeiro `PATCH`:

```bash
node -e "
  const { WebSocket } = require('ws')
  const socket = new WebSocket('ws://localhost:3030/events')
  socket.on('open', () => socket.send(JSON.stringify({ type: 'subscribe', patientId: 'PAT-0002' })))
  socket.on('message', (data) => console.log(data.toString()))
"
```

Ele viu a mesma execução e recebeu **um** evento dos três:

```
{"type":"subscribed","patientId":"PAT-0002"}
{"type":"exam.status_changed","examId":"EXM-00002","from":"collected","to":"in_analysis","sequence":3}
```

Duas coisas nessa saída. A confirmação **ecoa o filtro em vigor** — sem o eco,
um `patientId` escrito errado seria indistinguível de um filtro aplicado, e o
cliente veria menos eventos sem saber por quê. E a `sequence` chega em **3**,
não em 1: ela é global e monotônica, então ela diz a um cliente **que** ele não
viu alguma coisa, nunca **o que**. É a mesma propriedade que um cliente usa
depois de reconectar — e é metade da ressalva que o "Terceiro número" carrega.

Mensagem malformada é **recusada; a conexão, não**. Três mensagens numa única
conexão — duas inválidas e um `subscribe` válido em seguida:

```bash
node -e "
  const { WebSocket } = require('ws')
  const socket = new WebSocket('ws://localhost:3030/events')
  socket.on('open', () => {
    socket.send('nao sou json')
    socket.send(JSON.stringify({ type: 'subscribe', patientId: 42 }))
    socket.send(JSON.stringify({ type: 'subscribe' }))
  })
  socket.on('message', (data) => console.log(data.toString()))
"
```

```
{"type":"error","reason":"message is not valid JSON"}
{"type":"error","reason":"patientId must be a non-empty string, got: number"}
{"type":"subscribed"}
```

Fechar o socket no primeiro erro transformaria um erro de digitação de um
cliente em perda de eventos. E recusar **em silêncio** seria pior ainda: do
lado do cliente, uma mensagem ignorada é indistinguível de uma conexão morta.

Testes: `yarn test` (307 testes)

O `yarn test` é também o guarda da prosa deste repositório, e não só do código. Ele compara o `results.json` do benchmark de latência com o README ao lado — toda comparação publicada precisa ter a sua frase lá, palavra por palavra, nos quatro cenários — e compara o [`docs/adr-001`](docs/adr-001-escolha-de-estilo-de-api.md) e a seção "Quarto número" acima com os quatro artefatos, campo a campo. Regenerar uma medição e esquecer de atualizar o texto deixa o CI vermelho. É a resposta ao defeito que este projeto já teve três vezes: **prosa é onde o `git diff` não alcança.**
