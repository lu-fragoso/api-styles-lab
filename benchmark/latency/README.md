# Medição de latência — os quatro cenários, em tempo

> **Este arquivo está em ordem invertida em relação aos outros três
> benchmarks deste repositório: as ressalvas vêm antes do método, e o método
> antes dos números.** Nos outros a conclusão abre e as ressalvas sustentam;
> aqui não. O motivo é que esta bancada **não mede o que um leitor vai supor
> que ela mede**, e o risco de má leitura é maior que o risco de o leitor não
> chegar ao número.
>
> O veredito que usa estes números — e que declara onde eles **não** foram
> usados — está em
> [`docs/adr-001-escolha-de-estilo-de-api.md`](../../docs/adr-001-escolha-de-estilo-de-api.md).

## Leia isto antes de qualquer número

**Esta bancada não mede o que um leitor vai supor que ela mede.**

Os repositórios são em memória (`shared/repositories/`). Não há banco, não há
disco, não há rede — k6 e serviços estão na mesma rede de containers, no mesmo
host. O trabalho por requisição é desprezível: achar um objeto num `Map` e
serializá-lo. Então o que o relógio está contando é, em boa parte, **overhead
de framework e de loopback**, não "o protocolo".

Isso não torna a medição inútil. Os cenários existem exatamente para expor
overhead puro de protocolo — serialização, parsing, o custo do HTTP/2 contra
o HTTP/1.1, o custo de resolver um grafo GraphQL — e é isso que eles medem. É
uma pergunta legítima e respondível aqui.

O que **não** é respondível aqui:

- **Nada sobre produção.** Com um banco no caminho, a latência de I/O domina
  e a diferença entre protocolos vira ruído. Um leitor que extrapolar estes
  números para um sistema real vai errar.
- **Nada sobre rede.** Sem RTT, a vantagem de uma ida e volta contra cinco
  — medida em [`benchmark/roundtrips/`](../roundtrips/README.md) — fica
  **invisível** aqui. É exatamente o que o cenário C publica como achado.
- **Nada sobre bytes.** O cenário B mede o tempo de listar os mesmos 50
  exames cujos bytes [`benchmark/payload/`](../payload/README.md) contou, e o
  resultado é a evidência de que aquela medição enxerga uma dimensão que esta
  não enxerga.
- **Nada sobre concorrência alta.** São 10 usuários virtuais nos cenários A,
  B e C, e **um** no D. Não mil.
- **Nada sobre outra máquina.** O bloco `environment` do `results.json`
  existe para isso: dois números deste arquivo medidos em máquinas
  diferentes não são comparáveis, e o arquivo diz isso no próprio topo.

## Os quatro cenários, e o que cada um acrescenta

| Cenário | Operação | Estilos | Já medido em… | O que este acrescenta |
|---|---|---|---|---|
| **A** | ler um exame | REST nível 2, gRPC, GraphQL | `benchmark/payload/`, em **bytes** (o mesmo exame) | overhead puro de protocolo |
| **B** | listar 50 exames | REST nível 2, gRPC, GraphQL | `benchmark/payload/`, em **bytes** | se os bytes aparecem no relógio |
| **C** | montar a visão composta | REST nível 2, GraphQL | `benchmark/roundtrips/`, em **requisições** | o que sobra de 5-contra-1 sem RTT |
| **D** | descobrir uma transição de estado | polling REST × push WebSocket | `benchmark/notification/`, em **ciclos** | quanto tempo é um ciclo |

Nenhum dos quatro repete a medição que ele cita: eles **citam** e acrescentam
a dimensão que faltava. É por isso que a próxima seção existe.

## Os QUATRO cenários medem os MESMOS dados dos outros três benchmarks

Se "o mesmo exame", "os mesmos 50 exames" ou "a mesma visão composta"
deixarem de ser os mesmos, os dois artefatos passam a falar de coisas
diferentes com as mesmas palavras, e quem os cruzar vai errar. Duas
disciplinas, as duas implementadas:

**1. Os parâmetros são LIDOS do artefato irmão, não reescritos aqui.** O
exame do cenário A e os 50 ids do cenário B saem de
`benchmark/payload/results.json`; o exame, o paciente, os três exames
anteriores e **a consulta GraphQL palavra por palavra** saem de
`benchmark/roundtrips/results.json`; a transição do cenário D sai de
`benchmark/notification/results.json`. Nada disso está escrito duas vezes
neste repositório — uma consulta reescrita é a forma mais fácil de medir
outra visão com o mesmo nome.

**O cenário A era a exceção, e deixou de ser.** Até a Task 4 ele carregava
`EXM-00001` como constante escrita à mão, com um comentário dizendo "o mesmo
exame do `benchmark/payload/`". **Um comentário não é guarda:** se aquele
artefato passasse a medir outro exame, as duas medições continuariam dizendo
"ler um exame" sobre exames diferentes e nada ficaria vermelho. E o modo de
falha é silencioso — um `GET /exams/:id` apontado para outro exame responde
200, depressa, com um corpo válido, e as verificações da iteração continuam
verdes porque elas conferem o id **pedido**. Agora o id é lido do artefato e
conferido contra o que cada um dos três serviços **devolveu**.

**2. O que os serviços respondem HOJE é conferido contra o que aqueles
artefatos publicaram, e a medição é recusada se divergirem.** É o mesmo
dispositivo de `assertSameComposedView` em `benchmark/roundtrips/measure.ts`,
do lado do relógio. As guardas moram em
[`same-data.ts`](./same-data.ts), são funções puras e
[`same-data.spec.ts`](./same-data.spec.ts) as testa sobre dados fixos, sem
subir serviço nenhum:

| Guarda | O que ela recusa | Campo no artefato |
|---|---|---|
| `assertSameReadOne` | os três serviços devolvendo qualquer exame que não seja o do cenário de recurso único de `benchmark/payload/` | `scenarioA.sameDataGuard` |
| `assertSameListing` | os três serviços devolvendo qualquer lista que não seja, **item a item e na ordem**, a de `benchmark/payload/` | `scenarioB.sameDataGuard` |
| `assertSameComposedView` | os dois lados enxergando uma visão diferente da publicada — inclusive os três exames anteriores **na ordem errada** | `scenarioC.sameDataGuard` |
| `assertSameRestRoundtrip` | o lado REST precisando de um número diferente de requisições | `scenarioC.sameDataGuard.restRequests` |
| `assertSameTransition` | um lote que não comece no mesmo exame, não esteja no mesmo status de origem, ou não tenha um exame por iteração | `scenarioD.sameDataGuard` |
| `assertPoolDrained` | uma execução do cenário D que não aplicou todas as transições que disse ter aplicado | pós-condição, lida do serviço |

Comparar só o **tamanho** da lista deixaria passar outros 50 exames; comparar
os três exames anteriores como conjunto deixaria passar a ordem invertida — e
a ordem invertida é o defeito concreto deste domínio, porque
`ExamRepository.list` corta em ordem de inserção enquanto `Exam.previousExams`
ordena por `requestedAt` decrescente. Os dois casos têm teste, e os dois ficam
vermelhos se a guarda for afrouxada.

E a escolha do cenário dentro de `benchmark/payload/results.json` é por
`restShape` — `'single'` para o cenário A, `'array'` para o B —, nunca pelo
índice do array nem pelo tamanho de `sampleIds`. Aquele arquivo trata
`restShape` como parâmetro **explícito** justamente porque inferir pelo
tamanho confundiria "endpoint de recurso único" com "lista de um elemento";
inferir aqui reintroduziria a inferência que ele recusou — e ela acertaria
**por acaso** enquanto a outra lista tivesse mais de um item, que é a pior
forma de estar certo.

**E o teste de âncora varre os quatro cenários, não uma lista escrita nele.**
Até a Task 4 ele percorria `['scenarioB', 'scenarioC', 'scenarioD']`, e era
essa lista que deixava o cenário A sem guarda passar despercebido. Agora ele
exige `sameDataGuard` em **todo** cenário que o artefato publicar.

## Por que este `results.json` não tem guarda de CI

Os outros três benchmarks deste repositório rodam duas vezes e produzem o
arquivo byte a byte idêntico; o CI falha com `git diff --exit-code` se o
versionado divergir. **Latência não faz isso e nunca vai fazer.** É tempo de
parede numa máquina com carga variável: rodar duas vezes dá dois arquivos
diferentes, sempre. Um guarda de diff em cima de p95 falharia em toda
execução e treinaria quem mantém a recommitar o artefato por reflexo — que é
como um guarda deixa de proteger.

A resposta não é afrouxar o guarda: é **separar os artefatos**. Este é o
único `results.json` do repositório deliberadamente fora do `git diff`. No
lugar dele, cinco dispositivos, todos implementados:

| Dispositivo | Onde está |
|---|---|
| 5 repetições por estilo, em processos k6 separados | `run.ts`, `REPETITIONS` |
| Mediana **com** intervalo min–max ao lado, nunca um p95 sozinho | `aggregate.ts`, `summarise` |
| Regra de indistinguibilidade aplicada em código | `aggregate.ts`, `compare` |
| Afirmação ordinal, nunca cardinal | `aggregate.ts`, `renderComparisonClaim` |
| Ambiente gravado no artefato | `run.ts`, `environment` |

E um sexto, que é o que fecha o laço: **`aggregate.spec.ts` lê este README e
o `results.json` publicado e falha se eles divergirem.** Cada frase das seções
"O que esta bancada separou" abaixo é gerada por `renderComparisonClaim` a
partir dos campos numéricos do artefato; o teste recalcula a frase e exige
encontrá-la aqui, palavra por palavra — **nos quatro cenários**, descobertos
pela chave do artefato e não por uma lista escrita no teste. Um cenário
acrescentado sem a prosa correspondente fica vermelho. O mesmo teste varre
este arquivo recusando afirmação cardinal (percentual ou fator de
velocidade), confere que todo `spread` publicado é mesmo `max - min`, e que
nenhuma contagem ordinal foi derivada da outra.

A medição não reproduz; **a agregação reproduz**, e é ela que está testada.
`aggregate.spec.ts` roda sobre dados fixos, sem subir serviço nenhum — é a
única parte verificável deste benchmark, e por isso ela mora num módulo
separado.

**E rodar os cenários no CI também está fora, por um motivo independente
deste.** Latência em runner compartilhado é vizinhança barulhenta, e um job
que falha por causa do vizinho treina todo mundo a ignorar o CI inteiro —
inclusive os três guardas de diff que funcionam. **A ausência está declarada
no próprio `.github/workflows/ci.yml`**, em comentário, logo depois do
terceiro par `benchmark + git diff`: sem isso, o quarto par faltando se leria
como esquecimento em vez de decisão.

## A promessa de "uso de CPU" foi retirada, e este é o motivo

A §4.4 do spec e a linha de métricas do README raiz prometiam **uso de CPU,
com k6**. A promessa saiu na Task 1, dos dois lugares. Quatro razões, e a
quarta é a que decide:

1. **O k6 mede o cliente, não o servidor.** Ele não tem acesso ao processo
   sob teste; não existe métrica de k6 que entregue CPU do servidor.
2. **Medir direito exigiria mudar código de produção** (`process.cpuUsage()`
   instrumentado nos sete serviços) — e este plano é explícito em não
   acrescentar código de produção nenhum.
3. **O caminho sem instrumentar (`docker stats`) mediria outra coisa.** Uma
   repetição leva poucos segundos, dos quais a carga ocupa uma fração; uma
   amostragem de intervalo fixo por cima disso seria dominada pelo tempo
   ocioso e pelo alinhamento da janela de amostragem.
4. **E mesmo medida, ela responderia à pergunta errada.** Seria CPU de
   NestJS e do V8, não CPU de protocolo — o mesmo overhead de framework que
   já domina a latência aqui. Um número que responde a uma pergunta
   diferente do seu rótulo é pior que nenhum número.

O que não era aceitável era a linha continuar prometendo uma métrica que
nenhum arquivo produz. Foi exatamente o defeito corrigido em
`hospital-integration` em 24/12, e medir mal para manter a linha de pé seria
o mesmo defeito com um número grudado nele.

## O que não se aplica, declarado em vez de improvisado

Três ausências, e nenhuma delas é esquecimento. O campo `notApplicable` de
cada cenário no `results.json` diz a mesma coisa:

- **WebSocket não tem cenário A nem B.** "Ler um exame" e "listar 50 exames"
  são perguntas com resposta; o canal da porta 3030 não responde perguntas —
  ele empurra transições para quem assinou, e as únicas mensagens de cliente
  são `subscribe` e `unsubscribe` (`04-websocket/protocol.ts`). Montar um
  read-one por cima dele exigiria inventar uma mensagem de requisição que o
  protocolo não tem, e o número mediria a invenção. O que o WebSocket tem é o
  cenário D.
- **gRPC não tem cenário C.** A visão composta precisa de paciente e de
  médico, e o `exams.proto` tem `ExamsService` e mais nada — não há
  `PatientsService` nem `PractitionersService`.
- **gRPC não tem cenário D.** O `.proto` declara três RPCs unárias e nenhum
  `stream`. Medir polling sobre `GetExam` mediria polling, que já está medido
  do lado REST.

## Método

### k6 em container, com a versão pinada

`grafana/k6:1.3.0`, nunca um k6 instalado no host. O motivo que decide é que
**a versão da ferramenta fica pinada na tag da imagem** e entra no artefato
sem depender do que estava instalado na máquina de quem rodou. Num benchmark
cuja ressalva central é "estes números não são comparáveis entre máquinas",
fixar a ferramenta é o mínimo. De quebra, o repositório já dependia de Docker
para o compose, e quem clonar reproduz sem instalar nada.

A versão que gerou o arquivo publicado está em `environment.k6`.

### Os serviços sobem pelo compose, e o alvo é o nome do serviço

Um container não enxerga o `localhost` do host, então havia duas opções, e
**a escolha muda o número**:

| Opção | Alvo | Custo |
|---|---|---|
| `yarn start:*` no host | `host.docker.internal:PORTA` | cada requisição atravessa a fronteira entre a VM do Docker Desktop e o host |
| **compose** (escolhida) | **nome do serviço** na rede do compose | k6 e serviços na mesma rede de containers |

A escolhida é a segunda, e está gravada em `environment.servicesRunIn` e
`environment.targetsAre` — porque um leitor que comparar este arquivo com um
gerado da outra forma estará comparando duas bancadas, não dois protocolos.

O nome da rede não é escrito à mão no código: sai de `docker inspect` do
container que o compose criou. Escrever `api-styles-lab_default` à mão
funcionaria até alguém rodar o compose com `-p` e a medição passar a falar
com o nada.

**O serviço do cenário D é a exceção, e ela está gravada em
`environment.websocketServiceNote`.** Ele sobe com `docker compose run` em vez
de `docker compose up`, **sem publicar porta no host**, e é **reiniciado antes
de cada uma das 45 execuções de k6** do cenário. O motivo é o domínio, não a
conveniência: a tabela `TRANSITIONS` (`01-rest/nivel-3/hateoas.ts`) é
unidirecional, um exame aceita `requested → collected` uma vez e nunca mais, e
o seed tem exatamente 50 exames em `requested`. Um processo novo devolve os 50;
um processo que ocupa porta do host não pode ser reiniciado 45 vezes sem
disputar a porta com qualquer outra coisa ligada nela. O alvo continua sendo
um nome resolvido pela rede do compose — o caminho medido não muda.

### Nada é medido antes de o serviço responder de verdade

Duas sondagens por estilo, as duas por **tentativa-até-responder** — nenhuma
por espera de tempo fixo:

1. **Do host, pela porta publicada.** Prova que o processo está de pé e que
   devolve o corpo certo: o exame no cenário A, os 50 ids no B, a visão
   composta inteira no C. O que é conferido é o que o serviço **devolveu**,
   não o que foi pedido — e é essa mesma resposta que alimenta as guardas de
   mesmos dados.
2. **Pela rede do compose.** Um container k6 de 1 VU rodando o **mesmo
   script** do cenário contra o nome do serviço — exatamente o caminho que vai
   ser medido. A primeira sondagem prova que o servidor existe; esta prova que
   o k6 chega nele e recebe o corpo certo.

As iterações gastas na segunda sondagem estão contadas em
`<cenário>.networkProbe.iterationsSpentProbing`. São **iterações**, lidas do
contador `iterations` do k6, e não verificações: uma iteração faz duas ou três
verificações em todos os cenários daqui, e um campo chamado "requisições
gastas sondando" que contasse verificações publicaria o dobro da verdade no
cenário A. (Era o que o artefato da Task 1 publicava; foi corrigido nesta.)

**O cenário D não faz a segunda sondagem, e isso é declarado.** Lá cada
iteração **consome** uma transição do lote de 50, e uma sondagem que gastasse
duas quebraria a pós-condição de que a medição consumiu todas. Ele sonda do
mesmo jeito — de dentro da rede, num container com a imagem dos serviços —,
mas com uma leitura que **não muda estado**: `GET /exams?status=requested`,
que é ao mesmo tempo a prova de prontidão, a prova de que o reinício zerou o
estado e a entrada da guarda de mesmos dados.

### Aquecimento explícito, descartado e contado

As primeiras requisições mentem: o V8 do servidor ainda não compilou os
caminhos quentes, a conexão ainda não existe, o roteador do Nest ainda não
resolveu a rota.

O aquecimento roda **dentro do mesmo processo k6** da medição — nas primeiras
iterações de cada VU — e é descartado **por tag**: tudo que ele emite recebe
`phase=warmup`, e o número publicado sai da submétrica `{phase:measure}`. Um
aquecimento em processo separado não resolveria o problema da conexão: a
conexão que ele abriu morreria com ele, e a medição voltaria a pagar o
`connect`.

**A contagem do descartado é leitura, não eco da configuração.** Ela sai dos
contadores do próprio k6 e `run.ts` **se recusa a publicar** se o contado
divergir do pedido. São três conferências por execução, não uma:

- `iterations{phase:warmup}` tem de bater com `VUs × iterações de aquecimento`;
- a métrica publicada tem de ter **uma amostra por iteração** em cada fase;
- cada estilo fixa contadores próprios (`pinnedCounters` no artefato): o lado
  REST do cenário C emite **cinco** `http_reqs` por iteração e o lado GraphQL
  uma; o cenário D emite exatamente um `PATCH` por iteração e um número
  **livre** de perguntas de polling. É essa conferência que pegaria um
  redirecionamento, uma retentativa ou um `return` cedo.

#### O aquecimento do WebSocket, que a Task 1 deixou em aberto

A Task 1 observou que "as primeiras N iterações de cada VU" não traduz para
uma conexão WebSocket longeva, que não tem "primeiras N iterações" no mesmo
sentido.

**A resposta aqui é estrutural, não verbal: a conexão do push é por
iteração.** Cada iteração abre a conexão, se inscreve, provoca uma transição,
recebe o evento e fecha. Com isso "as primeiras N iterações" significa para o
push exatamente o que significa para os estilos HTTP, e o aquecimento é o
mesmo dispositivo sem exceção escrita para um caso. **E isso não é uma
afirmação da prosa: `ws_sessions{phase:…}` é um dos contadores fixados do
estilo `push`** — uma sessão por iteração, lida do k6, conferida antes de
publicar.

O preço dessa escolha está dito e medido: o push paga a abertura da conexão em
**toda** iteração. Ele a paga **fora** da janela medida (antes do instante de
referência), e o que ele paga está publicado em `setupMedian` e
`wsHandshakeMedian` — que é, numericamente, o que um cliente de conexão
longeva economizaria. A alternativa (uma conexão por VU, viva pelas 50
iterações) amortizaria esse custo e tornaria o aquecimento intraduzível;
trocar um aquecimento declarado por um número um pouco melhor para o push
seria escolher o resultado.

### Perfil de carga e ordem das repetições

| Cenário | VUs | Aquecimento/VU | Medição/VU | Amostras por repetição |
|---|---|---|---|---|
| A | 10 | 20 | 200 | 2.000 |
| B | 10 | 20 | 200 | 2.000 |
| C | 10 | 20 | 200 | 2.000 |
| D | **1** | 5 | 45 | **45** |

`per-vu-iterations` e não `shared-iterations`: com iterações compartilhadas o
k6 distribui o trabalho dinamicamente e cada VU faz um número diferente de
iterações, o que faria o contador de iteração deixar de separar aquecimento
de medição em todas elas.

**O cenário D roda com UM usuário virtual, e os outros com dez.** O que se
mede ali é um atraso entre dois eventos de uma mesma linha do tempo, não vazão
sob concorrência: com vários VUs, cada cliente de push receberia as transições
de todos os outros (o gateway entrega a quem se inscreveu sem filtro) e o
número mediria a diafonia entre eles. A dimensão "mais de um cliente" já está
medida, em contagem, na varredura de clientes de
[`benchmark/notification/`](../notification/README.md). E **45 amostras por
repetição não é uma escolha de conforto**: é o teto que o domínio permite —
50 exames em `requested` no seed, menos as 5 de aquecimento, uma transição por
iteração.

As repetições são **intercaladas em rodadas**, e a ordem gira a cada rodada
(`<cenário>.load.rounds`). Duas razões que se somam: a repetição *i* de cada
estilo acontece sob a mesma carga de máquina — é isso que torna a contagem
ordinal par a par honesta —, e nenhum estilo ocupa sempre a mesma posição
dentro da rodada.

### O que o relógio conta

| Cenário | Métrica publicada | O que ela inclui |
|---|---|---|
| A, B (REST, GraphQL) | `http_req_duration` | `sending + waiting + receiving`; **não** inclui `blocked` nem `connecting` |
| A, B (gRPC) | `grpc_req_duration` | tempo entre enviar a requisição e receber a resposta |
| C | `composed_view_duration` | **soma** das durações de protocolo das requisições da iteração — 5 no REST, 1 no GraphQL |
| D | `discovery_delay` | `descoberta − envio do PATCH`, medido pelo cenário com `Date.now()` |

As definições de `http_req_duration` e `grpc_req_duration` são próximas, **não
idênticas**, e as duas excluem o estabelecimento de conexão. Os dois lados
usam conexão persistente na fase medida. O nome da métrica usada em cada
estilo está no `results.json` (`durationMetric`), porque essa escolha é parte
do número.

**O cenário C não publica a mediana de `http_req_duration`, e isso importa.**
No lado REST uma iteração emite cinco `http_req_duration` de cinco requisições
diferentes; a mediana delas é a mediana de cinco coisas distintas, não o custo
da visão composta. `composed_view_duration` é a soma por iteração. Soma de
durações de protocolo, e não tempo de parede, porque o tempo de parede inclui
o JavaScript do cenário — e o lado REST faz cinco `JSON.parse` onde o GraphQL
faz um, um custo que é do cliente de teste e não do servidor.

`iterationDurationP95` entra como leitura **secundária** nos cenários A, B e C,
com a mesma ressalva: ela inclui o JavaScript do cenário. **No cenário D ela
não é publicada**, e o motivo é que ali ela seria dominada pelo `sleep`
configurado — publicá-la seria publicar a configuração de volta com cara de
medição.

### A guarda contra medir a coisa errada

**Uma URL errada devolve 404 depressa, e uma consulta GraphQL quebrada devolve
200.** Um cenário que mede qualquer um dos dois publica números excelentes e
sem relação nenhuma com a operação que diz medir — e é o tipo de defeito que
um benchmark de latência esconde muito bem. A Task 1 encontrou exatamente isso
num cenário apontado para um exame inexistente.

Por isso **toda** iteração de **todo** cenário verifica o **corpo**, nunca só
o status:

| Cenário | O que cada iteração verifica |
|---|---|
| A | `id === "EXM-00001"` no corpo (REST/gRPC) e `data.exam.id` **mais ausência de `errors`** (GraphQL) |
| B | a lista tem 50 itens e vai de `EXM-00001` a `EXM-00050` — um `limit` ignorado devolveria 200 exames e reprova aqui |
| C | a visão montada bate com `patientId`, `requesterCrm`, `reportedBy` e os três exames anteriores **na ordem** |
| D | a pergunta de linha de base vê `requested`, o `PATCH` devolve `collected`, e a descoberta (evento ou pergunta) traz a transição certa |

Os nomes das verificações **carregam o dado verificado** (`body is exam
EXM-00001`, `body is 50 exams EXM-00001..EXM-00050`, `composed view is
EXM-00184 of PAT-0004`, `transition requested->collected accepted`), eles
aparecem no `results.json`, e `run.ts` compara o conjunto de nomes com o que
pediu. Sem isso, "as verificações passaram" não diria **o que** foi
verificado. Um teste de âncora exige que todo nome publicado carregue um id de
exame ou um status — um `body ok` genérico fica vermelho.

A verificação exaustiva do cenário B — os 50 ids, um a um — **não** acontece
dentro da iteração, e isso é deliberado: 50 comparações em JavaScript por
iteração entrariam em `iteration_duration` e enviesariam a leitura secundária
contra os estilos HTTP. Ela acontece uma vez, fora da medição, contra
`benchmark/payload/results.json` (`assertSameListing`). Dentro da iteração
ficam o tamanho e os extremos, que já reprovam um `limit` ignorado ou uma
faixa trocada.

Além disso: `checks: ['rate==1.00']` é um threshold de verdade. Uma
verificação falha faz o k6 sair com 99 e `run.ts` aborta **sem publicar**. E o
número de verificações bem-sucedidas é conferido contra o esperado, o que pega
um cenário que retorna cedo e verifica menos corpos do que mede.

---

# Cenário A — ler um exame

`GET /exams/EXM-00001`, `exams.ExamsService/GetExam` e
`POST /graphql { exam(id:) }`. O mesmo exame do cenário A de
[`benchmark/payload/`](../payload/README.md), para que "ler um exame"
signifique a mesma coisa nas duas medições — e o id é **lido** daquele
artefato e conferido contra o que os três serviços devolveram
(`scenarioA.sameDataGuard`), não escrito aqui.

A consulta GraphQL pede `id, type, status, requestedAt, completedAt` e
`result { values { key value } notes }`. Ela **não** pede `patient` nem
`requester`: isso seria a visão composta, que é o cenário C.

Fica uma assimetria declarada: o `Exam` do schema GraphQL não tem `patientId`
nem `requesterCrm` (decisão 1 de `03-graphql/schema.graphql` — num grafo o que
existe é a aresta, não a chave estrangeira), enquanto o corpo do REST nível 2 e
a mensagem do gRPC têm os dois campos. **Os três payloads não são idênticos, e
esta bancada não corrige isso.** Quem mede bytes é `benchmark/payload/`.

### p50

| Estilo | Mediana das 5 | Intervalo (min–max) | Dispersão |
|---|---|---|---|
| REST nível 2 | **1,048** | 1,032 – 1,190 | 0,158 |
| GraphQL | **1,945** | 1,856 – 2,665 | 0,809 |
| gRPC | **2,665** | 2,348 – 2,712 | 0,364 |

### p95

| Estilo | Mediana das 5 | Intervalo (min–max) | Dispersão |
|---|---|---|---|
| REST nível 2 | **2,438** | 2,222 – 3,155 | 0,933 |
| GraphQL | **4,211** | 3,834 – 5,897 | 2,063 |
| gRPC | **4,606** | 3,965 – 6,115 | 2,150 |

### O que esta bancada separou — cenário A

**Em p50:**

- REST nível 2 ficou abaixo de gRPC nesta bancada em p50, em 5 de 5 repetições: a diferença de medianas (1,617 ms) não é menor que a maior dispersão entre as repetições (0,364 ms).
- REST nível 2 ficou abaixo de GraphQL nesta bancada em p50, em 5 de 5 repetições: a diferença de medianas (0,897 ms) não é menor que a maior dispersão entre as repetições (0,809 ms).
- gRPC e GraphQL são indistinguíveis nesta bancada em p50: a diferença de medianas (0,720 ms) não supera a maior dispersão entre as repetições (0,809 ms). gRPC ficou abaixo em 0 de 5 repetições.

**Em p95:**

- REST nível 2 ficou abaixo de gRPC nesta bancada em p95, em 5 de 5 repetições: a diferença de medianas (2,168 ms) não é menor que a maior dispersão entre as repetições (2,150 ms).
- REST nível 2 e GraphQL são indistinguíveis nesta bancada em p95: a diferença de medianas (1,773 ms) não supera a maior dispersão entre as repetições (2,063 ms). REST nível 2 ficou abaixo em 5 de 5 repetições.
- gRPC e GraphQL são indistinguíveis nesta bancada em p95: a diferença de medianas (0,395 ms) não supera a maior dispersão entre as repetições (2,150 ms). gRPC ficou abaixo em 0 de 5 repetições.

---

# Cenário B — listar 50 exames

**A pergunta.** `benchmark/payload/` mediu, no cenário B, **10.236 bytes** de
JSON contra **3.984** de Protobuf para **os mesmos 50 exames** — uma vantagem
bruta de 2,57× em bytes. A pergunta aqui é se esses bytes viram alguma coisa
no relógio quando não há rede.

**A hipótese honesta era que quase não virariam.** O resultado é mais forte
que isso, e no sentido contrário.

### p50

| Estilo | Mediana das 5 | Intervalo (min–max) | Dispersão |
|---|---|---|---|
| REST nível 2 | **2,363** | 2,233 – 2,900 | 0,667 |
| GraphQL | **6,919** | 6,688 – 7,652 | 0,964 |
| gRPC | **7,904** | 7,295 – 8,216 | 0,921 |

### p95

| Estilo | Mediana das 5 | Intervalo (min–max) | Dispersão |
|---|---|---|---|
| REST nível 2 | **5,774** | 5,480 – 8,757 | 3,277 |
| gRPC | **11,657** | 9,274 – 14,801 | 5,527 |
| GraphQL | **14,320** | 14,059 – 16,315 | 2,256 |

### Os bytes do fio, como leitura secundária

| Estilo | Bytes recebidos por repetição (mediana das 5) | Intervalo (min–max) |
|---|---|---|
| gRPC | **8.296.443** | 8.296.247 – 8.296.460 |
| GraphQL | **16.080.000** | 16.080.000 – 16.080.000 |
| REST nível 2 | **20.952.000** | 20.952.000 – 20.952.000 |

`dataReceivedBytes` é o **único** byte desta bancada, e ele **não é** o byte
de `benchmark/payload/`: é byte de fio, contado pelo cliente k6, com cabeçalho
HTTP e enquadramento dentro — enquanto aquela medição conta só o payload
serializado. As duas contagens não respondem a mesma pergunta, e por isso esta
está aqui embaixo e não na manchete. O que ela serve para mostrar é a direção:
o lado que recebe menos bytes não é o lado que termina mais cedo.

### O que esta bancada separou — cenário B

**Em p50:**

- REST nível 2 ficou abaixo de gRPC nesta bancada em p50, em 5 de 5 repetições: a diferença de medianas (5,541 ms) não é menor que a maior dispersão entre as repetições (0,921 ms).
- REST nível 2 ficou abaixo de GraphQL nesta bancada em p50, em 5 de 5 repetições: a diferença de medianas (4,556 ms) não é menor que a maior dispersão entre as repetições (0,964 ms).
- GraphQL ficou abaixo de gRPC nesta bancada em p50, em 5 de 5 repetições: a diferença de medianas (0,985 ms) não é menor que a maior dispersão entre as repetições (0,964 ms).

**Em p95:**

- REST nível 2 ficou abaixo de gRPC nesta bancada em p95, em 5 de 5 repetições: a diferença de medianas (5,883 ms) não é menor que a maior dispersão entre as repetições (5,527 ms).
- REST nível 2 ficou abaixo de GraphQL nesta bancada em p95, em 5 de 5 repetições: a diferença de medianas (8,546 ms) não é menor que a maior dispersão entre as repetições (3,277 ms).
- gRPC e GraphQL são indistinguíveis nesta bancada em p95: a diferença de medianas (2,663 ms) não supera a maior dispersão entre as repetições (5,527 ms). gRPC ficou abaixo em 4 de 5 repetições.

### A leitura

**O gRPC manda menos bytes e leva mais tempo.** Era o resultado previsível e
é o mais útil que este cenário podia produzir: **a vantagem de 2,57× em bytes
que `benchmark/payload/` mediu não aparece neste relógio — e o que aparece no
lugar tem o sinal invertido.**

A explicação não é misteriosa, e ela é a razão de a ressalva abrir este
arquivo. Sem rede, mover 6 KB a mais pelo loopback custa quase nada; o que
custa é **construir e serializar 50 mensagens Protobuf** e atravessar a pilha
HTTP/2, contra montar um array JSON e atravessar HTTP/1.1. Numa rede de
verdade, com MTU, com congestionamento e com um enlace que não é memória
compartilhada, os 6 KB voltam a pesar — e esta bancada não tem como dizer
quanto.

**É por isso que `benchmark/payload/` não é redundante com este cenário: ele
mede uma dimensão que esta bancada não enxerga.** Ler um dos dois sozinho
produz a conclusão errada, nos dois sentidos.

---

# Cenário C — a visão composta

**A pergunta.** `benchmark/roundtrips/` mediu **5 requisições contra 1** para
montar a mesma visão composta do exame `EXM-00184`. Aquilo é uma vantagem de
**rede**: é o número que se multiplica pelo RTT quando a rede existe. A
pergunta aqui é quanto disso sobra quando o RTT é zero.

As cinco requisições do lado REST não são constantes escritas no cenário: os
ids das requisições 2, 3 e 4 saem do **corpo** da resposta 1. Uma visão
composta cujos ids já fossem conhecidos não seria composta — seriam cinco
requisições independentes. E a quinta busca os **10** exames do paciente para
usar 3, porque o nível 2 não sabe expressar "os três mais recentes": o
critério de ordenação é duplicado no cliente, que é o achado daquele
benchmark.

A consulta GraphQL é **lida de `benchmark/roundtrips/results.json`, palavra
por palavra**, e passada ao k6. Não existe uma segunda cópia dela neste
repositório.

### p50

| Estilo | Mediana das 5 | Intervalo (min–max) | Dispersão |
|---|---|---|---|
| GraphQL | **2,527** | 2,427 – 2,757 | 0,330 |
| REST nível 2 | **4,581** | 4,408 – 4,924 | 0,516 |

### p95

| Estilo | Mediana das 5 | Intervalo (min–max) | Dispersão |
|---|---|---|---|
| GraphQL | **5,326** | 5,044 – 5,902 | 0,858 |
| REST nível 2 | **8,695** | 8,474 – 9,601 | 1,127 |

### O que esta bancada separou — cenário C

**Em p50:**

- GraphQL ficou abaixo de REST nível 2 nesta bancada em p50, em 5 de 5 repetições: a diferença de medianas (2,054 ms) não é menor que a maior dispersão entre as repetições (0,516 ms).

**Em p95:**

- GraphQL ficou abaixo de REST nível 2 nesta bancada em p95, em 5 de 5 repetições: a diferença de medianas (3,369 ms) não é menor que a maior dispersão entre as repetições (1,127 ms).

### A leitura, publicada como achado e não como decepção

Olhe os dois números do p50 ao lado do p50 do cenário A. **As cinco
requisições do lado REST somadas e a única requisição GraphQL ficaram na mesma
ordem de grandeza nesta bancada** — e cada uma das cinco custou
aproximadamente o que custou o `GET /exams/:id` do cenário A, porque é
exatamente isso que elas são.

A ordenação é a mesma que a contagem de idas e voltas sugere, mas **a
magnitude não tem nada a ver**, e é esse o ponto:

- **5 contra 1 é uma razão de contagem.** Ela vira tempo quando existe RTT, e
  aí cada ida e volta a mais custa um RTT inteiro — dezenas de milissegundos
  numa rede real, contra as frações de milissegundo que custam aqui.
- **Nesta bancada o RTT é zero**, então o que sobra da diferença é o custo de
  processar quatro requisições a mais, que é pequeno, contra o custo de
  resolver um grafo numa só, que não é.

**Transportar a razão de uma medição para a outra é o erro.** Este cenário
existe para mostrar que contagem de idas e voltas e latência local respondem
perguntas **diferentes** — e é exatamente a correção aplicada ao
`hospital-integration` em 24/12, onde "baixa latência" aparecia como promessa
sem medição atrás. As duas medições precisam ser lidas juntas; nenhuma das
duas sozinha autoriza a conclusão da outra.

---

# Cenário D — latência de notificação

## Este cenário cita; ele não repete

[`benchmark/notification/`](../notification/README.md) já mediu isto **em
ciclos**, sem relógio nenhum. O achado mais forte de lá é independente de
tempo, continua valendo, e **não é remedido aqui**:

> Perguntar menos não é só descobrir mais tarde — a partir de certo ponto é
> deixar de descobrir. Passado o vão entre transições, o cliente de polling
> não chega atrasado: ele **nunca vê** o estado intermediário.
> **Polling entrega estado; push entrega transições.**

Nada deste cenário mede aquilo de novo, e nada deste cenário pode
contradizê-lo. O que ele acrescenta é a única dimensão que faltava lá:
**quanto tempo**.

## O modelo de tempo é o mesmo de lá

Uma iteração reproduz o modelo de duas fases daquela medição:

1. **fase A** — o cliente pergunta (`GET /exams/:id`) e vê o estado anterior;
2. **fase B** — o mundo muda (`PATCH /exams/:id/status`).

A transição acontece logo **depois** da pergunta, que é o alinhamento de fase
**mais caro para o polling**: ele espera um intervalo inteiro até a próxima
pergunta. Isso está dito porque a escolha não é neutra —
`benchmark/notification/` varreu os quatro alinhamentos possíveis e mediu o
atraso indo de 1 a `intervalo` ciclos, com média `(intervalo + 1) / 2`. Esse
achado é **citado**, não remedido: sobre fases uniformes o atraso do polling
seria da ordem de metade do que esta tabela mostra, e nenhuma conclusão deste
cenário depende disso.

## O instante de referência, e o piso do relógio

A transição acontece **dentro** do `PATCH`, no servidor, e nenhum cliente
observa esse instante. O que os dois lados têm em comum é o instante em que o
`PATCH` foi **enviado**, e é ele a referência: `discovery_delay` é
`descoberta − envio do PATCH`, dos dois lados, com a mesma parcela de ida do
`PATCH` dentro dos dois números. Essa parcela está publicada à parte, em
`transitionRequestMedian`, para que o leitor possa descontá-la.

O relógio do cliente k6 é `Date.now()`, de resolução de **1 ms** — não existe
`performance.now()` neste runtime. Duas consequências, as duas declaradas:

- do lado do polling isso é irrelevante: os atrasos são de dezenas a centenas
  de milissegundos;
- do lado do push **não**: o quanto o evento chega antes da resposta do
  próprio `PATCH` fica abaixo do piso. Por isso esse número **não é publicado
  em tempo**. No lugar dele vai uma contagem ordinal,
  `eventsBeforePatchResponse`, que não depende de resolução nenhuma — e que é
  um **piso**, porque só conta as iterações em que a diferença passou de um
  milissegundo inteiro.

## A vantagem estrutural do push, dita em vez de escondida

**Quando o evento acontece, a conexão do push já está aberta e a inscrição já
está feita.** Parte do que um cliente de polling paga é estabelecer conexão.
Duas coisas decorrem disso, e as duas estão medidas em vez de argumentadas:

1. **O custo de abrir a conexão e se inscrever está publicado à parte**
   (`setupMedian`, e o aperto de mão isolado em `wsHandshakeMedian`, este
   medido pelo Go do k6 e portanto abaixo do milissegundo) em vez de somado ao
   atraso. É exatamente o que uma conexão longeva amortizaria.
2. **O polling foi medido das duas formas — com e sem keep-alive.** Sem
   keep-alive (`noConnectionReuse`), cada pergunta paga `connect`, e esse custo
   cai **dentro** do atraso. `pollConnectingMedian` mostra a diferença.

## O intervalo é o parâmetro que determina o resultado

Por isso a varredura inteira está publicada, e não um ponto. Quatro
intervalos, cada um com e sem keep-alive, contra a mesma transição
`requested → collected`:

### p50

| Estilo | Mediana das 5 | Intervalo (min–max) | Dispersão |
|---|---|---|---|
| push por WebSocket | **1,000** | 1,000 – 1,000 | 0,000 |
| polling a cada 50 ms (keep-alive ligado) | **51,000** | 50,000 – 51,000 | 1,000 |
| polling a cada 50 ms (keep-alive desligado) | **51,000** | 50,000 – 51,000 | 1,000 |
| polling a cada 100 ms (keep-alive ligado) | **101,000** | 101,000 – 101,000 | 0,000 |
| polling a cada 100 ms (keep-alive desligado) | **101,000** | 101,000 – 101,000 | 0,000 |
| polling a cada 250 ms (keep-alive ligado) | **251,000** | 251,000 – 251,000 | 0,000 |
| polling a cada 250 ms (keep-alive desligado) | **251,000** | 251,000 – 251,000 | 0,000 |
| polling a cada 500 ms (keep-alive ligado) | **501,000** | 501,000 – 501,000 | 0,000 |
| polling a cada 500 ms (keep-alive desligado) | **501,000** | 501,000 – 501,000 | 0,000 |

### p95

| Estilo | Mediana das 5 | Intervalo (min–max) | Dispersão |
|---|---|---|---|
| push por WebSocket | **1,000** | 1,000 – 1,000 | 0,000 |
| polling a cada 50 ms (keep-alive ligado) | **52,000** | 52,000 – 52,000 | 0,000 |
| polling a cada 50 ms (keep-alive desligado) | **52,000** | 51,000 – 52,000 | 1,000 |
| polling a cada 100 ms (keep-alive ligado) | **102,000** | 102,000 – 102,000 | 0,000 |
| polling a cada 100 ms (keep-alive desligado) | **102,000** | 102,000 – 102,800 | 0,800 |
| polling a cada 250 ms (keep-alive ligado) | **252,000** | 252,000 – 252,000 | 0,000 |
| polling a cada 250 ms (keep-alive desligado) | **252,000** | 252,000 – 252,800 | 0,800 |
| polling a cada 500 ms (keep-alive ligado) | **502,000** | 502,000 – 502,800 | 0,800 |
| polling a cada 500 ms (keep-alive desligado) | **502,000** | 502,000 – 503,000 | 1,000 |

### As leituras que não são o atraso

**O que o push paga fora da janela medida, e o que ele não paga:**

| Leitura | Mediana das 5 | Intervalo (min–max) |
|---|---|---|
| `setupMedian` — abrir a conexão e receber `subscribed` | 1,000 | 1,000 – 1,000 |
| `wsHandshakeMedian` — só o aperto de mão, medido pelo Go do k6 | 0,404 | 0,386 – 0,421 |
| `transitionRequestMedian` — a ida do `PATCH`, que entra nos dois lados | 0,637 | 0,626 – 0,717 |
| `eventsBeforePatchResponse` — iterações (de 45) em que o evento chegou antes da resposta do `PATCH` | **8** | 4 – 9 |

**O que o polling paga, por intervalo:**

| Estilo | `pollPeriodMedian` | `pollsUntilDiscovery` (mediana / máx) | `pollConnectingMedian` | `transitionRequestMedian` |
|---|---|---|---|---|
| polling a cada 50 ms (keep-alive ligado) | 50,000 | 1 / 1 | 0,000 | 0,684 |
| polling a cada 50 ms (keep-alive desligado) | 50,000 | 1 / 1 | 0,212 | 0,678 |
| polling a cada 100 ms (keep-alive ligado) | 101,000 | 1 / 1 | 0,000 | 0,668 |
| polling a cada 100 ms (keep-alive desligado) | 101,000 | 1 / 1 | 0,242 | 0,678 |
| polling a cada 250 ms (keep-alive ligado) | 251,000 | 1 / 1 | 0,000 | 0,656 |
| polling a cada 250 ms (keep-alive desligado) | 251,000 | 1 / 1 | 0,254 | 0,653 |
| polling a cada 500 ms (keep-alive ligado) | 501,000 | 1 / 1 | 0,000 | 0,606 |
| polling a cada 500 ms (keep-alive desligado) | 501,000 | 1 / 1 | 0,257 | 0,641 |


`pollPeriodMedian` existe por uma razão específica: é o período de polling
**realizado**, medido entre os envios de duas perguntas consecutivas. Sem ele,
o atraso publicado estaria sendo comparado com a constante de configuração — e
um campo que só pode repetir aquilo de que deriva não é medição. `pollRequests`
e `pollsUntilDiscovery*` também são lidos, e não fixados: quantas perguntas
foram precisas é **resultado**, não configuração. É o único contador deste
benchmark que `run.ts` deliberadamente não fixa.

### O que esta bancada separou — cenário D

**Em p50:**

- push por WebSocket ficou abaixo de polling a cada 50 ms (keep-alive ligado) nesta bancada em p50, em 5 de 5 repetições: a diferença de medianas (50,000 ms) não é menor que a maior dispersão entre as repetições (1,000 ms).
- push por WebSocket ficou abaixo de polling a cada 100 ms (keep-alive ligado) nesta bancada em p50, em 5 de 5 repetições: a diferença de medianas (100,000 ms) não é menor que a maior dispersão entre as repetições (0,000 ms).
- push por WebSocket ficou abaixo de polling a cada 250 ms (keep-alive ligado) nesta bancada em p50, em 5 de 5 repetições: a diferença de medianas (250,000 ms) não é menor que a maior dispersão entre as repetições (0,000 ms).
- push por WebSocket ficou abaixo de polling a cada 500 ms (keep-alive ligado) nesta bancada em p50, em 5 de 5 repetições: a diferença de medianas (500,000 ms) não é menor que a maior dispersão entre as repetições (0,000 ms).
- polling a cada 50 ms (keep-alive ligado) e polling a cada 50 ms (keep-alive desligado) são indistinguíveis nesta bancada em p50: a diferença de medianas (0,000 ms) não supera a maior dispersão entre as repetições (1,000 ms). polling a cada 50 ms (keep-alive ligado) ficou abaixo em 2 de 5 repetições.
- polling a cada 100 ms (keep-alive ligado) e polling a cada 100 ms (keep-alive desligado) são indistinguíveis nesta bancada em p50: a diferença de medianas (0,000 ms) não supera a maior dispersão entre as repetições (0,000 ms). polling a cada 100 ms (keep-alive ligado) ficou abaixo em 0 de 5 repetições.
- polling a cada 250 ms (keep-alive ligado) e polling a cada 250 ms (keep-alive desligado) são indistinguíveis nesta bancada em p50: a diferença de medianas (0,000 ms) não supera a maior dispersão entre as repetições (0,000 ms). polling a cada 250 ms (keep-alive ligado) ficou abaixo em 0 de 5 repetições.
- polling a cada 500 ms (keep-alive ligado) e polling a cada 500 ms (keep-alive desligado) são indistinguíveis nesta bancada em p50: a diferença de medianas (0,000 ms) não supera a maior dispersão entre as repetições (0,000 ms). polling a cada 500 ms (keep-alive ligado) ficou abaixo em 0 de 5 repetições.

**Em p95:**

- push por WebSocket ficou abaixo de polling a cada 50 ms (keep-alive ligado) nesta bancada em p95, em 5 de 5 repetições: a diferença de medianas (51,000 ms) não é menor que a maior dispersão entre as repetições (0,000 ms).
- push por WebSocket ficou abaixo de polling a cada 100 ms (keep-alive ligado) nesta bancada em p95, em 5 de 5 repetições: a diferença de medianas (101,000 ms) não é menor que a maior dispersão entre as repetições (0,000 ms).
- push por WebSocket ficou abaixo de polling a cada 250 ms (keep-alive ligado) nesta bancada em p95, em 5 de 5 repetições: a diferença de medianas (251,000 ms) não é menor que a maior dispersão entre as repetições (0,000 ms).
- push por WebSocket ficou abaixo de polling a cada 500 ms (keep-alive ligado) nesta bancada em p95, em 5 de 5 repetições: a diferença de medianas (501,000 ms) não é menor que a maior dispersão entre as repetições (0,800 ms).
- polling a cada 50 ms (keep-alive ligado) e polling a cada 50 ms (keep-alive desligado) são indistinguíveis nesta bancada em p95: a diferença de medianas (0,000 ms) não supera a maior dispersão entre as repetições (1,000 ms). polling a cada 50 ms (keep-alive ligado) ficou abaixo em 0 de 5 repetições.
- polling a cada 100 ms (keep-alive ligado) e polling a cada 100 ms (keep-alive desligado) são indistinguíveis nesta bancada em p95: a diferença de medianas (0,000 ms) não supera a maior dispersão entre as repetições (0,800 ms). polling a cada 100 ms (keep-alive ligado) ficou abaixo em 1 de 5 repetições.
- polling a cada 250 ms (keep-alive ligado) e polling a cada 250 ms (keep-alive desligado) são indistinguíveis nesta bancada em p95: a diferença de medianas (0,000 ms) não supera a maior dispersão entre as repetições (0,800 ms). polling a cada 250 ms (keep-alive ligado) ficou abaixo em 1 de 5 repetições.
- polling a cada 500 ms (keep-alive ligado) e polling a cada 500 ms (keep-alive desligado) são indistinguíveis nesta bancada em p95: a diferença de medianas (0,000 ms) não supera a maior dispersão entre as repetições (1,000 ms). polling a cada 500 ms (keep-alive ligado) ficou abaixo em 1 de 5 repetições.

### A leitura

Três coisas, e a primeira é a mais importante:

**1. O que o polling custa é o intervalo que alguém escolheu.** Compare a
coluna de medianas com os intervalos configurados: o atraso é o intervalo mais
aproximadamente uma requisição. Isto não é uma descoberta sobre protocolos —
é a confirmação, em milissegundos, do que `benchmark/notification/` já tinha
dito em ciclos. **O relógio não acrescentou informação nova aqui; ele
acrescentou a unidade.** Quem quiser outro número escolhe outro intervalo, e é
por isso que publicar um ponto único seria publicar a escolha de quem mediu.

**2. O atraso do push é, essencialmente, o `PATCH`.** Compare `discovery_delay`
do push com `transitionRequestMedian`: o evento já chegou quando a resposta do
`PATCH` volta. A contagem `eventsBeforePatchResponse` diz em quantas das 45
iterações ele chegou **estritamente antes**, em milissegundos inteiros — e ela
é um piso, não um total. Faz sentido estrutural:
`01-rest/nivel-3/exams.controller.ts` emite o evento **depois** de a transição
ser aceita e **antes** de a resposta ser escrita.

**3. O keep-alive custa, e custa abaixo do que este relógio consegue ver.**
Isolar o custo de abrir conexão era o ponto de medir os dois lados, e o
resultado é limpo: `pollConnectingMedian` é **zero** com keep-alive e **não é
zero** sem ele — o `connect` existe, está medido, e cai dentro do atraso. Mas
o atraso em si é lido com um relógio de 1 ms, e o `connect` é uma fração de
milissegundo: as medianas de `discovery_delay` dos dois lados saem **iguais**,
e a regra de indistinguibilidade diz o que tem de dizer.

**Essa é a resposta honesta à ressalva de que o push tem vantagem
estrutural.** Ele tem: a conexão dele já está aberta quando o evento acontece,
e o polling sem keep-alive paga `connect` a cada pergunta. Mas **não é daí
que vem a diferença entre os dois estilos nesta bancada** — a diferença vem de
o push não ter intervalo nenhum. O custo de conexão está medido, publicado e é
pequeno demais para aparecer no atraso; dizer que ele explica a vantagem do
push seria uma afirmação que os números desmentem.

E uma quarta coisa, que esta medição **não** diz: nada sobre o que o push
cobra em estado de servidor, reconexão e entrega. Isso está medido e, no caso
do backpressure, **declaradamente não coberto** na última seção de
[`benchmark/notification/`](../notification/README.md). O polling paga em
largura de banda e em atraso, que são caros e visíveis; o push paga em estado,
reconexão e entrega, que são baratos até não serem.

---

## Como ler as duas réguas sem se enganar

A regra de indistinguibilidade e a contagem ordinal respondem **perguntas
diferentes**, e as listas acima têm casos em que elas parecem brigar.

A regra compara a diferença das medianas com a **maior** das duas dispersões.
É deliberadamente conservadora: a maior dispersão é o quanto esta máquina
conseguiu mexer num número entre duas execuções, e um estilo de medição
instável torna indistinguível toda comparação de que participa.

A contagem ordinal é o instrumento mais fino, e é por isso que ela sai
publicada mesmo quando o veredito é "indistinguível": ela compara repetições
**vizinhas no tempo**, par a par, medidas na mesma rodada.

Quando as duas discordam — mediana separada por menos que a dispersão, mas
contagem ordinal de 5 em 5 —, **as duas leituras estão certas e dizem coisas
diferentes.** O que está publicado como afirmação é a ordinal; o veredito da
regra é o piso de prudência, não o teto do que se pode observar.

### O limite da regra, e por que a frase diz "não é menor que"

A regra é `diferença < dispersão`. No **limite** — diferença exatamente igual
à dispersão — ela separa, porque `2 < 2` é falso. A frase publicada diz, por
isso, que a diferença **não é menor que** a dispersão, e não que ela a
"supera": no limite, "supera" seria simplesmente falso, e o leitor veria uma
frase afirmando que um número supera outro igual a ele.

Isso não é zelo abstrato. **O cenário D mede com `Date.now()`, de resolução de
1 ms**, então as amostras dele são inteiras ou frações curtas e o limite é
alcançado com frequência — a primeira execução dos quatro cenários produziu
exatamente um par ali, e foi ela que obrigou a trocar a redação que a Task 1
tinha publicado. Com a redação atual, **o leitor consegue recalcular o veredito
a partir dos dois números impressos**; com a anterior, não conseguiria, porque
os dois números impressos eram iguais. `aggregate.spec.ts` tem um teste que
fixa a frase exatamente nesse limite.

O **outro** limite da regra — diferença de medianas igual a zero, com
dispersão também zero — aparece três vezes na execução publicada: os três
pares de keep-alive ligado contra desligado em p50, a partir de 100 ms. Ali
`0 < 0` é falso, e a regra crua declararia **distinguíveis** duas
distribuições idênticas. O caso está tratado à parte em `aggregate.ts`
(`medianDifference === 0`), com teste, desde a Task 1 — e esta execução é a
primeira em que ele de fato faz diferença no artefato publicado.

## A conclusão desta bancada

**No cenário A, quase tudo igual, e os três estilos dentro da mesma ordem de
grandeza.** Sem banco, sem disco e sem rede, o que sobra para o relógio contar
é overhead de framework, e os três estilos rodam no **mesmo** framework, sobre
o **mesmo** repositório em memória, com o **mesmo** seed.

**Nos cenários B, C e D, a bancada separa — e separa justamente onde a
separação ensina alguma coisa sobre o que ela NÃO mede:**

| Cenário | A outra medição diz | Esta bancada diz | A lição |
|---|---|---|---|
| B | Protobuf carrega 2,57× menos bytes | o lado de menos bytes não é o que termina mais cedo | bytes só viram tempo quando existe rede |
| C | GraphQL resolve em 1 requisição contra 5 | a diferença existe, com magnitude sem relação com 5:1 | contagem de idas e voltas vira tempo multiplicada pelo RTT, e aqui o RTT é zero |
| D | polling gasta 24 requisições e perde transições | o atraso do polling é o intervalo escolhido | o relógio acrescenta a unidade, não o achado |

É a evidência mais útil que este arquivo produz: **as outras três medições
deste repositório medem dimensões que esta não enxerga.** Bytes
(`benchmark/payload/`), idas e voltas (`benchmark/roundtrips/`) e ciclos até a
descoberta (`benchmark/notification/`) continuam separando os estilos depois
que o relógio parou de separar — e, no cenário B, continuam separando no
sentido **oposto** ao do relógio.

## Reproduzir

```
yarn benchmark:latency
```

Sobe `rest-nivel-2`, `grpc` e `graphql` pelo compose (o `depends_on` arrasta
`rest-nivel-0` junto), sonda até cada um responder, roda as 5 rodadas de cada
cenário, agrega, grava `results.json` e derruba tudo no fim. O serviço do
cenário D sobe e desce 45 vezes durante a execução, pelo motivo descrito em
"Os serviços sobem pelo compose".

A execução completa leva da ordem de vinte a trinta minutos nesta máquina, e a
maior parte disso é o cenário D: ele passa cerca de sete minutos e meio apenas
esperando os intervalos de polling que mede, e reinicia o serviço 45 vezes.

**Rodar duas vezes produz dois arquivos diferentes.** É o comportamento
esperado, é por isso que não há `git diff --exit-code` aqui, e é por isso que
o artefato publica dispersão ao lado de cada número.

Se a regeneração mudar algum veredito de indistinguibilidade, `yarn test`
fica vermelho até que as frases deste arquivo sejam atualizadas a partir do
novo `results.json`. É o que substitui o guarda de diff.

## Onde estes números foram usados — e onde não foram

[`docs/adr-001-escolha-de-estilo-de-api.md`](../../docs/adr-001-escolha-de-estilo-de-api.md)
é o veredito do repositório: a escolha de estilo por fluxo, com o campo do
`results.json` que sustenta cada uma. Duas coisas que ele faz com os números
deste arquivo e que vale conhecer antes de citá-los:

- **Ele usa a leitura de latência onde ela cabe** — para apoiar REST nível 2
  na leitura (cenários A e B) e GraphQL na visão composta (cenário C, com a
  ressalva de que a magnitude não transporta) — e **declara que o cenário D
  não decidiu nada**: o fluxo de notificação é do WebSocket por uma
  propriedade estrutural medida em `benchmark/notification/` (polling entrega
  estado, push entrega transições), não por milissegundos.
- **Ele declara a contradição em vez de escondê-la.** A tabela de abertura do
  README raiz dá "solicitar exame" ao gRPC, e estes números dizem que o gRPC
  tem a maior mediana em todas as comparações de **p50** de que ele participa,
  sem a regra nunca o colocar abaixo de ninguém em nenhuma das 16 — inclusive
  no cenário B, onde a vantagem de bytes dele é maior. (No p95 do cenário B é o
  GraphQL que tem a maior mediana; os dois são indistinguíveis ali.) A escolha nunca foi por desempenho, e o ADR diz isso
  com todas as letras.
