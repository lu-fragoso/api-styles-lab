# ADR-001 — Qual estilo de API cada fluxo pede

**Status:** aceito · **Data:** 24/12/2026 · **Decide por:** `api-styles-lab` ·
**É citado por:** [`hospital-integration`](../../hospital-integration)

Este documento é a razão de o repositório existir. As quatro medições que ele
cita estão versionadas em `benchmark/`, com o script que as gerou, e **cada
recomendação abaixo aponta para o campo do `results.json` que a sustenta — ou
declara que não há medição atrás dela.**

---

## O escopo desta decisão, antes de qualquer recomendação

Esta não é uma ressalva de rodapé. É a condição de validade de tudo o que vem
depois, e um leitor que a pule vai extrapolar errado.

| Dimensão | O que este repositório tem |
|---|---|
| Domínio | **um** — exame laboratorial (`shared/domain`, [`docs/dominio.md`](./dominio.md)) |
| Dados | **um** seed determinístico: 200 exames, 20 pacientes, 5 médicos, 4 status |
| Persistência | **nenhuma** — repositórios em memória (`shared/repositories/`) |
| Rede | **nenhuma** — `localhost` e rede de containers; RTT zero |
| Concorrência | **dezenas** de usuários virtuais (10 nos cenários A, B e C; **1** no D) |
| Máquina | uma só, gravada em `benchmark/latency/results.json` → `environment` |

Consequências diretas, e as três valem para o documento inteiro:

- **Nada aqui responde sobre produção.** Com um banco no caminho, a latência
  de I/O domina e a diferença entre protocolos vira ruído.
- **Nada aqui responde sobre rede.** Sem RTT, a vantagem de uma ida e volta
  contra cinco fica invisível no relógio — e é por isso que a medição de
  **contagem** é mais informativa sobre rede que a de **tempo**.
- **Nada aqui responde sobre escala.** Mil clientes conectados mudariam o
  custo do fluxo 4 de uma forma que nenhum arquivo deste repositório mediu.

As escolhas abaixo são, portanto, escolhas **para este domínio e sob estas
condições**, com as condições de revogação explicitadas no fim de cada uma.

---

## Contexto

Quando um sistema precisa expor dados para outro, a pergunta não é "REST ou
GraphQL?". É **qual estilo cada fluxo pede**. Um fluxo de notificação em tempo
real e um fluxo de leitura cadastral têm exigências opostas, e tratar os dois
com a mesma ferramenta é onde a maioria das integrações começa a apodrecer.

Para que a comparação fosse sobre o **estilo** e não sobre o domínio, o mesmo
recurso foi implementado quatro vezes sobre **o mesmo `shared/domain`, os
mesmos repositórios e o mesmo seed**. Com a camada de dados fixa, a única
variável é o transporte. É a diferença entre medição e alegação — e é também o
que permite que os números abaixo sejam comparados entre si.

---

## As opções consideradas

Cinco, contando a que quase todo projeto adota por omissão.

| Opção | O que ela é | Por que não serve para tudo |
|---|---|---|
| **REST nível 2** | Recursos com URL, verbos HTTP e códigos de status | Não compõe: a visão composta custa **5** requisições (`roundtrips → httpRoundtrips.rest`). Não tem ordenação: o cliente busca **10** exames para usar **3** (`roundtrips → historyWindow`) |
| **REST nível 3 (HATEOAS)** | O nível 2 mais `_links` com as transições válidas | Custa payload: de **42,4%** a **127,8%** sobre o nível 2, em distribuição **bimodal** (`payload → hateoasCost.groups`) |
| **gRPC** | Contrato Protobuf sobre HTTP/2, três RPCs unárias | Não responde a navegador, não compõe (não há `PatientsService`), e **nesta bancada ele nunca aparece como o mais rápido** — ver a seção própria adiante |
| **GraphQL** | Um endpoint, um verbo, a forma da resposta é do cliente | Cobra o N+1: **51** chamadas ao repositório contra **2** com DataLoader (`roundtrips → repositoryCalls.listWithNestedPatient`) |
| **WebSocket** | Canal full-duplex; o servidor empurra, o cliente não pergunta | **Não responde a perguntas.** O protocolo da 3030 só aceita `subscribe` e `unsubscribe` — não existe "ler um exame" ali |
| ~~**Um estilo só para tudo**~~ | A opção por omissão: padronizar e seguir | **Descartada pelos números abaixo.** Cada um dos quatro fluxos tem um estilo em que ele vence e outro em que sofre, e as quatro medições separam os estilos em dimensões **diferentes** — bytes, idas e voltas, ciclos até a descoberta e tempo local. Nenhuma ordenação única dos quatro estilos sobrevive às quatro |

A última linha é a decisão de fundo deste ADR, e as quatro abaixo são o
detalhamento dela.

---

## A decisão, fluxo a fluxo

### Fluxo 1 — Ler e listar exames → **REST nível 2**

**A escolha.** `GET /exams/:id` e `GET /exams?…` no nível 2 de Richardson.

**A medição que sustenta.** Esta é a única das quatro escolhas que o relógio
apoia, e apoia nos dois cenários de leitura:

| Medição | Campo | Resultado |
|---|---|---|
| Latência, ler um exame (p50) | `latency → scenarioA.styles.*.p50.median` | REST **1,048** ms · GraphQL **1,945** · gRPC **2,665** |
| Latência, listar 50 (p50) | `latency → scenarioB.styles.*.p50.median` | REST **2,363** ms · GraphQL **6,919** · gRPC **7,904** |
| Veredito ordinal | `latency → scenarioA.comparisons`, `scenarioB.comparisons` | REST nível 2 ficou **abaixo** dos outros dois em p50, em 5 de 5 repetições, nos dois cenários |

Afirmação ordinal, nunca cardinal — é a regra do benchmark, e ela vale aqui: o
que está publicado é que REST ficou abaixo em 5 de 5 repetições, não um
percentual de vantagem. A dispersão está ao lado de cada mediana no artefato.

**O que foi abandonado ao escolher.** Três coisas, e as três estão medidas:

1. **Bytes.** O mesmo recurso em Protobuf é menor: no cenário de 50 exames,
   **10.236** bytes de JSON contra **3.984** de Protobuf, razão **0,3892**
   (`payload → scenarios[1]`). Sob gzip nos dois lados a razão sobe para
   **0,8229**, e **1.384** dos **6.252** bytes de diferença — **22,1%** — não
   são do protocolo: vêm do hábito do nível 2 de emitir `"completedAt":null`
   (`payload → nullFields`). O que se abandona, descontado isso, é menor do
   que a tabela bruta sugere — mas não é zero.
2. **Contrato forte.** Nada no nível 2 impede um corpo malformado antes de ele
   chegar ao servidor. O `.proto` impede, em tempo de compilação no cliente.
3. **Expressividade de consulta.** O nível 2 **não tem parâmetro de
   ordenação**: pedir "os 3 exames mais recentes deste paciente" obriga o
   cliente a buscar o histórico inteiro e ordenar localmente — **10** exames
   para usar **3**, com **6** de desperdício — o décimo é o próprio exame alvo, que vem na listagem e não conta como desperdiçado (`roundtrips → historyWindow`). A
   alternativa óbvia (`?limit=4`) foi **executada** e devolve os exames mais
   **antigos** (`roundtrips → historyWindow.rejectedAlternativeIds`).

**Nível 2 e não nível 3, e por quê.** O HATEOAS custa entre **42,4%** e
**127,8%** de payload sobre o nível 2 (`payload → hateoasCost`), numa
distribuição **bimodal** — os 50 exames `completed` custam de 42,4% a 50,8%,
os outros 150 custam de 119,4% a 127,8%, e **não existe um único exame entre
os dois grupos**. Para leitura pura isso é custo sem contrapartida. **O nível
3 continua sendo a escolha certa para o cliente que segue transições de
estado** — e é a superfície sobre a qual o fluxo 4 foi medido, justamente por
isso.

---

### Fluxo 2 — Solicitar exame → **gRPC**

**A escolha.** `exams.ExamsService/RequestExam`, com o contrato de
`02-grpc/exams.proto`.

**A razão, e ela não é desempenho.** `RequestExam` não descreve um estado
final: nomeia uma **intenção do domínio**, com exatamente os parâmetros que a
intenção precisa. `RequestExamRequest` **não tem** campo `status` nem `result`
— um cliente não consegue nem compilar uma chamada que crie um exame já
concluído. Um `POST /exams` com corpo JSON solto não tem como recusar isso
antes de chegar ao servidor. Está descrito em
[`docs/dominio.md`](./dominio.md), seção "Por que `RequestExam` é um comando,
não um `POST`".

**A medição que sustenta esta escolha: NENHUMA.** Isso precisa estar escrito
com todas as letras. Nenhum dos quatro benchmarks mede um caminho de
**escrita** em gRPC:

| Benchmark | O que ele mede | Cobre "solicitar exame"? |
|---|---|---|
| `payload/` | bytes de `GetExam` e `ListExams` | **não** — só leitura |
| `roundtrips/` | a visão composta, REST contra GraphQL | **não** — gRPC nem participa |
| `notification/` | polling contra push sobre um `PATCH` | **não** — a escrita medida é REST |
| `latency/` | cenários A, B, C e D | **não** — o `PATCH` do cenário D é REST |

A escolha do gRPC para este fluxo é uma escolha de **força de contrato**,
apoiada na leitura do `.proto` e na seção correspondente de `dominio.md` — e
**não** num número deste repositório.

**O que foi abandonado ao escolher.** Quatro coisas:

1. **Desempenho, nesta bancada.** Ver a seção seguinte, que existe só para
   isso.
2. **Alcance.** Não há `curl`. Chamar o serviço exige um cliente gerado
   (`02-grpc/grpc-client.ts`), e um navegador não fala gRPC sem um proxy.
3. **A promessa de contrato é sobre forma, não sobre conteúdo.** `RequestExam`
   aceita `patient_id` e `requester_crm` **vazios** e cria o exame, enquanto o
   nível 2 do REST responde `400` quando o campo não vem — está registrado em
   [`docs/dominio.md`](./dominio.md), "O que o contrato gRPC ainda não
   garante". Quem valida conteúdo continua sendo código.
4. **Superfície.** Três RPCs contra as seis operações do nível 2 — de
   propósito, mas é menos.

---

### Fluxo 3 — Visão composta (exame + paciente + médico + 3 anteriores) → **GraphQL**

**A escolha.** `POST /graphql` com a consulta composta inteira, resolvida numa
requisição.

**A medição que sustenta.** Duas, e elas dizem coisas diferentes:

| Medição | Campo | Resultado |
|---|---|---|
| Idas e voltas | `roundtrips → httpRoundtrips` | REST **5** requisições · GraphQL **1** |
| Bytes de resposta | `roundtrips → bytes.rest`, `bytes.graphql` | **3.042** contra **500** (razão **0,1644**) |
| Latência local (p50) | `latency → scenarioC.styles.*.p50.median` | GraphQL **2,527** ms · REST **4,581** ms |
| Veredito ordinal | `latency → scenarioC.comparisons` | GraphQL ficou **abaixo** do REST nível 2 em p50 e em p95, em 5 de 5 repetições |

**O argumento é a contagem, não os bytes — e isso é uma correção.** Dos
**3.042** bytes do lado REST, **1.787** existem porque o nível 2 não tem
parâmetro de ordenação, e outros **770** são campos que o cliente não pediu.
Descontados os dois vieses, o REST entregaria **485** bytes contra os **500**
do GraphQL (`roundtrips → bytes.restWithOnlyRequestedFields`). **A vantagem de
bytes é quase toda de API, não de estilo.** O que sobra, e basta: **5
requisições viram 1.**

**E a magnitude dessa vantagem não transporta para o tempo.** No cenário C a
**ordenação** se mantém — GraphQL abaixo do REST em 5 de 5 repetições —, mas
as medianas são **2,527** ms contra **4,581** ms. Cinco requisições contra uma
é uma razão de **contagem**: ela vira tempo multiplicada pelo RTT, e nesta
bancada o RTT é zero. **As duas medições precisam ser lidas juntas, e nenhuma
autoriza a conclusão da outra.**

**O que foi abandonado ao escolher.** Três coisas, as três medidas:

1. **O N+1 é propriedade do estilo.**
   `{ exams(limit: 50) { id patient { name } } }` custa **51** chamadas ao
   repositório para **20** pacientes distintos, e **2** com DataLoader
   (`roundtrips → repositoryCalls.listWithNestedPatient`). O ganho de rede vem
   do estilo; o conserto do servidor **não vem junto**.
2. **O DataLoader cobra o seu preço.** Na visão composta ele derruba as
   chamadas de **5** para **4** e **sobe as linhas lidas** de **14** para
   **226** (`roundtrips → repositoryCalls.composedView`). Batching tem ponto
   de equilíbrio, e a visão composta fica abaixo dele.
3. **O código de status HTTP deixa de ser o canal de erro.** Um erro de regra
   de negócio volta com **HTTP 200** e um array `errors` no corpo — contra o
   `400` do REST e o `INVALID_ARGUMENT` do gRPC. Todo cliente precisa de
   tratamento próprio. Medido contra os três servidores em
   [`docs/dominio.md`](./dominio.md).

---

### Fluxo 4 — "O resultado ficou pronto" → **WebSocket**

**A escolha.** Canal de eventos em `ws://…/events`: o servidor empurra
`exam.status_changed`, o cliente não pergunta.

**A medição que sustenta — e ela não é de latência.** O argumento decisivo é
**estrutural**, e foi medido em ciclos, sem relógio nenhum:

| Medição | Campo | Resultado |
|---|---|---|
| Requisições para ver 3 transições | `notification → headline` | polling **24** requisições · push **3** mensagens |
| Bytes | `notification → headline` | **8.450** contra **345** (razão **0,0408**) |
| **Transições não enxergadas** | `notification → intervalSweep.rows[*].transitionsMissed` | no intervalo 6 o polling perde **1** das 3; no intervalo 12 ele enxerga **1** das 3 |

**É esta última linha que decide o fluxo, e ela é independente de tempo.**
Passado o vão entre transições, o cliente de polling não chega atrasado: ele
**nunca vê** o estado intermediário, porque o seguinte já o substituiu antes
da próxima pergunta. **Polling entrega estado; push entrega transições.** Um
consumidor que precise saber que o exame *passou por* `collected` — uma
auditoria, uma régua de SLA, uma fila de trabalho — não consegue isso de
polling a intervalo nenhum, por mais barato que seja.

**O que a medição de latência acrescentou foi a unidade, não o achado.** O
cenário D mediu em milissegundos o que aquela mediu em ciclos:

| Estilo | p50 de `discovery_delay` | Campo |
|---|---|---|
| push por WebSocket | **1,000** ms | `latency → scenarioD.styles.push.p50` |
| polling a cada 50 ms | **51,000** ms | `latency → scenarioD.styles.polling-50ms-keepalive-on.p50` |
| polling a cada 500 ms | **501,000** ms | `latency → scenarioD.styles.polling-500ms-keepalive-on.p50` |

**E ele respondeu a objeção óbvia contra o push.** A objeção é que o push tem
vantagem estrutural: a conexão dele já está aberta quando o evento acontece, e
parte do que o polling paga é estabelecer conexão. O polling foi medido **com
e sem keep-alive**, nos quatro intervalos, e o resultado é limpo: o `connect`
existe e está medido
(`latency → scenarioD.styles.polling-50ms-keepalive-off.extraReadings.pollConnectingMedian`
= **0,212** ms, contra **0,000** com keep-alive), mas **os quatro pares com e
sem keep-alive saem indistinguíveis** em p50 e em p95
(`latency → scenarioD.comparisons`). **O custo de conexão não é de onde vem a
diferença entre os dois estilos.** A diferença vem de o push não ter intervalo
nenhum — e isso é uma propriedade do estilo, não um parâmetro que alguém
afinou.

**O que foi abandonado ao escolher.** Quatro coisas, e três delas são
propriedade do estilo e não defeito desta implementação:

1. **Servidor sem estado.** O gateway passa a ter memória por cliente: uma
   inscrição por conexão, criada no `subscribe` e cancelada no `disconnect`.
   Fixado por teste em `04-websocket/events.gateway.spec.ts`.
2. **Entrega garantida.** Um evento emitido antes de o cliente conectar não
   chega, e nada no servidor guarda o que ele perdeu — não há replay, não há
   buffer, não há fila. Quem reconecta descobre a perda pelo salto na
   `sequence`: descobre **que** perdeu, nunca **o que**. Para saber o quê, ele
   volta a perguntar ao REST, que é o estilo que entrega estado.
3. **"O push lê a origem uma vez" só vale para inscritos sem filtro.** O
   gateway resolve o filtro `patientId` lendo o exame no repositório: 10
   inscritos filtrados custam **30** leituras de entrega contra **0** sem
   filtro (`notification → repositoryReads.filterCost`). Continua muito abaixo
   das **240** do polling com 10 clientes, mas a afirmação precisa carregar a
   condição.
4. **Backpressure, que é o único defeito de verdade da lista.** O gateway
   chama `send()` sem olhar `bufferedAmount`, e **nada neste repositório
   exercita isso** — está publicado como tal em
   `notification → connectionCost.notPinned`, com um teste que assere que a
   lista de custos não fixados tem exatamente um item e que esse item é este.

**O polling não tem nenhum dos quatro, e é por isso que ele continua
existindo.** O que ele tem em troca está na tabela acima.

---

## A contradição que este repositório precisa declarar: gRPC e desempenho

A tabela de abertura do [`README.md`](../README.md) diz que o **gRPC vence
"solicitar exame"**. A medição de latência deste mesmo repositório diz que **o
gRPC tem a maior mediana em todas as comparações de p50 de que ele participa,
e que a regra de indistinguibilidade nunca o coloca abaixo de nenhum outro
estilo, em nenhuma das 16 comparações**:

| Onde | Campo | O que diz |
|---|---|---|
| Cenário A, p50 | `latency → scenarioA.comparisons` | gRPC tem a **maior** mediana dos três. A regra o separa do REST nível 2 (abaixo em 5 de 5) e diz **indistinguível** contra o GraphQL — que, mesmo assim, ficou abaixo dele em 5 de 5 |
| Cenário A, p95 | `latency → scenarioA.comparisons` | REST nível 2 abaixo do gRPC em 5 de 5; gRPC e GraphQL **indistinguíveis** |
| Cenário B, p50 | `latency → scenarioB.comparisons` | gRPC tem a **maior** mediana (**7,904** ms contra **2,363** do REST), e aqui a regra o separa dos **dois** outros estilos |
| Cenário B, p95 | `latency → scenarioB.comparisons` | REST nível 2 abaixo do gRPC em 5 de 5; gRPC e GraphQL **indistinguíveis** — e aqui é o **GraphQL** que tem a maior mediana, não o gRPC |

**A ressalva da linha de cima é a razão de a afirmação acima falar de p50 e não
de "todos os cenários".** No p95 do cenário B o GraphQL fica acima do gRPC, e a
regra chama os dois de indistinguíveis. Uma versão anterior deste documento
dizia "maior mediana em todos os cenários" e estava errada por causa dessa
célula — erro que corria **contra** o gRPC, ao contrário dos três que este
repositório já publicou, e igualmente errado. O que sobrevive à conferência é o
que está escrito agora: maior mediana em todo p50, e nunca abaixo de ninguém em
comparação nenhuma.

**Esta tabela muda de execução para execução, e é por isso que a afirmação é
ordinal e carrega dispersão.** Entre a execução publicada no commit anterior e
a desta task, **três dos doze pares** dos cenários A e B trocaram de veredito
de indistinguibilidade — os três entre gRPC e GraphQL, e **nenhum deles pôs o
gRPC abaixo de alguém**. A instabilidade é real, está visível no `spread` ao
lado de cada mediana, e não mexe na leitura acima.

**E o cenário B é o caso incômodo, porque ele inverte o resultado de bytes
exatamente onde a vantagem de bytes é maior.** Listando os mesmos 50 exames, o
cliente k6 recebeu **8.296.443** bytes do gRPC contra **20.952.000** do REST
nível 2 (`latency → scenarioB.styles.*.extraReadings.dataReceivedBytes`) — **o
lado que recebeu menos bytes é o que terminou mais tarde**, em 5 de 5
repetições.

Sem rede, mover alguns kilobytes a mais pelo loopback custa quase nada; o que
custa é construir e serializar 50 mensagens Protobuf e atravessar a pilha
HTTP/2. Numa rede de verdade os bytes voltam a pesar — e **esta bancada não
tem como dizer quanto**.

**A consequência para este ADR, dita sem rodeio:**

> **O gRPC não foi escolhido por desempenho, e uma justificativa de desempenho
> para ele seria contradita pela própria medição deste repositório.** A razão
> da escolha é força de contrato (`RequestExamRequest` não tem como expressar
> um exame já concluído), e essa razão não depende de relógio nenhum.

Esconder isso seria exatamente o defeito que este projeto já corrigiu três
vezes: a estimativa de "~6 idas e voltas" que a medição derrubou para **5**, a
frase sobre "ordem de grandeza" em bytes que a medição não entregou, e o
"baixa latência" sem medição atrás que o `hospital-integration` publicava.
Prosa é onde o `git diff` não alcança, e é por isso que esta seção existe.

---

## O que revogaria cada decisão

Uma decisão arquitetural sem condição de revogação é preferência com aparência
de método. Para cada fluxo: o que mudaria a conclusão, e **qual medição teria
de ser refeita** para descobrir.

| Fluxo | O que revogaria | Medição a refazer |
|---|---|---|
| **1 — leitura, REST nível 2** | Uma rede real com RTT não nulo **e** listagens grandes: lá os **6.252** bytes de diferença param de ser de graça, e a vantagem de bytes do Protobuf passa a comprar tempo | `benchmark/latency/`, cenários A e B, com latência de rede injetada entre o k6 e os serviços; e `benchmark/payload/` contando **bytes de fio**, com cabeçalhos, e não só payload serializado |
| **1b — nível 2 e não nível 3** | Um cliente que navegue pelas transições em vez de conhecer as URLs: aí os até **127,8%** de payload do HATEOAS passam a comprar acoplamento a menos | `benchmark/payload/`, acrescentando um cenário que conte **requisições economizadas** pelo cliente que segue links, e não só os bytes que eles custam |
| **2 — comando, gRPC** | Qualquer um de três: (a) o fluxo passar a exigir validação de **conteúdo** que o `.proto` não expressa — hoje ele aceita `patient_id` vazio; (b) o consumidor passar a ser um navegador; (c) **desempenho** virar critério, e aí a bancada já responde "não" | Uma medição que **não existe**: latência e bytes de um caminho de **escrita** (`RequestExam` contra `POST /exams` contra `Mutation.requestExam`). Nenhum dos quatro benchmarks cobre escrita em gRPC |
| **3 — visão composta, GraphQL** | Um banco no caminho (o N+1 deixa de custar **51** chamadas baratas e passa a custar I/O), **ou** a visão composta caber num endpoint REST novo — o que reduziria as **5** requisições e dissolveria o argumento | `benchmark/roundtrips/` sobre repositório com persistência real, medindo tempo de consulta e não só contagem de chamadas; e `benchmark/latency/` cenário C com RTT, que é onde 5:1 vira tempo |
| **4 — notificação, WebSocket** | Duas: (a) o consumidor precisar só do **estado atual** e não do caminho — aí o polling volta, porque ele não tem nenhum dos quatro custos; (b) **milhares** de clientes conectados, onde a memória por conexão e o backpressure dominam | `benchmark/notification/`, com a varredura de clientes indo muito além dos 10 atuais, **mais** um cenário de backpressure que hoje não existe (`connectionCost.notPinned`) |

E uma condição que revogaria o ADR **inteiro**: medir em outra máquina. O
bloco `environment` de `benchmark/latency/results.json` existe para que essa
diferença fique visível antes de alguém comparar — dois números daquele
arquivo medidos em máquinas diferentes **não são comparáveis**.

---

## O que não tem medição atrás

Lista explícita, porque uma recomendação sem número e uma com número não podem
parecer a mesma coisa:

- **"Solicitar exame" em gRPC.** Nenhum benchmark cobre caminho de escrita em
  gRPC. A escolha é de contrato, lida do `.proto`.
- **Uso de CPU do servidor.** A promessa foi **retirada** do README e do spec,
  com quatro razões em `benchmark/latency/README.md`. O k6 mede o cliente; o
  caminho sem instrumentar mediria tempo ocioso; e mesmo medida, seria CPU de
  NestJS e do V8, não de protocolo.
- **Backpressure no canal de eventos.** Declaradamente não coberto.
- **Qualquer coisa em produção, com banco, com rede ou com milhares de
  clientes.** Ver o escopo, no topo.
- **Critérios que decidem projetos de verdade e não estão aqui:** curva de
  aprendizado da equipe, ferramental, observabilidade, versionamento de
  contrato e custo de manutenção. Nenhum deles foi medido, e nenhum deles
  entrou nas quatro escolhas acima.

---

## Consequências

- **Um sistema real deste domínio fala quatro estilos, não um.** É mais
  superfície para manter, mais ferramental e mais documentação — e é o custo
  aceito ao recusar a opção "um estilo só para tudo".
- **O domínio precisa ficar num lugar só.** Foi o controle metodológico deste
  lab (`shared/`) e passa a ser exigência de produção: quatro transportes
  sobre quatro cópias do domínio mediriam — e manteriam — quatro sistemas.
- **Cada escolha acima é citável pelo
  [`hospital-integration`](../../hospital-integration) pelo caminho no
  `results.json`**, e não pelo título deste documento. É isso que torna a
  decisão rastreável entre repositórios.
- **Três das quatro medições têm guarda de CI** (`git diff --exit-code`); a de
  latência, deliberadamente, não tem — e o motivo está escrito no workflow e
  em `benchmark/latency/README.md`.

---

## Referências — os quatro artefatos

| Medição | Artefato | README |
|---|---|---|
| Bytes serializados | `benchmark/payload/results.json` | [`benchmark/payload/README.md`](../benchmark/payload/README.md) |
| Idas e voltas e N+1 | `benchmark/roundtrips/results.json` | [`benchmark/roundtrips/README.md`](../benchmark/roundtrips/README.md) |
| Ciclos até a descoberta | `benchmark/notification/results.json` | [`benchmark/notification/README.md`](../benchmark/notification/README.md) |
| Latência p50/p95 | `benchmark/latency/results.json` — **sem guarda de diff, de propósito** | [`benchmark/latency/README.md`](../benchmark/latency/README.md) |

Os contratos dos quatro estilos, com o que cada um garante e o que cada um
ainda **não** garante, estão em [`docs/dominio.md`](./dominio.md).
