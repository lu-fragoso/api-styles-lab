# Medição de latência — cenário A, ler um exame

> **Estado:** só o **cenário A** está publicado. B (listar 50), C (visão
> composta) e D (notificação em tempo) são as tasks seguintes do plano.

## Leia isto antes de qualquer número

**Esta bancada não mede o que um leitor vai supor que ela mede.**

Os repositórios são em memória (`shared/repositories/`). Não há banco, não há
disco, não há rede — k6 e serviços estão na mesma rede de containers, no mesmo
host. O trabalho por requisição é desprezível: achar um objeto num `Map` e
serializá-lo. Então o que o relógio está contando é, em boa parte, **overhead
de framework e de loopback**, não "o protocolo".

Isso não torna a medição inútil. O cenário A existe exatamente para expor
overhead puro de protocolo — serialização, parsing, o custo do HTTP/2 contra
o HTTP/1.1, o custo de resolver um grafo GraphQL — e é isso que ela mede. É
uma pergunta legítima e respondível aqui.

O que **não** é respondível aqui:

- **Nada sobre produção.** Com um banco no caminho, a latência de I/O domina
  e a diferença entre protocolos vira ruído. Um leitor que extrapolar estes
  números para um sistema real vai errar.
- **Nada sobre rede.** Sem RTT, a vantagem de uma ida e volta contra cinco
  — medida em [`benchmark/roundtrips/`](../roundtrips/README.md) — fica
  **invisível** aqui. Aquela medição de contagem é mais informativa sobre
  rede do que esta de tempo, e as duas precisam ser lidas juntas.
- **Nada sobre concorrência alta.** São 10 usuários virtuais, não mil.
- **Nada sobre outra máquina.** O bloco `environment` do `results.json`
  existe para isso: dois números deste arquivo medidos em máquinas
  diferentes não são comparáveis, e o arquivo diz isso no próprio topo.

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
o `results.json` publicado e falha se eles divergirem.** Cada frase da seção
"O que esta bancada separou" abaixo é gerada por `renderComparisonClaim` a
partir dos campos numéricos do artefato; o teste recalcula a frase e exige
encontrá-la aqui, palavra por palavra. Afirmar diferença onde a regra diz
indistinguível deixa de ser questão de disciplina e passa a ser teste
vermelho. O mesmo teste varre este arquivo recusando afirmação cardinal
(percentual ou fator de velocidade).

A medição não reproduz; **a agregação reproduz**, e é ela que está testada.
`aggregate.spec.ts` roda sobre dados fixos, sem subir serviço nenhum — é a
única parte verificável deste benchmark, e por isso ela mora num módulo
separado.

## A promessa de "uso de CPU" foi retirada, e este é o motivo

A §4.4 do spec e a linha de métricas do README raiz prometiam **uso de CPU,
com k6**. A promessa saiu nesta task, dos dois lugares. Quatro razões, e a
quarta é a que decide:

1. **O k6 mede o cliente, não o servidor.** Ele não tem acesso ao processo
   sob teste; não existe métrica de k6 que entregue CPU do servidor.
2. **Medir direito exigiria mudar código de produção** (`process.cpuUsage()`
   instrumentado nos sete serviços) — e este plano é explícito em não
   acrescentar código de produção nenhum.
3. **O caminho sem instrumentar (`docker stats`) mediria outra coisa.** Uma
   repetição deste cenário leva poucos segundos, dos quais a carga ocupa uma
   fração; uma amostragem de intervalo fixo por cima disso seria dominada
   pelo tempo ocioso e pelo alinhamento da janela de amostragem. Para um
   número utilizável seria preciso um perfil de carga sustentada — ou seja,
   outro benchmark, não o cenário A.
4. **E mesmo medida, ela responderia à pergunta errada.** Seria CPU de
   NestJS e do V8, não CPU de protocolo — o mesmo overhead de framework que
   já domina a latência aqui. Um número que responde a uma pergunta
   diferente do seu rótulo é pior que nenhum número.

O que não era aceitável era a linha continuar prometendo uma métrica que
nenhum arquivo produz. Foi exatamente o defeito corrigido em
`hospital-integration` em 24/12, e medir mal para manter a linha de pé seria
o mesmo defeito com um número grudado nele.

## O cenário A não se aplica ao WebSocket

Os três estilos medidos são REST nível 2, gRPC e GraphQL. O WebSocket **fica
de fora, declaradamente**, e não por esquecimento.

"Ler um exame" é uma pergunta com resposta. O canal da porta 3030 não
responde perguntas: ele empurra transições de estado para quem assinou. As
únicas mensagens que um cliente pode mandar são `subscribe` e `unsubscribe`
(`04-websocket/protocol.ts`). Montar um "read one" por cima dele exigiria
inventar uma mensagem de requisição que o protocolo não tem — e o número
resultante mediria a invenção, não o estilo.

O que o WebSocket tem é o **cenário D**, já medido em ciclos em
[`benchmark/notification/`](../notification/README.md) e a ser medido em
tempo na Task 3 deste plano.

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

### Nada é medido antes de o serviço responder de verdade

Duas sondagens por estilo, as duas por **tentativa-até-responder** — nenhuma
por espera de tempo fixo:

1. **Do host, pela porta publicada.** Prova que o processo está de pé e que
   devolve `EXM-00001` no corpo. O id conferido é o que o serviço
   **devolveu**, não o que foi pedido.
2. **Pela rede do compose.** Um container k6 de 1 VU falando com o nome do
   serviço — exatamente o caminho que vai ser medido. A primeira sondagem
   prova que o servidor existe; esta prova que o k6 chega nele.

As requisições gastas sondando estão contadas em
`scenarioA.warmup.requestsSpentProbingReadiness`. Elas chegaram ao servidor
antes da medição, então estão declaradas.

### Aquecimento explícito, descartado e contado

As primeiras requisições mentem: o V8 do servidor ainda não compilou os
caminhos quentes, a conexão ainda não existe, o roteador do Nest ainda não
resolveu a rota. Nos testes de fumaça que validaram o arnês, a fase de
aquecimento saiu acima da fase medida nos três estilos — mediana maior e
máximo numa outra ordem de grandeza.

O artefato publica **as contagens** do que foi descartado, não as durações da
fase de aquecimento, e isso é deliberado: um número publicado aqui seria lido
como resultado, e o resultado do aquecimento é justamente o que esta medição
decidiu não usar.

O aquecimento roda **dentro do mesmo processo k6** da medição — nas primeiras
20 iterações de cada VU — e é descartado **por tag**: tudo que ele emite
recebe `phase=warmup`, e o número publicado sai da submétrica
`{phase:measure}`. Um aquecimento em processo separado não resolveria o
problema da conexão: a conexão que ele abriu morreria com ele, e a medição
voltaria a pagar o `connect`.

**A contagem do descartado é leitura, não eco da configuração.** Ela sai dos
contadores do próprio k6 (`{phase:warmup}`) e `run.ts` **se recusa a
publicar** se o contado divergir do pedido — é essa conferência que pegaria
um redirecionamento, uma retentativa ou um `return` cedo acrescentando ou
subtraindo requisições. Os números estão em `scenarioA.warmup`.

### Perfil de carga e ordem das repetições

10 VUs, executor `per-vu-iterations`, 20 iterações de aquecimento e 200 de
medição por VU — **200 requisições descartadas e 2.000 medidas por
repetição**, 5 repetições por estilo.

`per-vu-iterations` e não `shared-iterations`: com iterações compartilhadas o
k6 distribui o trabalho dinamicamente e cada VU faz um número diferente de
iterações, o que faria o contador de iteração deixar de separar aquecimento
de medição em todas elas.

As repetições são **intercaladas em rodadas**, e a ordem gira a cada rodada
(`scenarioA.load.rounds`). Duas razões que se somam: a repetição *i* de cada
estilo acontece sob a mesma carga de máquina — é isso que torna a contagem
ordinal par a par honesta —, e nenhum estilo ocupa sempre a mesma posição
dentro da rodada.

### O que o relógio conta

| Estilo | Métrica | O que ela inclui |
|---|---|---|
| REST nível 2, GraphQL | `http_req_duration` | `sending + waiting + receiving`; **não** inclui `blocked` nem `connecting` |
| gRPC | `grpc_req_duration` | tempo entre enviar a requisição e receber a resposta |

As duas definições são próximas, **não idênticas**, e as duas excluem o
estabelecimento de conexão. Os dois lados usam conexão persistente na fase
medida: o cliente HTTP do k6 reaproveita conexão por VU por padrão, e o
cliente gRPC conecta uma vez por VU, na primeira iteração — que é de
aquecimento. O nome da métrica usada em cada estilo está no `results.json`
(`durationMetric`), porque essa escolha é parte do número.

`iterationDurationP95` entra como leitura **secundária**, e com uma ressalva
que a desqualifica como manchete: ela inclui o JavaScript do cenário, e o
cenário HTTP faz `JSON.parse` do corpo em JS enquanto o cenário gRPC recebe a
mensagem já decodificada pelo Go do k6. Ela é enviesada contra os estilos
HTTP por um custo que é do cliente de teste, não do servidor. Está publicada
porque, se ela contasse uma história diferente da métrica de protocolo, isso
precisaria estar visível.

### A guarda contra medir a coisa errada

**Uma URL errada devolve 404 depressa.** Um cenário que mede 404 publica
números excelentes e sem relação nenhuma com ler um exame — e é o tipo de
defeito que um benchmark de latência esconde muito bem.

Por isso cada iteração verifica o **corpo**, não o status:

- REST: `JSON.parse(body).id === "EXM-00001"`.
- GraphQL: `data.exam.id === "EXM-00001"` **e** ausência de `errors` —
  GraphQL devolve 200 com `errors` quando a consulta quebra, então conferir
  status aqui seria medir uma consulta inválida.
- gRPC: `status === StatusOK` e `message.id === "EXM-00001"`.

O nome da verificação carrega o id do exame (`body is exam EXM-00001`), ele
aparece no `results.json`, e `run.ts` o compara com o id que pediu. Sem isso,
"as verificações passaram" não diria **qual** exame foi lido.

Além disso: `checks: ['rate==1.00']` é um threshold de verdade. Uma
verificação falha faz o k6 sair com 99 e `run.ts` aborta **sem publicar**. E
o número de verificações bem-sucedidas é conferido contra o esperado —
4.400 por repetição (2.200 iterações × 2 verificações) —, o que pega um
cenário que retorna cedo e verifica menos corpos do que mede.

### O que cada estilo pede, e a assimetria que sobra

| Estilo | Operação |
|---|---|
| REST nível 2 | `GET /exams/EXM-00001` |
| gRPC | `exams.ExamsService/GetExam` |
| GraphQL | `POST /graphql` com `exam(id:)` |

A consulta GraphQL pede `id, type, status, requestedAt, completedAt` e
`result { values { key value } notes }`. Ela **não** pede `patient` nem
`requester`: isso seria a visão composta, que é o cenário C.

Fica uma assimetria declarada: o `Exam` do schema GraphQL não tem
`patientId` nem `requesterCrm` (decisão 1 de `03-graphql/schema.graphql` —
num grafo o que existe é a aresta, não a chave estrangeira), enquanto o corpo
do REST nível 2 e a mensagem do gRPC têm os dois campos. **Os três payloads
não são idênticos, e esta bancada não corrige isso.** Quem mede bytes é
[`benchmark/payload/`](../payload/README.md).

## Resultado

Medido com `yarn benchmark:latency`. Todos os números em milissegundos,
**mediana das 5 repetições com o intervalo min–max ao lado** — nunca um
número sozinho. Reproduzir dá outros números; é por isso que a dispersão está
publicada junto, e é por isso que não há guarda de diff.

### p50

| Estilo | Mediana das 5 | Intervalo (min–max) | Dispersão |
|---|---|---|---|
| REST nível 2 | **1,018** | 0,987 – 1,187 | 0,200 |
| GraphQL | **1,967** | 1,865 – 2,566 | 0,701 |
| gRPC | **2,414** | 2,312 – 2,692 | 0,380 |

### p95

| Estilo | Mediana das 5 | Intervalo (min–max) | Dispersão |
|---|---|---|---|
| REST nível 2 | **2,354** | 2,124 – 3,140 | 1,016 |
| GraphQL | **4,072** | 3,848 – 5,918 | 2,070 |
| gRPC | **4,592** | 3,839 – 6,786 | 2,947 |

## O que esta bancada separou

As frases abaixo **saem de `aggregate.ts`**, a partir dos campos numéricos do
`results.json`, e `aggregate.spec.ts` falha se alguma delas sumir daqui ou
divergir do artefato. São pares, não um ranking: a relação "indistinguível"
**não é transitiva**, e uma ordenação total dos três estilos esconderia
exatamente isso.

**Em p50 — a bancada separou:**

- REST nível 2 ficou abaixo de gRPC nesta bancada em p50, em 5 de 5 repetições: a diferença de medianas (1,396 ms) supera a maior dispersão entre as repetições (0,380 ms).
- REST nível 2 ficou abaixo de GraphQL nesta bancada em p50, em 5 de 5 repetições: a diferença de medianas (0,949 ms) supera a maior dispersão entre as repetições (0,701 ms).
- gRPC e GraphQL são indistinguíveis nesta bancada em p50: a diferença de medianas (0,447 ms) não supera a maior dispersão entre as repetições (0,701 ms). gRPC ficou abaixo em 0 de 5 repetições.

**Em p95 — a bancada não separou nada:**

- REST nível 2 e gRPC são indistinguíveis nesta bancada em p95: a diferença de medianas (2,238 ms) não supera a maior dispersão entre as repetições (2,947 ms). REST nível 2 ficou abaixo em 5 de 5 repetições.
- REST nível 2 e GraphQL são indistinguíveis nesta bancada em p95: a diferença de medianas (1,718 ms) não supera a maior dispersão entre as repetições (2,070 ms). REST nível 2 ficou abaixo em 5 de 5 repetições.
- gRPC e GraphQL são indistinguíveis nesta bancada em p95: a diferença de medianas (0,520 ms) não supera a maior dispersão entre as repetições (2,947 ms). gRPC ficou abaixo em 1 de 5 repetições.

### Como ler as duas réguas sem se enganar

A regra de indistinguibilidade e a contagem ordinal respondem **perguntas
diferentes**, e a lista acima tem um caso em que elas parecem brigar.

A regra compara a diferença das medianas com a **maior** das duas dispersões.
É deliberadamente conservadora: a maior dispersão é o quanto esta máquina
conseguiu mexer num número entre duas execuções, e um estilo de medição
instável torna indistinguível toda comparação de que participa — ver gRPC em
p95, cuja dispersão de 2,947 ms é maior que qualquer diferença de medianas da
tabela.

A contagem ordinal é o instrumento mais fino, e é por isso que ela sai
publicada mesmo quando o veredito é "indistinguível": ela compara repetições
**vizinhas no tempo**, par a par, medidas na mesma rodada.

O caso que exige atenção: em p95, REST nível 2 ficou abaixo do gRPC em 5 de 5
repetições, e os intervalos das duas amostras (2,124–3,140 contra
3,839–6,786) **não se encostam**. Ainda assim a regra diz indistinguível,
porque a dispersão do gRPC é maior que a distância entre as medianas. **As
duas leituras estão certas e dizem coisas diferentes.** O que está publicado
como afirmação é a ordinal; o veredito da regra é o piso de prudência, não o
teto do que se pode observar.

### Os números não se repetiram; os vereditos, sim

O arnês foi rodado duas vezes seguidas, na mesma máquina, com o mesmo código.
**Nenhum dos doze números das tabelas acima se repetiu** — era o esperado, e
é o motivo de este arquivo não ter guarda de diff. Mas **os seis vereditos
saíram idênticos**: os dois mesmos pares distinguíveis em p50, os mesmos
quatro indistinguíveis, e a mesma contagem ordinal em todos os seis.

Isso não prova que a regra é estável — duas execuções não provam estabilidade,
e nada aqui promete que a terceira concorde. O que isso mostra é mais modesto
e mais útil: **o dispositivo que substituiu o guarda de diff sobreviveu à
variação que derrubaria o guarda de diff.** A execução publicada é a segunda;
a primeira não está versionada, porque publicar duas execuções lado a lado
convidaria exatamente a comparação entre elas que a seção de ressalvas acima
pede para não fazer.

### E a conclusão provável desta bancada

**Quase tudo igual, e os três estilos dentro da mesma ordem de grandeza — de
um a dois milissegundos e meio no p50, de dois a cinco no p95.** Isso é um resultado, e
provavelmente o certo aqui: sem banco, sem disco e sem rede, o que sobra para
o relógio contar é overhead de framework, e os três estilos rodam no **mesmo**
framework, sobre o **mesmo** repositório em memória, com o **mesmo** seed.

É também a evidência mais útil que este arquivo produz: **as outras três
medições deste repositório medem dimensões que esta não enxerga.** Bytes
(`benchmark/payload/`), idas e voltas (`benchmark/roundtrips/`) e ciclos até
a descoberta (`benchmark/notification/`) continuam separando os estilos
depois que o relógio parou de separar.

## Reproduzir

```
yarn benchmark:latency
```

Sobe `rest-nivel-2`, `grpc` e `graphql` pelo compose (o `depends_on` arrasta
`rest-nivel-0` junto), sonda até cada um responder, roda as 5 rodadas,
agrega, grava `results.json` e derruba o compose no fim.

**Rodar duas vezes produz dois arquivos diferentes.** É o comportamento
esperado, é por isso que não há `git diff --exit-code` aqui, e é por isso que
o artefato publica dispersão ao lado de cada número.

Se a regeneração mudar algum veredito de indistinguibilidade, `yarn test`
fica vermelho até que as frases desta seção sejam atualizadas a partir do
novo `results.json`. É o que substitui o guarda de diff.
