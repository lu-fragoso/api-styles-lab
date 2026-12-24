# Medição de notificação — polling REST contra push por WebSocket

Mede **o custo de descobrir que um exame mudou de estado**: quantas requisições,
quantos bytes e quantos ciclos de atraso cada estilo cobra para entregar a mesma
sequência de transições. O README raiz afirma *"'Resultado ficou pronto' →
WebSocket: o servidor empurra; o cliente não fica perguntando"* desde antes de o
WebSocket existir — este documento é o número que faltava atrás daquela frase.

## A conclusão, em quatro linhas

Para descobrir **3 transições** de um exame, o cliente REST **mais rápido que
este modelo permite** gasta **24 requisições** e **8.450 bytes**, e ainda chega
**1 ciclo atrasado** em cada uma. O cliente WebSocket gasta **1 conexão, 3
mensagens e 345 bytes**, e **0 ciclos**. São **8× menos requisições**, **24,5×
menos bytes** e todo o atraso eliminado — e **20 das 24 perguntas do polling não
trouxeram novidade nenhuma** (83,33%).

Com **10 clientes**, as duas contas multiplicam por 10 — **o push não é mágico
aqui**. O que não multiplica é a leitura da origem: **240 leituras do
repositório contra 3**.

E a ressalva que quase todo material sobre o tema omite: **o custo que o push
cobra não aparece em nenhum destes números.** A última seção o nomeia, inclusive
a parte dele que este repositório **não** tem fixada por teste.

| | Polling REST (intervalo 1) | Push por WebSocket | Campo em `results.json` |
|---|---|---|---|
| Requisições / mensagens | **24** | **3** | `headline.polling.requests`, `headline.push.messages` |
| Bytes | **8.450** | **345** | `headline.polling.bytes`, `headline.push.totalBytes` |
| Razão de bytes | — | **0,0408** | `headline.byteRatio` |
| Ciclos de atraso | **1, 1, 1** | **0, 0, 0** | `headline.polling.delayCycles`, `headline.push.delayCycles` |
| Sem novidade | **20** (83,33%) | **0** | `headline.polling.requestsWithNothingNew` |
| Transições não enxergadas | **0** | **0** | `*.transitionsMissed` |

## Escopo — o que não está medido, e a unidade

**Não há relógio nesta medição, e isso não é um detalhe de implementação.** A
seção "O problema do tempo" do plano proíbe milissegundo em artefato versionado
— um campo vindo de relógio faria o `git diff --exit-code` do CI falhar a cada
execução e mataria o guarda. A unidade aqui é o **ciclo de polling**, discreta e
determinística; quem quiser milissegundos multiplica pelo intervalo que escolher,
e o benchmark de latência em k6 (Plano 5) é onde medir tempo é o objetivo.

Um `measure.spec.ts` varre este diretório inteiro e falha se uma leitura de
relógio, `Math.random` ou um temporizador aparecerem em qualquer arquivo —
inclusive no próprio spec. Um segundo teste varre o `results.json` atrás de data
ISO e de epoch em milissegundos. A espera por mensagem é por evento, nunca por tempo.

Os bytes são **só o corpo**, dos dois lados: sem cabeçalho HTTP, sem frame de
WebSocket, como nas duas medições anteriores. **Esse recorte corre contra o
push**, e está quantificado: o polling paga **24** pares de cabeçalhos
(`connectionCost.pollingHttpExchanges`) e o push paga **1**, no upgrade
(`connectionCost.pushHttpExchanges`). Contá-los aumentaria a margem do push; a
comparação sem eles é a conservadora.

Os **3 `PATCH`** que produzem as transições (`connectionCost.transitionRequests`)
não entram em conta nenhuma: são o custo compartilhado que alimentou os dois
lados.

## O modelo de tempo, e a única suposição que ele faz

Um ciclo tem duas fases, nesta ordem:

1. **fase A** — os clientes de polling que estão de vez perguntam `GET /exams/:id`;
2. **fase B** — o mundo muda: o `PATCH` é aplicado, o evento é emitido, as
   mensagens saem.

**A ordem das fases é a única suposição do modelo, e ela não é neutra:** ela põe
a mudança logo *depois* da pergunta daquele ciclo. É o que faz o piso do polling
ser **um** ciclo de atraso, nunca zero. A ordem inversa daria zero — mas isso
seria a coincidência de ter perguntado no instante exato, não uma propriedade do
estilo.

Em vez de argumentar sobre essa escolha, ela foi **medida**: ver a varredura de
fase abaixo.

**E "atraso zero" do push não é uma afirmação sobre tempo.** Quer dizer: a
descoberta não foi agendada pelo cliente. O evento sai de dentro do próprio
`PATCH` — `01-rest/nivel-3/exams.controller.ts` emite depois de a transição ser
aceita — e chega antes de o ciclo terminar. Nenhuma pergunta foi feita e nenhum
ciclo de polling foi gasto. **Quanto isso custa em milissegundos esta medição
não responde, e não finge responder.**

## Método — os dois lados na mesma execução

Os dois lados não são duas execuções parecidas com uma guarda conferindo depois.
**É uma execução só:** a porta 3030 serve o gateway em `/events` *e* a superfície
REST do nível 3 (ver `04-websocket/app.module.ts`), então os clientes de polling
e de push deste relatório estavam todos ligados ao **mesmo** `PATCH`, no mesmo
processo, sobre o mesmo `ExamRepository`. "Os dois lados exercitaram as mesmas
transições" é estrutural, não uma convenção em que o leitor precise acreditar.

A sequência vem de `TRANSITIONS` (`01-rest/nivel-3/hateoas.ts`) — a mesma tabela
que o endpoint aplica. Ela não é copiada aqui: `transitionPath()` caminha a
tabela a partir do status que o **servidor respondeu**, e os ciclos saem dos
parâmetros declarados. O exame é `EXM-00001` (`PAT-0001`), que começa em
`requested`, e o caminho é o ciclo de vida inteiro:

| # | Ciclo | Transição |
|---|---|---|
| 1 | 1 | `requested → collected` |
| 2 | 5 | `collected → in_analysis` |
| 3 | 9 | `in_analysis → completed` |

O que ainda pode dar errado é cada lado **observar** outra coisa, e para isso há
guardas que **lançam em vez de publicar** — mesma disciplina de
`assertSameComposedView` no benchmark de idas e voltas:

- **O push é comparado por igualdade**, inclusive a `sequence`
  (`requested->collected#1`, …). Sem a `sequence`, "recebeu os três eventos" e
  "recebeu três eventos" seriam a mesma asserção.
- **O polling é comparado por subsequência**, e isso é um achado, não uma
  concessão — ver a seção sobre o que o polling deixa de ver.
- Um cliente que não chega ao estado final derruba a medição: ou a linha do
  tempo é curta demais para o intervalo dele, ou ele não assistiu à execução que
  foi aplicada.

As três foram verificadas por mutação. Uma que faz o gateway descartar o segundo
evento produz:

```
Error: transition mismatch on push client push-1: expected 3 transitions
and saw 2 ([requested->collected#1, in_analysis->completed#3])
```

### A barreira, e por que ela existe

Esperar pelo evento *e mais nada* é o óbvio, e é errado: se o gateway deixar de
empurrar, o benchmark não falha — ele **pendura**. Uma guarda que não chega a
rodar porque o processo travou não é guarda nenhuma. (Isto não é hipótese: a
primeira versão desta medição pendurou exatamente assim sob a mutação acima.)

A solução não é um `setTimeout`. Depois de cada transição o cliente manda uma
**barreira**: `{"type":"barrier"}`, uma mensagem que o protocolo **recusa** com
`error` e que **não toca na inscrição**. Como a ordem das mensagens numa conexão
WebSocket é garantida, tudo que o servidor empurrou antes chega antes da resposta
da barreira — se o que chega primeiro é a resposta, o evento não foi entregue.

A barreira é **aparato**, não protocolo, e os bytes dela ficam fora de toda conta
atribuída ao push: **54 bytes enviados e 171 recebidos por cliente**
(`bytes.measurementApparatus`), contra os 345 publicados. Um teste fixa essa
separação — um aparato que se escondesse dentro do número que a conclusão
favorece seria a régua medindo a si mesma.

## O parâmetro livre é o intervalo, e quem o escolhe escolhe o resultado

Por isso a varredura inteira é publicada, e não um ponto. Sete intervalos, todos
divisores dos 24 ciclos da linha do tempo (uma guarda recusa um que não divida),
contra as mesmas três transições:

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

Campo: `intervalSweep.rows`. O push não aparece na varredura porque **ele não tem
intervalo** — a linha dele é a mesma em todas.

**A manchete usa o intervalo 1 de propósito: é o caso mais favorável ao
polling.** Qualquer intervalo maior melhora a comparação para o push, e a
conclusão ficaria devendo a pergunta "e se ele perguntasse mais vezes?". No
intervalo 1 essa pergunta não tem para onde ir.

### O que a varredura mostra e um ponto só esconderia

**Perguntar menos não é só descobrir mais tarde — a partir de certo ponto é
deixar de descobrir.** O espaço entre transições é de 4 ciclos
(`scenario.cyclesBetweenTransitions`). Até o intervalo 4 nada se perde. Do 6 em
diante o cliente não chega atrasado: ele **nunca vê** o estado intermediário,
porque o seguinte já o substituiu antes da próxima pergunta. No intervalo 12 ele
enxerga **um** dos três estados por que o exame passou.

É a diferença entre os dois estilos que a contagem de bytes não mostra:
**polling entrega estado; push entrega transições.** Um cliente que precise saber
que o exame *passou por* `collected` — uma auditoria, uma régua de SLA, uma fila
de trabalho — não consegue obter isso de polling a qualquer intervalo, por mais
barato que seja.

**E a taxa de desperdício anda ao contrário da descoberta.** Publicar só ela
seria publicar a metade favorável: o intervalo 12 desperdiça **0%** das
requisições *e* perde dois terços das transições. Um teste fixa a monotonia das
duas colunas em sentidos opostos.

A primeira pergunta de cada cliente é a **linha de base**
(`headline.polling.baselineRequests`): ela não revela mudança nenhuma, mas também
não é desperdício — é como o cliente descobre onde o exame está. Fica contada à
parte para não inflar a taxa de desperdício em uma unidade.

## A varredura de fase: o custo da suposição do modelo, medido

O mesmo intervalo (4), quatro alinhamentos em relação às transições:

| Deslocamento | Requisições | Atraso por transição |
|---|---|---|
| 0 (o da manchete) | 6 | 3, 3, 3 |
| 1 | 7 | **4, 4, 4** |
| 2 | 7 | **1, 1, 1** |
| 3 | 7 | 2, 2, 2 |

Campo: `phaseSweep`. O atraso vai de **1** a **4** ciclos — isto é, de 1 a
`intervalo` —, e a média sobre os alinhamentos é **2,5**, que é
`(intervalo + 1) / 2`. Medido sobre os quatro, não deduzido.

Duas leituras importam:

1. **O alinhamento que a manchete usa não é o melhor caso.** O deslocamento 0 dá
   3 ciclos; o 2 daria 1. A escolha de fase não foi feita a favor da conclusão.
2. **No intervalo 1 não existe liberdade de fase**: todo ciclo é ciclo de
   pergunta, e o atraso é sempre exatamente 1. **O piso do polling é um ciclo
   inteiro**, e nenhum alinhamento o zera.

(O deslocamento 0 faz 6 perguntas e os outros 7: a pergunta de linha de base do
ciclo 0 coincide com a primeira pergunta agendada quando o deslocamento é 0.)

## (c) Mais de um cliente — e onde a diferença deixa de ser linear

| Clientes | Requisições | Bytes de polling | Leituras (polling) | Mensagens | Bytes de push | Leituras (push) |
|---|---|---|---|---|---|---|
| 1 | 24 | 8.450 | 24 | 3 | 345 | **0** |
| 5 | 120 | 42.250 | 120 | 15 | 1.725 | **0** |
| 10 | **240** | **84.500** | **240** | **30** | **3.450** | **0** |

Campo: `clientSweep.rows`. Todos os clientes desta tabela estavam na **mesma
execução**, enfrentando literalmente as mesmas três transições.

**Mensagens e bytes multiplicam por cliente nos DOIS lados** — exatamente K
vezes a linha de um cliente, e um teste fixa isso. Dizer que "o push não
multiplica" seria falso, e está fixado como falso: as razões (0,125 e 0,0408) não
mudam com o número de clientes.

**O que não multiplica é a leitura da origem.** O polling lê o repositório **uma
vez por pergunta e por cliente** (`repositoryReads.pollingReadsPerRequest` = 1, e
a medição recusa publicar se isso deixar de valer). O push lê **uma vez por
transição**, dentro do próprio `PATCH`, com 1 ou com 10 inscritos:
`repositoryReads.transitionReads` = **3**. Com 10 clientes são **240 leituras
contra 3**.

### A ressalva que o plano não previu: o filtro por paciente devolve a leitura por cliente

"O push lê a origem uma vez" vale para inscritos **sem filtro**. O gateway
resolve `patientId` lendo o exame no repositório (`events.gateway.ts`,
`matches()`), então um inscrito filtrado custa **uma leitura por evento, por
cliente**.

Medido por recorte controlado — duas execuções idênticas, mesmas transições,
mesmo número de clientes, nenhum cliente de polling, variando **só** o filtro
(`repositoryReads.filterCost`):

| 10 clientes, 3 eventos | Leituras na entrega |
|---|---|
| Sem filtro | **0** |
| Com `patientId` | **30** |

São 10 × 3 = 30: **1 leitura por evento por cliente filtrado**. Continua muito
abaixo das 240 do polling, mas a afirmação precisa carregar a condição. Se o
gateway passar a resolver o filtro sem ir ao repositório, o teste que fixa os 30
fica vermelho — e deve ficar, porque esta seção terá deixado de valer.

## Os bytes, decompostos

A porta 3030 serve a superfície REST do **nível 3**, então o corpo que o polling
recebe carrega `_links`. Parte do número é HATEOAS, não polling — e o HATEOAS já
tem a sua própria medição em `benchmark/payload/`:

| Status | Corpo do nível 3 | Mesmo corpo sem `_links` |
|---|---|---|
| `requested` | 407 | 184 |
| `collected` | 409 | 184 |
| `in_analysis` | 408 | 186 |
| `completed` | 312 | 184 |

Campo: `bytes.pollBodyBytesByStatus` e `bytes.pollBodyBytesByStatusWithoutLinks`.
(`completed` é menor porque é estado terminal: não anuncia transição nenhuma,
e por isso carrega um link a menos.)

Projetando as 24 respostas da manchete sem `_links`, o polling cairia de
**8.450** para **4.424** bytes — **4.026 bytes**, quase metade, são HATEOAS
(`bytes.hateoasOverheadBytes`). **Mesmo descontando tudo**, a razão continua em
**0,078** (`bytes.headlineByteRatioWithoutLinks`): **12,8× menos bytes** para o
push, contra os 24,5× do número bruto.

Do lado do push, os três eventos custam **100, 102 e 102 bytes**
(`bytes.eventBytesByTransition`), mais **20** do `subscribe` e **21** do
`subscribed` — os 345 publicados incluem a inscrição e a confirmação. **A conexão
não entra de graça na comparação.**

## O que o push cobra e nenhum destes números mostra

Esta é a ressalva obrigatória, e é a que falta em quase todo material que compara
WebSocket com polling. **O push ganha esta dimensão com folga; ele ganha porque
move o custo para outro lugar.** O polling não tem nenhum dos problemas abaixo, e
é por isso que ele continua existindo.

| O que o push cobra | Fixado por teste? |
|---|---|
| **Conexão com estado**: o servidor passa a ter memória por cliente — uma inscrição por conexão, criada no `subscribe` e cancelada no `disconnect`. Um gateway que esquecesse o cancelamento vaza um listener por conexão. | **Sim** — `04-websocket/events.gateway.spec.ts` conecta e desconecta 5 vezes e assere que a contagem volta ao que era. |
| **O evento perdido no intervalo**: um evento emitido antes de o cliente conectar **não chega**, e nada no servidor guarda o que ele perdeu. Quem reconecta descobre a perda pelo salto na `sequence` — descobre que perdeu, não o que perdeu. | **Sim** — o spec do gateway tem um teste para isso, e ele assere o salto de `sequence`. |
| **Backpressure com um cliente lento**: o gateway chama `send()` sem olhar `bufferedAmount`. Um consumidor que não drena enche o buffer do servidor. | **NÃO.** Nada neste repositório exercita isso. |
| **O cliente offline simplesmente não recebe.** Não há fila, não há retentativa, não há entrega garantida. | Implícito nos dois primeiros; não há teste próprio. |

As duas primeiras linhas e a terceira estão no artefato
(`connectionCost.pinnedByTest` e `connectionCost.notPinned`), e um teste assere
que a lista de não-fixados tem exatamente um item e que ele é o backpressure.
**Dizer "não está coberto" é o ponto** — implicar cobertura que não existe seria
o defeito que esta seção existe para não ter.

Nada disso aparece em requisições, bytes ou ciclos. **O polling paga em largura
de banda e em atraso, que são caros e visíveis. O push paga em estado,
reconexão e entrega, que são baratos até não serem.**

## Resultado

Ver `results.json`. Reproduzir com `yarn benchmark:notification` — rodado duas
vezes, o arquivo não muda (byte a byte, confirmado com `sha256sum`), e o CI falha
se o arquivo versionado ficar desatualizado.

Todo número deste README tem um campo correspondente no `results.json`. Não é
estilo: as duas afirmações de distribuição erradas que a medição de payload
publicou sobreviveram justamente por morarem só na prosa, onde o
`git diff --exit-code` não alcança.

**Reproduza com Node 24**, pelo mesmo motivo das duas medições anteriores: o
`environment.node` grava só a major (`"v24"`), e o CI roda em 24. O bloco
`environment` também registra `ws` e `@nestjs/websockets`.
