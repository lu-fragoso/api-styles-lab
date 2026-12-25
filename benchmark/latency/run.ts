import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { cpus, platform, release } from 'node:os'
import { join, resolve } from 'node:path'
import { createExamsClient } from '../../02-grpc/grpc-client'
import {
  compare,
  readCheckCounts,
  readMetricValue,
  roundMs,
  summarise,
  type Comparison,
  type Dispersion,
  type K6Summary,
} from './aggregate'
import {
  assertPoolDrained,
  assertSameComposedView,
  assertSameListing,
  assertSameReadOne,
  assertSameRestRoundtrip,
  assertSameTransition,
  readPublishedComposedScenario,
  readPublishedListing,
  readPublishedReadOne,
  readPublishedTransition,
  type ComposedView,
} from './same-data'

// ---------------------------------------------------------------------------
// O ORQUESTRADOR DOS QUATRO CENÁRIOS.
//
// Diferente dos outros três benchmarks deste repositório, este NÃO produz um
// arquivo reproduzível byte a byte, e por isso `benchmark/latency/results.json`
// é o único artefato sem `git diff --exit-code` no CI. Ler o README ao lado
// antes de ler um número daqui.
//
// O que este arquivo garante, já que o guarda de diff não pode garantir nada:
//
//   1. cada estilo roda 5 vezes, em processos k6 SEPARADOS, intercalados em
//      rodadas — não cinco vezes seguidas o REST, depois cinco o gRPC;
//   2. nada é medido antes de o serviço ter de fato respondido, com o corpo
//      certo, por sondagem — nunca por espera de tempo fixo;
//   3. cada execução aquece e descarta, e o descartado é CONTADO pelo k6 e
//      conferido contra o esperado antes de publicar;
//   4. se qualquer verificação de corpo falhar em qualquer execução, nada é
//      publicado. Medir 404 é rápido e não tem nada a ver com ler um exame;
//   5. os QUATRO cenários medem, em tempo, EXATAMENTE os dados que
//      `benchmark/payload/`, `benchmark/roundtrips/` e
//      `benchmark/notification/` mediram em bytes, em requisições e em
//      ciclos — e `same-data.ts` recusa a medição se divergirem. O cenário A
//      era a exceção até a Task 4: ele carregava o id do exame como constante
//      escrita à mão. Agora ele o LÊ do artefato de payload, como os outros.
//
// A ESTRUTURA. Um `ScenarioSpec` por cenário, um `StyleSpec` por estilo
// dentro dele. Tudo que muda de um cenário para outro — o script, o perfil de
// carga, a métrica publicada, os nomes das verificações, as contagens
// fixadas, as sondagens, as guardas — é DADO do spec; o laço que mede é um
// só. A Task 1 deixou `STYLES`, o caminho do script e `CHECKS_PER_ITERATION`
// presos ao cenário A, e é essa amarração que esta task desfez.
// ---------------------------------------------------------------------------

const REPO_ROOT = resolve(__dirname, '..', '..')
const PROTO_IMPORT_PATH_IN_CONTAINER = '/repo/02-grpc'
const scenarioPath = (file: string): string => `/repo/benchmark/latency/scenarios/${file}`

/** A imagem fica PINADA na tag, e esse é o motivo principal de o k6 rodar em
 *  container em vez de instalado no host: a versão da ferramenta entra no
 *  artefato sem depender do que está instalado na máquina de quem rodou. */
const K6_IMAGE = 'grafana/k6:1.3.0'

/** A imagem dos serviços, construída pelo compose. Usada também pelas
 *  sondagens que precisam rodar DENTRO da rede de containers. */
const SERVICE_IMAGE = 'api-styles-lab:local'

const REPETITIONS = 5

/** `docker compose up -d` sobe estes; o `depends_on` do compose arrasta
 *  `rest-nivel-0` junto (ver o cabeçalho do `docker-compose.yml`). O serviço
 *  `websocket` NÃO está aqui — ver `WEBSOCKET_CONTAINER`. */
const COMPOSE_SERVICES = ['rest-nivel-2', 'grpc', 'graphql'] as const

/** O cenário D sobe o serviço `websocket` com `docker compose run`, e não com
 *  `docker compose up`, de propósito. Duas razões:
 *
 *  1. **O cenário D reinicia o serviço antes de CADA execução de k6** (45
 *     vezes numa rodada completa), porque a tabela de transições é
 *     unidirecional: um exame aceita `requested -> collected` uma vez e nunca
 *     mais, e um processo recém-iniciado volta a ter os 50 exames do seed em
 *     `requested`. Um serviço que ocupa porta do host não pode ser reiniciado
 *     assim sem disputar a porta com qualquer outra coisa ligada nela —
 *     inclusive um `yarn start:websocket` esquecido aberto, que foi
 *     exatamente o que aconteceu na máquina em que este artefato foi gerado.
 *  2. **A porta publicada não é usada por nada da medição.** O caminho medido
 *     é a rede do compose, igual aos outros três cenários. `compose run` sem
 *     `--service-ports` não publica porta nenhuma.
 *
 *  O preço é que a sondagem de prontidão do cenário D não sai do host: ela
 *  roda num container na mesma rede, com a mesma imagem dos serviços. A
 *  semântica é a mesma — "o processo respondeu o corpo certo" —, e está
 *  declarada no artefato. */
const WEBSOCKET_SERVICE = 'websocket'
const WEBSOCKET_CONTAINER = 'api-styles-lab-latency-websocket'
const WEBSOCKET_PORT = 3030

const SUMMARY_BEGIN = '<<<K6-SUMMARY-BEGIN>>>'
const SUMMARY_END = '<<<K6-SUMMARY-END>>>'

// ---------------------------------------------------------------------------
// Specs
// ---------------------------------------------------------------------------

interface StyleSpec {
  /** Chave no `results.json`. */
  readonly key: string
  /** O valor de `STYLE` que o SCRIPT do cenário entende, quando ele difere da
   *  chave do artefato. No cenário D a chave carrega o intervalo e o
   *  keep-alive (`polling-250ms-keepalive-off`) porque é ela que separa nove
   *  medições no JSON, mas o script só conhece dois caminhos de código
   *  (`polling` e `push`); o resto chega por variáveis próprias. Sem esta
   *  separação, ou o artefato perderia os nove rótulos, ou o script ganharia
   *  um parser de nome de chave — e um nome de chave virando configuração é
   *  como um rótulo e o que ele mede começam a divergir. */
  readonly scriptStyle?: string
  /** Como o estilo aparece na prosa — entra literalmente na frase publicável. */
  readonly label: string
  /** O alvo como o k6 o enxerga de DENTRO da rede do compose. Um container
   *  não enxerga o `localhost` do host; aqui nem precisa, porque os dois
   *  lados estão na mesma rede. */
  readonly target: string
  /** A métrica cuja submétrica `{phase:measure}` produz o p50 e o p95
   *  publicados. Pode ser nativa do protocolo (`http_req_duration`,
   *  `grpc_req_duration`) ou customizada pelo cenário
   *  (`composed_view_duration`, `discovery_delay`). */
  readonly durationMetric: string
  readonly operation: string
  /** Variáveis de ambiente específicas deste estilo. */
  readonly env: Readonly<Record<string, string>>
  /** Os nomes das verificações que este estilo DEVE ter executado, e nenhum
   *  outro. Carregam o dado medido (o id do exame, a faixa da lista, a
   *  transição) de propósito: "as verificações passaram" precisa dizer o que
   *  foi verificado. */
  readonly checkNames: readonly string[]
  /** Contadores fixados, por fase. A chave é o nome da submétrica com `PHASE`
   *  no lugar do valor da tag; o valor é quantas emissões cada ITERAÇÃO
   *  produz. É a conferência que pega um redirecionamento, uma retentativa ou
   *  um `return` cedo acrescentando ou subtraindo requisições. */
  readonly countPins: Readonly<Record<string, number>>
  /** Leituras adicionais da fase medida, publicadas com dispersão ao lado dos
   *  p50/p95. Cada uma é uma estatística LIDA do resumo do k6. */
  readonly extraReadings?: Readonly<Record<string, readonly [string, string]>>
}

interface ScenarioSpec {
  readonly key: string
  readonly operation: string
  readonly script: string
  readonly vus: number
  readonly warmupIterations: number
  readonly measuredIterations: number
  readonly styles: readonly StyleSpec[]
  /** `undefined` significa "todos os pares". O cenário D declara os seus,
   *  porque nove estilos dariam 36 pares e a maioria deles não responde
   *  pergunta nenhuma. */
  readonly comparisonPairs?: ReadonlyArray<readonly [string, string]>
  /** Se a prontidão é confirmada também por uma execução de k6 de 1 VU e 1
   *  iteração na rede do compose — EXATAMENTE o caminho que vai ser medido.
   *  É `false` só no cenário D, e por um motivo que não é conveniência: ali
   *  cada iteração CONSOME uma transição do lote, e uma sondagem que gasta
   *  duas quebraria a pós-condição de que as 50 foram consumidas pela
   *  medição. O cenário D sonda do mesmo jeito — de dentro da rede —, mas com
   *  uma leitura que não muda estado (ver `freshTransitionPool`). */
  readonly networkProbe: boolean
  /** `iteration_duration` entra como leitura secundária onde ela significa
   *  alguma coisa. No cenário D ela é dominada pelo `sleep` configurado, e
   *  publicá-la seria publicar a configuração de volta. */
  readonly publishIterationDuration: boolean
  readonly notes: Readonly<Record<string, unknown>>
  readonly notApplicable: Readonly<Record<string, string>>
  /** Sondagem de prontidão e guardas de mesmos dados. Roda uma vez, antes de
   *  qualquer medição, e devolve o que vai publicado. */
  readonly prepare: () => Promise<Record<string, unknown>>
  /** Roda antes de CADA execução de k6 e devolve ambiente extra. O cenário D
   *  reinicia o serviço aqui. */
  readonly beforeEachRun?: () => Promise<Record<string, string>>
  /** Roda depois de CADA execução de k6 bem-sucedida. O cenário D confere
   *  aqui a pós-condição de que o lote foi todo consumido. */
  readonly afterEachRun?: () => void
}

// ---------------------------------------------------------------------------
// Processos externos
// ---------------------------------------------------------------------------

/** `execFileSync` e não `exec`: sem shell no caminho, nenhum argumento é
 *  reinterpretado. No Git Bash do Windows, um `/repo/...` passado por shell
 *  vira `C:/Program Files/Git/repo/...` — custou uma execução descobrir. */
function run(file: string, args: readonly string[]): string {
  return execFileSync(file, [...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  }).trim()
}

function runQuiet(file: string, args: readonly string[]): void {
  spawnSync(file, [...args], { cwd: REPO_ROOT, encoding: 'utf8' })
}

function composeUp(): void {
  run('docker', ['compose', 'up', '-d', ...COMPOSE_SERVICES])
}

function composeDown(): void {
  runQuiet('docker', ['rm', '-f', WEBSOCKET_CONTAINER])
  run('docker', ['compose', 'down'])
}

/** O nome da rede não é escrito à mão: sai do container que o compose criou.
 *  Escrever `api-styles-lab_default` aqui funcionaria até alguém rodar o
 *  compose com `-p` e a medição passar a falar com o nada. */
function composeNetwork(): string {
  const containerId = run('docker', ['compose', 'ps', '-q', COMPOSE_SERVICES[0]])
  if (containerId === '') {
    throw new Error(`docker compose ps -q ${COMPOSE_SERVICES[0]} returned nothing`)
  }
  const networks = run('docker', [
    'inspect',
    '-f',
    '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}} {{end}}',
    containerId,
  ])
    .split(/\s+/)
    .filter((name) => name !== '')
  if (networks.length !== 1) {
    throw new Error(
      `expected exactly one docker network for ${COMPOSE_SERVICES[0]}, got [${networks.join(', ')}]`,
    )
  }
  return networks[0] as string
}

/** Sobe (ou RESSOBE) o serviço do cenário D, com o estado em memória zerado. */
function restartWebsocketService(): void {
  runQuiet('docker', ['rm', '-f', WEBSOCKET_CONTAINER])
  run('docker', ['compose', 'run', '-d', '--name', WEBSOCKET_CONTAINER, WEBSOCKET_SERVICE])
}

/** Executa um script Node DENTRO da rede de containers, com a mesma imagem
 *  dos serviços. É a sondagem do cenário D: o serviço dele não publica porta
 *  no host, então "do host, pela porta publicada" não existe ali. */
function probeInsideNetwork(script: string): string {
  const result = spawnSync(
    'docker',
    ['run', '--rm', '--network', NETWORK, SERVICE_IMAGE, 'node', '-e', script],
    { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
  )
  if (result.error !== undefined) throw result.error
  if (result.status !== 0) {
    throw new Error(`in-network probe exited ${String(result.status)}: ${result.stderr ?? ''}`)
  }
  return (result.stdout ?? '').trim()
}

interface K6Run {
  readonly summary: K6Summary
  readonly exitCode: number
}

interface Load {
  readonly vus: number
  readonly warmupIterations: number
  readonly measuredIterations: number
}

function runK6(
  scenario: ScenarioSpec,
  style: StyleSpec,
  extraEnv: Readonly<Record<string, string>>,
  load: Load = scenario,
): K6Run {
  const env: Record<string, string> = {
    // O k6 manda um relatorio anonimo de uso para a Grafana a CADA execucao,
    // por padrao. Nao vai script nem URL — versao, SO, numero de VUs —, mas
    // vai, e uma rodada completa deste benchmark sao dezenas de execucoes.
    //
    // Desligado por tres motivos, e o terceiro e o que decide: nada neste
    // repositorio deveria sair da maquina sem decisao explicita; a chamada e
    // tempo de rede dentro de uma medicao de tempo; e uma medicao que depende
    // de alcancar um servidor externo falha diferente quando a rede cai, o que
    // e a ultima coisa que se quer num numero publicado.
    K6_NO_USAGE_REPORT: 'true',
    STYLE: style.scriptStyle ?? style.key,
    TARGET: style.target,
    VUS: String(load.vus),
    WARMUP_ITERATIONS: String(load.warmupIterations),
    MEASURED_ITERATIONS: String(load.measuredIterations),
    ...style.env,
    ...extraEnv,
  }
  const envArgs = Object.entries(env).flatMap(([name, value]) => ['-e', `${name}=${value}`])

  const result = spawnSync(
    'docker',
    [
      'run',
      '--rm',
      '--network',
      NETWORK,
      '-v',
      `${REPO_ROOT}:/repo:ro`,
      ...envArgs,
      K6_IMAGE,
      'run',
      '--quiet',
      scenario.script,
    ],
    { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 },
  )
  if (result.error !== undefined) throw result.error

  const stdout = result.stdout ?? ''
  const begin = stdout.indexOf(SUMMARY_BEGIN)
  const end = stdout.indexOf(SUMMARY_END)
  if (begin === -1 || end === -1) {
    throw new Error(
      `k6 (${scenario.key}/${style.key}) produced no summary between the sentinels.\n` +
        `exit=${String(result.status)}\nstdout:\n${stdout.slice(0, 4000)}\n` +
        `stderr:\n${(result.stderr ?? '').slice(0, 4000)}`,
    )
  }
  const json = stdout.slice(begin + SUMMARY_BEGIN.length, end).trim()
  return { summary: JSON.parse(json) as K6Summary, exitCode: result.status ?? -1 }
}

// ---------------------------------------------------------------------------
// Sondagens: tentar até responder, nunca esperar um tempo fixo
// ---------------------------------------------------------------------------

const READINESS_DEADLINE_MS = 180_000
const READINESS_GAP_MS = 150

/** A pausa entre TENTATIVAS, que é outra coisa que esperar um tempo fixo
 *  antes de medir: o laço só sai quando a resposta chega, e o `sleep` existe
 *  para não transformar a sondagem em espera ocupada. */
function pause(ms: number): Promise<void> {
  return new Promise((done) => {
    setTimeout(done, ms)
  })
}

/** Tenta até `probe` devolver sem lançar, ou até o prazo. Devolve quantas
 *  tentativas foram precisas: `1` significa "já estava de pé". */
async function pollUntilAnswered<T>(
  what: string,
  probe: () => Promise<T>,
): Promise<{ attempts: number; value: T }> {
  const deadline = Date.now() + READINESS_DEADLINE_MS
  let attempts = 0
  let lastError = 'never attempted'
  while (Date.now() < deadline) {
    attempts += 1
    try {
      return { attempts, value: await probe() }
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error)
    }
    await pause(READINESS_GAP_MS)
  }
  throw new Error(`${what} never answered correctly after ${attempts} attempts: ${lastError}`)
}

async function getJson(url: string): Promise<unknown> {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`GET ${url} -> HTTP ${response.status}`)
  return response.json()
}

async function postGraphql(
  url: string,
  query: string,
  variables?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(variables === undefined ? { query } : { query, variables }),
  })
  if (!response.ok) throw new Error(`POST ${url} -> HTTP ${response.status}`)
  const body = (await response.json()) as { errors?: unknown; data?: Record<string, unknown> }
  // GraphQL devolve 200 com `errors`. Aceitar o status seria aceitar a falha.
  if (body.errors !== undefined) throw new Error(`GraphQL errors: ${JSON.stringify(body.errors)}`)
  if (body.data === undefined || body.data === null) throw new Error('GraphQL answered no data')
  return body.data
}

function idsOf(value: unknown, where: string): readonly string[] {
  if (!Array.isArray(value)) throw new Error(`${where}: expected an array, got ${typeof value}`)
  return value.map((item, index) => {
    const id = (item as { id?: unknown }).id
    if (typeof id !== 'string') throw new Error(`${where}[${index}] has no string \`id\``)
    return id
  })
}

/** A SEGUNDA sondagem, e a que importa mais: ela usa EXATAMENTE o caminho que
 *  vai ser medido — um container k6 na rede do compose, falando com o nome do
 *  serviço, rodando o MESMO script do cenário. A sondagem do host prova que o
 *  processo está de pé; esta prova que o k6 chega nele e recebe o corpo certo.
 *  As duas são por tentativa-até-responder.
 *
 *  O que ela devolve é `iterations`, LIDO do contador do k6, e não o número de
 *  verificações: as duas coisas são diferentes sempre que uma iteração faz
 *  mais de uma verificação — que é o caso de todos os cenários daqui. Um campo
 *  chamado "requisições gastas sondando" que na verdade contasse verificações
 *  publicaria o dobro da verdade no cenário A e o quíntuplo em outro lugar. */
async function probeThroughComposeNetwork(
  scenario: ScenarioSpec,
  style: StyleSpec,
): Promise<{ attempts: number; iterations: number }> {
  const load: Load = { vus: 1, warmupIterations: 1, measuredIterations: 1 }
  let iterations = 0
  const { attempts } = await pollUntilAnswered(
    `k6 reaching ${style.target} on network ${NETWORK}`,
    async () => {
      const { summary, exitCode } = runK6(scenario, style, {}, load)
      const checks = readCheckCounts(summary)
      const expected = (load.warmupIterations + load.measuredIterations) * style.checkNames.length
      const ran = readMetricValue(summary, 'iterations', 'count')
      iterations += ran
      if (exitCode !== 0 || checks.fails !== 0 || checks.passes !== expected) {
        throw new Error(
          `exit=${exitCode} passes=${checks.passes} fails=${checks.fails} expected=${expected}`,
        )
      }
      return ran
    },
  )
  return { attempts, iterations }
}

// ---------------------------------------------------------------------------
// Uma execução medida
// ---------------------------------------------------------------------------

interface Measured {
  readonly p50: number
  readonly p95: number
  readonly iterationP95: number | undefined
  readonly measuredSamples: number
  readonly discardedSamples: number
  readonly discardedIterations: number
  readonly checkPasses: number
  readonly checkFails: number
  readonly checkNames: readonly string[]
  readonly pinned: Readonly<Record<string, number>>
  readonly extras: Readonly<Record<string, number>>
}

interface K6RootGroup {
  readonly root_group?: {
    readonly checks?: ReadonlyArray<{ name?: string; passes?: number; fails?: number }>
  }
}

type K6SummaryWithGroup = K6Summary & K6RootGroup

function measureOnce(
  scenario: ScenarioSpec,
  style: StyleSpec,
  extraEnv: Readonly<Record<string, string>>,
): Measured {
  const { vus, warmupIterations, measuredIterations } = scenario
  const { summary, exitCode } = runK6(scenario, style, extraEnv)
  const where = `k6 (${scenario.key}/${style.key})`

  // O k6 sai com 99 se um threshold falhar, e `checks: ['rate==1.00']` é um
  // threshold de verdade. Publicar depois de um 99 seria publicar um número
  // que o próprio medidor recusou.
  if (exitCode !== 0) {
    throw new Error(`${where} exited ${exitCode} — a threshold failed; refusing to publish`)
  }

  const checks = readCheckCounts(summary)
  const expectedIterations = vus * (warmupIterations + measuredIterations)
  const expectedPasses = expectedIterations * style.checkNames.length
  if (checks.fails !== 0) {
    throw new Error(`${where} had ${checks.fails} failed checks; refusing to publish`)
  }
  if (checks.passes !== expectedPasses) {
    throw new Error(
      `${where} passed ${checks.passes} checks, expected ${expectedPasses}. ` +
        'A scenario that returns early verifies fewer bodies than it measures.',
    )
  }

  const names = ((summary as K6SummaryWithGroup).root_group?.checks ?? [])
    .map((check) => check.name ?? '')
    .sort()
  // Os nomes carregam o dado medido. Sem esta conferência, "as verificações
  // passaram" não diria QUAL exame foi lido, QUAL lista foi pedida ou QUAL
  // transição foi observada — e ler a coisa errada depressa é exatamente o
  // defeito que um benchmark de latência esconde bem.
  const expectedNames = [...style.checkNames].sort()
  if (names.length !== expectedNames.length || names.some((n, i) => n !== expectedNames[i])) {
    throw new Error(
      `${where} ran checks [${names.join(', ')}], expected [${expectedNames.join(', ')}]`,
    )
  }

  const discardedSamples = readMetricValue(summary, `${style.durationMetric}{phase:warmup}`, 'count')
  const discardedIterations = readMetricValue(summary, 'iterations{phase:warmup}', 'count')
  const measuredSamples = readMetricValue(summary, `${style.durationMetric}{phase:measure}`, 'count')

  // A conferência que torna a contagem de descarte uma LEITURA e não um eco
  // da configuração: o k6 contou, e o contado tem de bater com o pedido.
  const expectedDiscarded = vus * warmupIterations
  if (discardedIterations !== expectedDiscarded) {
    throw new Error(
      `${where} discarded ${discardedIterations} iterations in warm-up, ` +
        `expected ${expectedDiscarded}`,
    )
  }
  if (discardedSamples !== expectedDiscarded) {
    throw new Error(
      `${where} discarded ${discardedSamples} samples of ${style.durationMetric} in warm-up, ` +
        `expected ${expectedDiscarded} — one per iteration`,
    )
  }
  if (measuredSamples !== vus * measuredIterations) {
    throw new Error(
      `${where} measured ${measuredSamples} samples of ${style.durationMetric}, ` +
        `expected ${vus * measuredIterations}`,
    )
  }

  // Os contadores fixados do estilo. O lado REST do cenário C faz CINCO
  // requisições por iteração e o lado GraphQL uma; o cenário D faz
  // exatamente um `PATCH` por iteração e um número LIVRE de perguntas.
  const pinned: Record<string, number> = {}
  for (const [template, perIteration] of Object.entries(style.countPins)) {
    for (const [phase, iterations] of [
      ['warmup', warmupIterations],
      ['measure', measuredIterations],
    ] as const) {
      const metric = template.replace('PHASE', phase)
      const counted = readMetricValue(summary, metric, 'count')
      const expected = vus * iterations * perIteration
      if (counted !== expected) {
        throw new Error(`${where} counted ${counted} of \`${metric}\`, expected ${expected}`)
      }
      pinned[metric] = counted
    }
  }

  const extras: Record<string, number> = {}
  for (const [name, reading] of Object.entries(style.extraReadings ?? {})) {
    extras[name] = readMetricValue(summary, reading[0], reading[1])
  }

  return {
    p50: roundMs(readMetricValue(summary, `${style.durationMetric}{phase:measure}`, 'med')),
    p95: roundMs(readMetricValue(summary, `${style.durationMetric}{phase:measure}`, 'p(95)')),
    iterationP95: scenario.publishIterationDuration
      ? roundMs(readMetricValue(summary, 'iteration_duration{phase:measure}', 'p(95)'))
      : undefined,
    measuredSamples,
    discardedSamples,
    discardedIterations,
    checkPasses: checks.passes,
    checkFails: checks.fails,
    checkNames: names,
    pinned,
    extras,
  }
}

// ---------------------------------------------------------------------------
// Ambiente
// ---------------------------------------------------------------------------

function environment(): Record<string, unknown> {
  const k6Version = run('docker', ['run', '--rm', '-e', 'K6_NO_USAGE_REPORT=true', K6_IMAGE, 'version'])
  const dockerServer = run('docker', ['version', '--format', '{{.Server.Version}}'])
  const dockerOs = run('docker', ['version', '--format', '{{.Server.Os}}/{{.Server.Arch}}'])
  // O Node que importa para o NÚMERO não é o deste processo: é o que roda os
  // serviços dentro dos containers. Os dois entram, com os papéis ditos.
  const nodeUnderTest = run('docker', ['run', '--rm', SERVICE_IMAGE, 'node', '-v'])
  const cpusUnderTest = run('docker', [
    'run',
    '--rm',
    SERVICE_IMAGE,
    'node',
    '-e',
    'process.stdout.write(String(require("os").cpus().length))',
  ])

  return {
    note:
      'Dois numeros deste arquivo medidos em maquinas diferentes NAO sao comparaveis. ' +
      'Este bloco existe para que a diferenca seja visivel antes de alguem comparar.',
    k6: k6Version,
    k6Image: K6_IMAGE,
    k6RunsIn: 'docker',
    servicesRunIn: 'docker-compose',
    composeNetwork: NETWORK,
    targetsAre: 'compose service names, resolved by the compose network DNS',
    targetChoiceNote:
      'A alternativa era `yarn start:*` no host com alvo host.docker.internal:PORTA. ' +
      'Nao foi a escolhida: ali cada requisicao atravessaria a fronteira entre a VM do ' +
      'Docker Desktop e o host, e esse custo entraria em todos os numeros. Aqui k6 e ' +
      'servicos estao na MESMA rede de containers. A escolha muda o numero, e por isso ' +
      'esta gravada.',
    websocketServiceNote:
      `O cenario D sobe o servico \`websocket\` com \`docker compose run\` (container ` +
      `${WEBSOCKET_CONTAINER}), sem publicar porta no host, e o reinicia antes de CADA ` +
      'execucao de k6 para zerar o estado em memoria — a tabela de transicoes e ' +
      'unidirecional e um exame nao aceita a mesma transicao duas vezes. O alvo continua ' +
      'sendo um nome resolvido pela rede do compose. A sondagem de prontidao dele roda ' +
      'num container na mesma rede, porque nao ha porta de host para sondar.',
    nodeOrchestratorMajor: `v${process.versions.node.split('.')[0] ?? '?'}`,
    nodeUnderTest,
    os: `${platform()} ${release()}`,
    containerPlatform: dockerOs,
    logicalCpusHost: cpus().length,
    logicalCpusUnderTest: Number(cpusUnderTest),
    dockerServerVersion: dockerServer,
  }
}

// ---------------------------------------------------------------------------
// Artefatos irmãos
// ---------------------------------------------------------------------------

const siblingArtifact = (name: string): unknown =>
  JSON.parse(readFileSync(join(__dirname, '..', name, 'results.json'), 'utf8'))

const PAYLOAD_RESULTS = siblingArtifact('payload')

/** O exame do cenário A e os 50 do cenário B saem do MESMO artefato, e os dois
 *  são LIDOS dele — nenhum dos dois está escrito duas vezes no repositório. */
const PUBLISHED_READ_ONE = readPublishedReadOne(PAYLOAD_RESULTS)
const PUBLISHED_LISTING = readPublishedListing(PAYLOAD_RESULTS)
const PUBLISHED_COMPOSED = readPublishedComposedScenario(siblingArtifact('roundtrips'))
const PUBLISHED_TRANSITION = readPublishedTransition(siblingArtifact('notification'))

// ---------------------------------------------------------------------------
// Cenário A — ler um exame
// ---------------------------------------------------------------------------

/** Não é mais uma constante: é o id que `benchmark/payload/` publicou para o
 *  cenário de recurso único. Até a Task 4 ele era `'EXM-00001'` escrito à mão,
 *  com um comentário prometendo que era o mesmo exame — a única das quatro
 *  ligações entre este benchmark e os irmãos que era prosa em vez de guarda. */
const EXAM_ID = PUBLISHED_READ_ONE

const A_BODY_CHECK = `body is exam ${EXAM_ID}`
const TRANSPORT_CHECK = 'transport ok'

const READ_ONE_QUERY = 'query ReadOne($id: ID!) { exam(id: $id) { id } }'

// As tres sondas de leitura unica devolvem o que o servico RESPONDEU, sem
// conferir contra `EXAM_ID` antes. Elas conferiam, e isso matava a guarda:
// `assertSameReadOne` recebia um valor que a sonda ja havia forcado a ser
// igual a mesma constante, entao comparava a constante com ela mesma e nao
// tinha como disparar. Pior, uma divergencia real saia pela porta errada —
// o throw da sonda e engolido por `pollUntilAnswered` como "ainda nao subiu",
// e so aparecia tres minutos depois como falha de prontidao, apontando o
// mantenedor para o Docker em vez de para o artefato irmao.
//
// `probeListRest` do cenario B sempre fez assim (devolve `idsOf(...)` cru), e
// e por isso que a guarda DELE e alcancavel. Esta agora faz igual.
//
// A ausencia do campo continua sendo erro de prontidao, e deve ser: servico
// que ainda nao responde JSON nao e divergencia de dado.
function readOneId(value: unknown, source: string): string {
  const id = (value as { id?: unknown } | null | undefined)?.id
  if (typeof id !== 'string') throw new Error(`${source} answered no exam id`)
  return id
}

async function probeReadOneRest(port: number): Promise<string> {
  return readOneId(await getJson(`http://localhost:${port}/exams/${EXAM_ID}`), 'REST read-one')
}

async function probeReadOneGraphql(port: number): Promise<string> {
  const data = await postGraphql(`http://localhost:${port}/graphql`, READ_ONE_QUERY, {
    id: EXAM_ID,
  })
  return readOneId(data.exam, 'GraphQL read-one')
}

async function probeReadOneGrpc(port: number): Promise<string> {
  const client = createExamsClient(`localhost:${port}`)
  try {
    return readOneId(await client.getExam({ id: EXAM_ID }), 'gRPC read-one')
  } finally {
    client.close()
  }
}

// ---------------------------------------------------------------------------
// Cenário B — listar 50 exames
// ---------------------------------------------------------------------------

const LIST_LIMIT = PUBLISHED_LISTING.length
const B_BODY_CHECK = `body is ${LIST_LIMIT} exams ${PUBLISHED_LISTING[0]}..${PUBLISHED_LISTING[LIST_LIMIT - 1]}`

const LIST_QUERY = `{ exams(limit: ${LIST_LIMIT}) { id } }`

async function probeListRest(port: number): Promise<readonly string[]> {
  return idsOf(await getJson(`http://localhost:${port}/exams?limit=${LIST_LIMIT}`), 'REST listing')
}

async function probeListGraphql(port: number): Promise<readonly string[]> {
  const data = await postGraphql(`http://localhost:${port}/graphql`, LIST_QUERY)
  return idsOf(data.exams, 'GraphQL listing')
}

async function probeListGrpc(port: number): Promise<readonly string[]> {
  const client = createExamsClient(`localhost:${port}`)
  try {
    const response = await client.listExams({ limit: LIST_LIMIT })
    return idsOf(response.items, 'gRPC listing')
  } finally {
    client.close()
  }
}

// ---------------------------------------------------------------------------
// Cenário C — a visão composta
// ---------------------------------------------------------------------------

const C_VIEW_CHECK = `composed view is ${PUBLISHED_COMPOSED.examId} of ${PUBLISHED_COMPOSED.patientId}`
const PREVIOUS_LIMIT = PUBLISHED_COMPOSED.previousExamIds.length

interface ComposedProbe {
  readonly view: ComposedView
  readonly requests: readonly string[]
}

/** A visão composta montada pelo caminho REST, do host, exatamente como o
 *  cenário k6 a monta de dentro da rede. Devolve também a LISTA de
 *  requisições, que é o que liga este cenário a `benchmark/roundtrips/`. */
async function probeComposedRest(port: number): Promise<ComposedProbe> {
  const base = `http://localhost:${port}`
  const requests: string[] = []

  const examPath = `/exams/${PUBLISHED_COMPOSED.examId}`
  requests.push(`GET ${examPath}`)
  const exam = (await getJson(`${base}${examPath}`)) as {
    id: string
    patientId: string
    requesterCrm: string
    result: { reportedBy: string } | null
  }
  if (exam.result === null) {
    throw new Error(`${exam.id} has no result; the reportedBy traversal does not exist`)
  }

  const patientPath = `/patients/${exam.patientId}`
  requests.push(`GET ${patientPath}`)
  const patient = (await getJson(`${base}${patientPath}`)) as { id: string }

  const requesterPath = `/practitioners/${exam.requesterCrm}`
  requests.push(`GET ${requesterPath}`)
  const requester = (await getJson(`${base}${requesterPath}`)) as { crm: string }

  const reporterPath = `/practitioners/${exam.result.reportedBy}`
  requests.push(`GET ${reporterPath}`)
  const reporter = (await getJson(`${base}${reporterPath}`)) as { crm: string }

  const historyPath = `/exams?patientId=${exam.patientId}`
  requests.push(`GET ${historyPath}`)
  const history = (await getJson(`${base}${historyPath}`)) as Array<{
    id: string
    requestedAt: string
  }>

  // A ordenação que o nível 2 não sabe fazer, duplicada no cliente — o achado
  // de `benchmark/roundtrips/`, e o mesmo critério daquele arquivo.
  const previous = [...history]
    .sort((a, b) => {
      if (a.requestedAt !== b.requestedAt) return a.requestedAt < b.requestedAt ? 1 : -1
      return a.id < b.id ? 1 : -1
    })
    .filter((e) => e.id !== PUBLISHED_COMPOSED.examId)
    .slice(0, PREVIOUS_LIMIT)

  return {
    view: {
      examId: exam.id,
      patientId: patient.id,
      requesterCrm: requester.crm,
      reportedBy: reporter.crm,
      previousExamIds: previous.map((e) => e.id),
    },
    requests,
  }
}

async function probeComposedGraphql(port: number): Promise<ComposedView> {
  const data = await postGraphql(`http://localhost:${port}/graphql`, PUBLISHED_COMPOSED.graphqlQuery)
  const exam = data.exam as {
    id: string
    patient: { id: string }
    requester: { crm: string }
    result: { reportedBy: { crm: string } }
    previousExams: Array<{ id: string }>
  } | null
  if (exam === null) throw new Error('GraphQL answered null for the composed exam')
  return {
    examId: exam.id,
    patientId: exam.patient.id,
    requesterCrm: exam.requester.crm,
    reportedBy: exam.result.reportedBy.crm,
    previousExamIds: exam.previousExams.map((e) => e.id),
  }
}

// ---------------------------------------------------------------------------
// Cenário D — latência de notificação
// ---------------------------------------------------------------------------

const D_WARMUP = 5
/** 50 iterações no total, porque o seed tem exatamente 50 exames em
 *  `requested` e cada iteração consome um. É o teto, não uma escolha de
 *  conforto: a tabela de transições é unidirecional e um exame não aceita a
 *  mesma transição duas vezes. Daí também o reinício do serviço antes de cada
 *  execução. */
const D_MEASURED = 45
const D_POOL_SIZE = D_WARMUP + D_MEASURED

const POLL_INTERVALS_MS = [50, 100, 250, 500] as const

const D_TRANSITION_CHECK = `transition ${PUBLISHED_TRANSITION.from}->${PUBLISHED_TRANSITION.to} accepted`
const D_BASELINE_CHECK = `baseline poll sees ${PUBLISHED_TRANSITION.from}`

const poolScript = (limit: number): string =>
  `fetch('http://${WEBSOCKET_CONTAINER}:${WEBSOCKET_PORT}/exams?status=${PUBLISHED_TRANSITION.from}&limit=${limit}')` +
  `.then(r=>r.json()).then(j=>{if(!Array.isArray(j.items))throw new Error('no items');` +
  `process.stdout.write(j.items.map(e=>e.id).join(','))}).catch(e=>{console.error(e.message);process.exit(1)})`

/** O lote de exames que a próxima execução vai consumir, lido do serviço
 *  recém-reiniciado. É sondagem E guarda de uma vez: se o processo ainda não
 *  subiu, a leitura falha; se subiu com estado da execução anterior, o lote
 *  vem menor e `assertSameTransition` recusa. */
function readTransitionPool(limit: number): readonly string[] {
  const raw = probeInsideNetwork(poolScript(limit))
  if (raw === '') return []
  return raw.split(',')
}

/** Reinicia o serviço, espera o lote ficar de pé e confere que ele é o mesmo
 *  dado que `benchmark/notification/` mediu. Roda antes de CADA execução. */
async function freshTransitionPool(): Promise<{ attempts: number; pool: readonly string[] }> {
  restartWebsocketService()
  const { attempts, value: pool } = await pollUntilAnswered(
    'websocket service transition pool',
    async () => {
      const ids = readTransitionPool(D_POOL_SIZE)
      if (ids.length === 0) throw new Error('the service answered an empty pool')
      return ids
    },
  )
  assertSameTransition(
    PUBLISHED_TRANSITION,
    {
      firstExamId: pool[0] as string,
      from: PUBLISHED_TRANSITION.from,
      to: PUBLISHED_TRANSITION.to,
      poolSize: pool.length,
    },
    D_POOL_SIZE,
  )
  return { attempts, pool }
}

// ---------------------------------------------------------------------------
// Specs dos quatro cenários
// ---------------------------------------------------------------------------

function style(partial: {
  key: string
  scriptStyle?: string
  label: string
  target: string
  operation: string
  durationMetric: string
  env?: Record<string, string>
  checkNames: readonly string[]
  countPins: Record<string, number>
  extraReadings?: Record<string, readonly [string, string]>
}): StyleSpec {
  return { env: {}, ...partial }
}

const SCENARIO_A: ScenarioSpec = {
  key: 'scenarioA',
  networkProbe: true,
  operation: 'ler um exame',
  script: scenarioPath('a-read-one.js'),
  vus: 10,
  warmupIterations: 20,
  measuredIterations: 200,
  publishIterationDuration: true,
  styles: [
    style({
      key: 'rest-level-2',
      label: 'REST nível 2',
      target: 'rest-nivel-2:3002',
      operation: `GET /exams/${EXAM_ID}`,
      durationMetric: 'http_req_duration',
      env: { EXAM_ID, PROTO_IMPORT_PATH: PROTO_IMPORT_PATH_IN_CONTAINER },
      checkNames: [A_BODY_CHECK, TRANSPORT_CHECK],
      countPins: { 'http_req_duration{phase:PHASE}': 1 },
    }),
    style({
      key: 'grpc',
      label: 'gRPC',
      target: 'grpc:3010',
      operation: 'exams.ExamsService/GetExam',
      durationMetric: 'grpc_req_duration',
      env: { EXAM_ID, PROTO_IMPORT_PATH: PROTO_IMPORT_PATH_IN_CONTAINER },
      checkNames: [A_BODY_CHECK, TRANSPORT_CHECK],
      countPins: { 'grpc_req_duration{phase:PHASE}': 1 },
    }),
    style({
      key: 'graphql',
      label: 'GraphQL',
      target: 'graphql:3020',
      operation: 'POST /graphql { exam(id:) }',
      durationMetric: 'http_req_duration',
      env: { EXAM_ID, PROTO_IMPORT_PATH: PROTO_IMPORT_PATH_IN_CONTAINER },
      checkNames: [A_BODY_CHECK, TRANSPORT_CHECK],
      countPins: { 'http_req_duration{phase:PHASE}': 1 },
    }),
  ],
  notes: {
    examId: EXAM_ID,
    note:
      'O mesmo exame do cenario A de benchmark/payload/, para que "ler um exame" ' +
      'signifique a mesma coisa nas duas medicoes — e LIDO daquele artefato, nao ' +
      'reescrito aqui: ver sameDataGuard.',
  },
  notApplicable: {
    websocket:
      'O cenario A NAO SE APLICA ao WebSocket, e inventar um equivalente forcado ' +
      'mediria outra coisa com o nome certo. "Ler um exame" e uma pergunta com ' +
      'resposta; o canal da porta 3030 nao responde perguntas — ele empurra ' +
      'transicoes de estado para quem assinou (ver 04-websocket/protocol.ts: as ' +
      'unicas mensagens de cliente sao `subscribe` e `unsubscribe`). Simular um ' +
      'read-one por cima dele exigiria inventar uma mensagem de requisicao que o ' +
      'protocolo nao tem, e o numero resultante mediria a invencao, nao o estilo. ' +
      'O que o WebSocket tem e o cenario D.',
  },
  prepare: async (): Promise<Record<string, unknown>> => {
    const rest = await pollUntilAnswered('rest-nivel-2 read-one', () => probeReadOneRest(3002))
    const grpc = await pollUntilAnswered('grpc read-one', () => probeReadOneGrpc(3010))
    const graphql = await pollUntilAnswered('graphql read-one', () => probeReadOneGraphql(3020))

    // A guarda que faltava. Os TRÊS estilos precisam devolver o exame que
    // `benchmark/payload/` publicou no cenário de recurso único — senão
    // aquele artefato mede bytes de um exame e este mede tempo de outro, com
    // o mesmo rótulo "cenário A".
    const publishedIn = 'benchmark/payload/results.json'
    assertSameReadOne(PUBLISHED_READ_ONE, rest.value, { publishedIn, observedFrom: 'rest-nivel-2' })
    assertSameReadOne(PUBLISHED_READ_ONE, grpc.value, { publishedIn, observedFrom: 'grpc' })
    assertSameReadOne(PUBLISHED_READ_ONE, graphql.value, { publishedIn, observedFrom: 'graphql' })

    return {
      readiness: {
        note:
          'Sondagem do host pela porta publicada, por tentativa-ate-responder e nunca por ' +
          'espera de tempo fixo. O id conferido e o que o servico DEVOLVEU, nao o que foi ' +
          'pedido. `attempts: 1` significa que ja estava de pe na primeira tentativa.',
        byStyle: {
          'rest-level-2': { attempts: rest.attempts, examIdReturned: rest.value },
          grpc: { attempts: grpc.attempts, examIdReturned: grpc.value },
          graphql: { attempts: graphql.attempts, examIdReturned: graphql.value },
        },
      },
      sameDataGuard: {
        note:
          'O id NAO esta escrito neste repositorio duas vezes: ele e lido de ' +
          'benchmark/payload/results.json (o cenario de restShape "single") e passado ao k6. ' +
          'A guarda assertSameReadOne compara o que cada um dos tres servicos DEVOLVEU com ' +
          'o que aquele artefato publicou, e LANCA em vez de publicar se divergirem. Ate a ' +
          'Task 4 esta era a unica das quatro ligacoes entre este benchmark e os irmaos que ' +
          'era comentario em vez de guarda — um GET apontado para outro exame responde 200, ' +
          'depressa, e publicaria uma mediana plausivel com todas as verificacoes verdes.',
        publishedIn: 'benchmark/payload/results.json',
        examId: PUBLISHED_READ_ONE,
        matchedBy: ['rest-level-2', 'grpc', 'graphql'],
      },
    }
  },
}

const B_ENV = {
  EXPECTED_EXAM_IDS: PUBLISHED_LISTING.join(','),
  PROTO_IMPORT_PATH: PROTO_IMPORT_PATH_IN_CONTAINER,
}
const B_EXTRA_READINGS: Record<string, readonly [string, string]> = {
  dataReceivedBytes: ['data_received{phase:measure}', 'count'],
}

const SCENARIO_B: ScenarioSpec = {
  key: 'scenarioB',
  networkProbe: true,
  operation: 'listar 50 exames',
  script: scenarioPath('b-list-fifty.js'),
  vus: 10,
  warmupIterations: 20,
  measuredIterations: 200,
  publishIterationDuration: true,
  styles: [
    style({
      key: 'rest-level-2',
      label: 'REST nível 2',
      target: 'rest-nivel-2:3002',
      operation: `GET /exams?limit=${LIST_LIMIT}`,
      durationMetric: 'http_req_duration',
      env: B_ENV,
      checkNames: [B_BODY_CHECK, TRANSPORT_CHECK],
      countPins: { 'http_req_duration{phase:PHASE}': 1 },
      extraReadings: B_EXTRA_READINGS,
    }),
    style({
      key: 'grpc',
      label: 'gRPC',
      target: 'grpc:3010',
      operation: `exams.ExamsService/ListExams (limit ${LIST_LIMIT})`,
      durationMetric: 'grpc_req_duration',
      env: B_ENV,
      checkNames: [B_BODY_CHECK, TRANSPORT_CHECK],
      countPins: { 'grpc_req_duration{phase:PHASE}': 1 },
      extraReadings: B_EXTRA_READINGS,
    }),
    style({
      key: 'graphql',
      label: 'GraphQL',
      target: 'graphql:3020',
      operation: `POST /graphql { exams(limit: ${LIST_LIMIT}) }`,
      durationMetric: 'http_req_duration',
      env: B_ENV,
      checkNames: [B_BODY_CHECK, TRANSPORT_CHECK],
      countPins: { 'http_req_duration{phase:PHASE}': 1 },
      extraReadings: B_EXTRA_READINGS,
    }),
  ],
  notes: {
    exams: LIST_LIMIT,
    note:
      'Os MESMOS 50 exames do cenario B de benchmark/payload/, lidos daquele artefato e ' +
      'conferidos um a um contra o que cada servico devolve. Aquela medicao publicou ' +
      '10.236 bytes de JSON contra 3.984 de Protobuf para esta lista; a pergunta deste ' +
      'cenario e se esses bytes aparecem no relogio quando nao ha rede.',
    dataReceivedNote:
      'dataReceivedBytes e o UNICO byte desta bancada, e ele NAO e o byte de ' +
      'benchmark/payload/: e byte de fio, contado pelo cliente k6, com cabecalho HTTP e ' +
      'enquadramento dentro. Esta publicado como leitura secundaria porque a pergunta ' +
      'deste cenario e sobre tempo, e porque as duas contagens nao respondem a mesma ' +
      'pergunta.',
  },
  notApplicable: {
    websocket:
      'Pelo mesmo motivo do cenario A: o canal de eventos nao responde perguntas. Nao ' +
      'existe "listar 50 exames" no protocolo da porta 3030.',
  },
  prepare: async (): Promise<Record<string, unknown>> => {
    const rest = await pollUntilAnswered('rest-nivel-2 listing', () => probeListRest(3002))
    const grpc = await pollUntilAnswered('grpc listing', () => probeListGrpc(3010))
    const graphql = await pollUntilAnswered('graphql listing', () => probeListGraphql(3020))

    // A guarda. Os TRÊS estilos precisam devolver a mesma lista que
    // `benchmark/payload/` publicou — senão aquele artefato mede bytes de um
    // conjunto e este mede tempo de outro, com o mesmo rótulo "cenário B".
    const publishedIn = 'benchmark/payload/results.json'
    assertSameListing(PUBLISHED_LISTING, rest.value, { publishedIn, observedFrom: 'rest-nivel-2' })
    assertSameListing(PUBLISHED_LISTING, grpc.value, { publishedIn, observedFrom: 'grpc' })
    assertSameListing(PUBLISHED_LISTING, graphql.value, { publishedIn, observedFrom: 'graphql' })

    return {
      readiness: {
        note:
          'Cada estilo foi sondado do host, por tentativa-ate-responder, e a lista ' +
          'conferida e a que o servico DEVOLVEU.',
        byStyle: {
          'rest-level-2': { attempts: rest.attempts, examsReturned: rest.value.length },
          grpc: { attempts: grpc.attempts, examsReturned: grpc.value.length },
          graphql: { attempts: graphql.attempts, examsReturned: graphql.value.length },
        },
      },
      sameDataGuard: {
        note:
          'Os 50 ids NAO estao escritos neste repositorio duas vezes: eles sao lidos de ' +
          'benchmark/payload/results.json e passados ao k6. A guarda assertSameListing ' +
          'compara, item a item e na ordem, o que cada um dos tres servicos devolveu com ' +
          'o que aquele artefato publicou, e LANCA em vez de publicar se divergirem. ' +
          'Comparar so o tamanho deixaria passar outros 50 exames.',
        publishedIn,
        examIds: PUBLISHED_LISTING,
        matchedBy: ['rest-level-2', 'grpc', 'graphql'],
      },
    }
  },
}

const C_ENV = {
  EXAM_ID: PUBLISHED_COMPOSED.examId,
  PREVIOUS_LIMIT: String(PREVIOUS_LIMIT),
  EXPECTED_PATIENT_ID: PUBLISHED_COMPOSED.patientId,
  EXPECTED_REQUESTER_CRM: PUBLISHED_COMPOSED.requesterCrm,
  EXPECTED_REPORTED_BY: PUBLISHED_COMPOSED.reportedBy,
  EXPECTED_PREVIOUS_EXAM_IDS: PUBLISHED_COMPOSED.previousExamIds.join(','),
  COMPOSED_QUERY: PUBLISHED_COMPOSED.graphqlQuery,
}

const SCENARIO_C: ScenarioSpec = {
  key: 'scenarioC',
  networkProbe: true,
  operation: 'montar a visao composta',
  script: scenarioPath('c-composed.js'),
  vus: 10,
  warmupIterations: 20,
  measuredIterations: 200,
  publishIterationDuration: true,
  styles: [
    style({
      key: 'rest-level-2',
      label: 'REST nível 2',
      target: 'rest-nivel-2:3002',
      operation: `${PUBLISHED_COMPOSED.restRequests.length} requisições: ${PUBLISHED_COMPOSED.restRequests.join(' + ')}`,
      durationMetric: 'composed_view_duration',
      env: C_ENV,
      checkNames: [C_VIEW_CHECK, TRANSPORT_CHECK],
      countPins: {
        'composed_view_duration{phase:PHASE}': 1,
        'http_reqs{phase:PHASE}': PUBLISHED_COMPOSED.restRequests.length,
      },
    }),
    style({
      key: 'graphql',
      label: 'GraphQL',
      target: 'graphql:3020',
      operation: '1 requisição: POST /graphql com a consulta composta',
      durationMetric: 'composed_view_duration',
      env: C_ENV,
      checkNames: [C_VIEW_CHECK, TRANSPORT_CHECK],
      countPins: {
        'composed_view_duration{phase:PHASE}': 1,
        'http_reqs{phase:PHASE}': 1,
      },
    }),
  ],
  notes: {
    examId: PUBLISHED_COMPOSED.examId,
    patientId: PUBLISHED_COMPOSED.patientId,
    previousExamIds: PUBLISHED_COMPOSED.previousExamIds,
    restRequests: PUBLISHED_COMPOSED.restRequests,
    graphqlQuery: PUBLISHED_COMPOSED.graphqlQuery,
    statisticNote:
      'A metrica publicada e composed_view_duration: a SOMA das duracoes de protocolo das ' +
      'requisicoes de uma iteracao (5 no REST, 1 no GraphQL). Publicar a mediana de ' +
      'http_req_duration do lado REST seria publicar a mediana de cinco requisicoes ' +
      'diferentes, que nao e o custo da visao composta.',
    citesNote:
      'benchmark/roundtrips/ mediu 5 requisicoes contra 1 para montar esta mesma visao. ' +
      'Aquela e uma vantagem de REDE: o numero que se multiplica pelo RTT quando a rede ' +
      'existe. Esta bancada nao tem rede, e e exatamente por isso que o cenario C vale a ' +
      'pena — ele mostra o que sobra da vantagem quando o RTT e zero.',
  },
  notApplicable: {
    grpc:
      'O cenario C NAO SE APLICA ao gRPC. A visao composta precisa de paciente e de ' +
      'medico, e o exams.proto tem ExamsService e mais nada — nao ha PatientsService nem ' +
      'PractitionersService. Monta-la exigiria inventar servicos que o contrato nao tem, ' +
      'e o numero mediria a invencao. Mesma decisao, pelo mesmo motivo, que deixou o ' +
      'WebSocket fora do cenario A.',
    websocket: 'Pelo mesmo motivo do cenario A: o canal de eventos nao responde perguntas.',
  },
  prepare: async (): Promise<Record<string, unknown>> => {
    const rest = await pollUntilAnswered('rest-nivel-2 composed view', () => probeComposedRest(3002))
    const graphql = await pollUntilAnswered('graphql composed view', () =>
      probeComposedGraphql(3020),
    )

    // A guarda central. Os dois lados precisam enxergar a MESMA visão, e ela
    // precisa ser a que `benchmark/roundtrips/` publicou.
    assertSameComposedView(PUBLISHED_COMPOSED, rest.value.view)
    assertSameComposedView(PUBLISHED_COMPOSED, graphql.value)
    assertSameRestRoundtrip(PUBLISHED_COMPOSED.restRequests, rest.value.requests)

    return {
      readiness: {
        note:
          'Cada lado montou a visao composta do host, por tentativa-ate-responder, pelo ' +
          'mesmo caminho que o cenario k6 usa de dentro da rede.',
        byStyle: {
          'rest-level-2': { attempts: rest.attempts, requests: rest.value.requests.length },
          graphql: { attempts: graphql.attempts, requests: 1 },
        },
      },
      sameDataGuard: {
        note:
          'A visao composta e a consulta GraphQL sao LIDAS de ' +
          'benchmark/roundtrips/results.json e passadas ao k6 — a consulta palavra por ' +
          'palavra, nao reescrita aqui. assertSameComposedView compara o que os dois ' +
          'servicos respondem HOJE com o que aquele artefato publicou, campo a campo, e ' +
          'assertSameRestRoundtrip confere que o lado REST ainda precisa das mesmas cinco ' +
          'requisicoes. As duas LANCAM em vez de publicar.',
        publishedIn: 'benchmark/roundtrips/results.json',
        examId: PUBLISHED_COMPOSED.examId,
        patientId: PUBLISHED_COMPOSED.patientId,
        requesterCrm: PUBLISHED_COMPOSED.requesterCrm,
        reportedBy: PUBLISHED_COMPOSED.reportedBy,
        previousExamIds: PUBLISHED_COMPOSED.previousExamIds,
        restRequests: rest.value.requests,
        matchedBy: ['rest-level-2', 'graphql'],
      },
    }
  },
}

const D_ENV = {
  FROM_STATUS: PUBLISHED_TRANSITION.from,
  TO_STATUS: PUBLISHED_TRANSITION.to,
}

function pollingStyle(intervalMs: number, keepAlive: 'on' | 'off'): StyleSpec {
  return style({
    key: `polling-${intervalMs}ms-keepalive-${keepAlive}`,
    scriptStyle: 'polling',
    label: `polling a cada ${intervalMs} ms (keep-alive ${keepAlive === 'on' ? 'ligado' : 'desligado'})`,
    target: `${WEBSOCKET_CONTAINER}:${WEBSOCKET_PORT}`,
    durationMetric: 'discovery_delay',
    operation: `GET /exams/:id a cada ${intervalMs} ms`,
    env: { ...D_ENV, POLL_INTERVAL_MS: String(intervalMs), KEEP_ALIVE: keepAlive },
    checkNames: [
      D_BASELINE_CHECK,
      D_TRANSITION_CHECK,
      `polling discovered ${PUBLISHED_TRANSITION.to}`,
    ],
    countPins: {
      'discovery_delay{phase:PHASE}': 1,
      'http_reqs{phase:PHASE,role:transition}': 1,
      'http_reqs{phase:PHASE,role:baseline}': 1,
    },
    extraReadings: {
      pollPeriodMedian: ['poll_period{phase:measure}', 'med'],
      pollsUntilDiscoveryMedian: ['polls_until_discovery{phase:measure}', 'med'],
      pollsUntilDiscoveryMax: ['polls_until_discovery{phase:measure}', 'max'],
      pollConnectingMedian: ['http_req_connecting{phase:measure,role:poll}', 'med'],
      pollRequests: ['http_reqs{phase:measure,role:poll}', 'count'],
      transitionRequestMedian: ['transition_request_duration{phase:measure}', 'med'],
    },
  })
}

const PUSH_STYLE: StyleSpec = style({
  key: 'push',
  label: 'push por WebSocket',
  target: `${WEBSOCKET_CONTAINER}:${WEBSOCKET_PORT}`,
  durationMetric: 'discovery_delay',
  operation: 'ws://…/events, subscribe sem filtro',
  env: D_ENV,
  checkNames: [
    'subscribed before the transition',
    D_TRANSITION_CHECK,
    `push discovered ${PUBLISHED_TRANSITION.to}`,
  ],
  countPins: {
    'discovery_delay{phase:PHASE}': 1,
    'http_reqs{phase:PHASE,role:transition}': 1,
    // UMA sessao WebSocket por iteracao, LIDA do contador do k6. E a
    // verificacao da premissa do aquecimento do push: a conexao e por
    // iteracao, entao "as primeiras N iteracoes" significa aqui o mesmo que
    // significa nos estilos HTTP.
    'ws_sessions{phase:PHASE}': 1,
  },
  extraReadings: {
    setupMedian: ['push_setup_duration{phase:measure}', 'med'],
    wsHandshakeMedian: ['ws_connecting{phase:measure}', 'med'],
    eventsBeforePatchResponse: ['push_event_before_patch_response{phase:measure}', 'count'],
    transitionRequestMedian: ['transition_request_duration{phase:measure}', 'med'],
  },
})

const D_STYLES: readonly StyleSpec[] = [
  PUSH_STYLE,
  ...POLL_INTERVALS_MS.flatMap((interval) => [
    pollingStyle(interval, 'on'),
    pollingStyle(interval, 'off'),
  ]),
]

/** Os pares publicados do cenário D. Nove estilos dariam 36 pares; a maioria
 *  compara dois intervalos de polling entre si, e a resposta ali é trivial (o
 *  intervalo maior demora mais) e já está nas tabelas de dispersão. Os pares
 *  abaixo são os que respondem alguma pergunta:
 *
 *   - push contra o polling de CADA intervalo, com keep-alive ligado, que é
 *     o polling mais favorável;
 *   - keep-alive ligado contra desligado no MESMO intervalo, que é a única
 *     forma de isolar quanto do atraso do polling é estabelecer conexão — a
 *     parte do custo que o push não paga porque sua conexão já está aberta. */
const D_COMPARISON_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ...POLL_INTERVALS_MS.map((interval) => ['push', `polling-${interval}ms-keepalive-on`] as const),
  ...POLL_INTERVALS_MS.map(
    (interval) =>
      [`polling-${interval}ms-keepalive-on`, `polling-${interval}ms-keepalive-off`] as const,
  ),
]

const SCENARIO_D: ScenarioSpec = {
  key: 'scenarioD',
  networkProbe: false,
  operation: 'descobrir que um exame mudou de estado',
  script: scenarioPath('d-notification.js'),
  // UM VU, e nao 10: o que se mede aqui e um atraso entre dois eventos de uma
  // mesma linha do tempo, nao vazao sob concorrencia. Ver o cabecalho do
  // cenario.
  vus: 1,
  warmupIterations: D_WARMUP,
  measuredIterations: D_MEASURED,
  publishIterationDuration: false,
  styles: D_STYLES,
  comparisonPairs: D_COMPARISON_PAIRS,
  notes: {
    transition: `${PUBLISHED_TRANSITION.from} -> ${PUBLISHED_TRANSITION.to}`,
    citesNote:
      'benchmark/notification/ ja mediu isto EM CICLOS. O achado mais forte de la e ' +
      'independente de tempo e continua valendo: passado o vao entre transicoes, o ' +
      'cliente de polling nao chega atrasado — ele NUNCA VE o estado intermediario. ' +
      'Polling entrega estado; push entrega transicoes. Este cenario acrescenta a ' +
      'dimensao que faltava la (quanto tempo) e nao repete nenhuma daquelas contagens.',
    phaseNote:
      'A transicao acontece logo DEPOIS de uma pergunta de polling, que e o alinhamento ' +
      'de fase mais caro para o polling: ele espera um intervalo inteiro ate a proxima ' +
      'pergunta. benchmark/notification/ varreu os quatro alinhamentos possiveis e mediu ' +
      'o atraso indo de 1 a `intervalo` ciclos, com media (intervalo + 1) / 2 — esse ' +
      'achado e citado, nao remedido aqui.',
    referenceInstantNote:
      'discovery_delay e `descoberta - envio do PATCH`, dos dois lados. A transicao ' +
      'acontece DENTRO do PATCH, no servidor, e nenhum cliente observa esse instante; o ' +
      'envio do PATCH e o que os dois lados tem em comum. A parcela de ida do PATCH entra ' +
      'nos dois numeros e esta publicada a parte (transitionRequestMedian).',
    clockNote:
      'O relogio do cliente k6 e Date.now(), de resolucao de 1 ms — nao existe ' +
      'performance.now() neste runtime. Por isso o quanto o evento do push chega ANTES da ' +
      'resposta do proprio PATCH nao e publicado em tempo: vai como contagem ordinal ' +
      '(eventsBeforePatchResponse), que nao depende de resolucao e e um PISO, porque ' +
      'conta so as iteracoes em que a diferenca passou de um milissegundo inteiro.',
    pushAdvantageNote:
      'Quando o evento acontece, a conexao do push JA ESTA ABERTA e a inscricao JA ESTA ' +
      'FEITA. O que isso custa esta medido a parte em setupMedian (abrir a conexao e ' +
      'receber `subscribed`) em vez de somado ao atraso — e numericamente e o que uma ' +
      'conexao longeva amortizaria. Do outro lado, o polling foi medido COM e SEM ' +
      'keep-alive: sem ele cada pergunta paga connect, e esse custo cai DENTRO do atraso ' +
      '(pollConnectingMedian).',
    warmupNote:
      'A conexao do push e POR ITERACAO. E a resposta a pergunta que a Task 1 deixou em ' +
      'aberto: com a conexao por iteracao, "as primeiras N iteracoes" significa para o ' +
      'push exatamente o que significa para os estilos HTTP, e o aquecimento e o mesmo ' +
      'dispositivo sem excecao escrita para um caso. O preco esta dito e medido em ' +
      'setupMedian.',
    poolNote:
      'Cada iteracao consome UM exame: a tabela TRANSITIONS e unidirecional e um exame ' +
      'aceita requested -> collected uma vez so. O servico e reiniciado antes de cada ' +
      'execucao de k6, o que devolve os 50 exames do seed a requested, e a pos-condicao ' +
      'assertPoolDrained confere NO SERVICO que os 50 foram consumidos.',
  },
  notApplicable: {
    grpc:
      'O cenario D NAO SE APLICA ao gRPC como este repositorio o implementa. O ' +
      'exams.proto declara tres RPCs unarias e nenhum `stream`; nao ha como um cliente ' +
      'gRPC ser notificado aqui sem que o contrato ganhe um server-streaming que ele nao ' +
      'tem. Medir polling sobre GetExam mediria polling, que ja esta medido do lado REST.',
  },
  prepare: async (): Promise<Record<string, unknown>> => {
    const { attempts, pool } = await freshTransitionPool()
    return {
      readiness: {
        note:
          'O servico do cenario D nao publica porta no host (ver ' +
          'environment.websocketServiceNote), entao a sondagem roda num container na MESMA ' +
          'rede, com a mesma imagem dos servicos. A semantica e a das outras: ' +
          'tentativa-ate-responder, e o que se confere e o corpo que o servico DEVOLVEU. ' +
          'Ela roda de novo antes de CADA execucao, depois de cada reinicio.',
        attemptsOnFirstStart: attempts,
        poolSize: pool.length,
        firstExamId: pool[0],
      },
      sameDataGuard: {
        note:
          'A transicao medida e LIDA de benchmark/notification/results.json — a primeira ' +
          'da linha do tempo daquela medicao — e assertSameTransition recusa a medicao se ' +
          'o lote do servico nao comecar no mesmo exame, nao estiver no mesmo status de ' +
          'origem, ou nao tiver exatamente um exame por iteracao. A guarda roda antes de ' +
          'CADA uma das 45 execucoes, nao so uma vez.',
        publishedIn: 'benchmark/notification/results.json',
        examId: PUBLISHED_TRANSITION.examId,
        from: PUBLISHED_TRANSITION.from,
        to: PUBLISHED_TRANSITION.to,
        poolSizePerRun: D_POOL_SIZE,
      },
    }
  },
  beforeEachRun: async (): Promise<Record<string, string>> => {
    const { pool } = await freshTransitionPool()
    return { EXAM_IDS: pool.join(',') }
  },
  afterEachRun: (): void => {
    // A pos-condicao, lida do SERVICO: o lote tem de estar vazio. Um cenario
    // que retornasse cedo em metade das iteracoes deixaria metade do lote de
    // pe e publicaria uma mediana plausivel sobre metade das medicoes.
    assertPoolDrained(readTransitionPool(D_POOL_SIZE), PUBLISHED_TRANSITION.from)
  },
}

const SCENARIOS: readonly ScenarioSpec[] = [SCENARIO_A, SCENARIO_B, SCENARIO_C, SCENARIO_D]

/** A rede do compose, resolvida uma vez em `main` e lida pelas sondagens e
 *  pelos ganchos do cenário D. Fica em módulo porque esses ganchos rodam
 *  dentro do laço de medição, que não carrega contexto. */
let NETWORK = ''

// ---------------------------------------------------------------------------
// Publicação
// ---------------------------------------------------------------------------

function publishDispersion(dispersion: Dispersion): Record<string, unknown> {
  return {
    repetitions: dispersion.repetitions,
    median: roundMs(dispersion.median),
    min: roundMs(dispersion.min),
    max: roundMs(dispersion.max),
    spread: roundMs(dispersion.spread),
    samples: dispersion.samples.map(roundMs),
  }
}

function publishComparison(comparison: Comparison): Record<string, unknown> {
  return {
    statistic: comparison.statistic,
    a: comparison.a,
    b: comparison.b,
    medianA: roundMs(comparison.medianA),
    medianB: roundMs(comparison.medianB),
    medianDifference: roundMs(comparison.medianDifference),
    spreadA: roundMs(comparison.spreadA),
    spreadB: roundMs(comparison.spreadB),
    largestSpread: roundMs(comparison.largestSpread),
    indistinguishable: comparison.indistinguishable,
    lower: comparison.lower,
    repetitions: comparison.repetitions,
    repetitionsWhereALower: comparison.repetitionsWhereALower,
    repetitionsWhereBLower: comparison.repetitionsWhereBLower,
    claim: comparison.claim,
  }
}

function pairsOf(scenario: ScenarioSpec): ReadonlyArray<readonly [StyleSpec, StyleSpec]> {
  const byKey = new Map(scenario.styles.map((s) => [s.key, s]))
  if (scenario.comparisonPairs !== undefined) {
    return scenario.comparisonPairs.map(([a, b]) => {
      const left = byKey.get(a)
      const right = byKey.get(b)
      if (left === undefined || right === undefined) {
        throw new Error(`${scenario.key}: comparison pair [${a}, ${b}] names an unknown style`)
      }
      return [left, right] as const
    })
  }
  const pairs: Array<readonly [StyleSpec, StyleSpec]> = []
  for (let i = 0; i < scenario.styles.length; i += 1) {
    for (let j = i + 1; j < scenario.styles.length; j += 1) {
      pairs.push([scenario.styles[i] as StyleSpec, scenario.styles[j] as StyleSpec])
    }
  }
  return pairs
}

interface StyleDispersions {
  readonly p50: Dispersion
  readonly p95: Dispersion
  readonly iteration: Dispersion | undefined
  readonly extras: Readonly<Record<string, Dispersion>>
}

async function measureScenario(scenario: ScenarioSpec): Promise<Record<string, unknown>> {
  const prepared = await scenario.prepare()

  // A sondagem pelo caminho medido, quando ela não muda estado. Ver
  // `ScenarioSpec.networkProbe`.
  let networkProbe: Record<string, unknown> | undefined
  if (scenario.networkProbe) {
    const byStyle: Record<string, unknown> = {}
    let totalIterations = 0
    for (const current of scenario.styles) {
      const probed = await probeThroughComposeNetwork(scenario, current)
      byStyle[current.key] = { attempts: probed.attempts, iterations: probed.iterations }
      totalIterations += probed.iterations
    }
    networkProbe = {
      note:
        'Um container k6 de 1 VU, na rede do compose, rodando o MESMO script do cenario ' +
        'contra o nome do servico — exatamente o caminho que vai ser medido. A sondagem do ' +
        'host prova que o processo esta de pe; esta prova que o k6 chega nele e recebe o ' +
        'corpo certo. `attempts: 1` significa que ja estava de pe na primeira tentativa.',
      iterationsSpentProbing: totalIterations,
      iterationsNote:
        'Iteracoes, LIDAS do contador `iterations` do k6, nao verificacoes: uma iteracao ' +
        'faz duas ou tres verificacoes em todos os cenarios daqui, e publicar a contagem ' +
        'de verificacoes sob este nome publicaria o dobro ou o triplo da verdade. Estas ' +
        'iteracoes chegaram ao servidor ANTES da medicao e estao declaradas por isso.',
      byStyle,
    }
  }

  // --- 5 rodadas, todos os estilos em cada uma ---
  //
  // Intercalado, e não cinco seguidas por estilo, por duas razões que se
  // somam: (a) a repetição i de cada estilo acontece sob a mesma carga de
  // máquina, o que é o que torna a contagem ordinal par a par honesta;
  // (b) a ordem dentro da rodada gira, para que nenhum estilo ocupe sempre
  // a mesma posição — a primeira execução depois de uma pausa e a última
  // antes dela não custam a mesma coisa.
  const runs = new Map<string, Measured[]>(scenario.styles.map((s) => [s.key, []]))
  const rounds: Array<Record<string, unknown>> = []
  for (let round = 0; round < REPETITIONS; round += 1) {
    const order = scenario.styles.map(
      (_, i) => scenario.styles[(i + round) % scenario.styles.length] as StyleSpec,
    )
    for (const current of order) {
      const extraEnv = scenario.beforeEachRun === undefined ? {} : await scenario.beforeEachRun()
      const measured = measureOnce(scenario, current, extraEnv)
      if (scenario.afterEachRun !== undefined) scenario.afterEachRun()
      ;(runs.get(current.key) as Measured[]).push(measured)
      process.stdout.write(
        `${scenario.key} ${round + 1}/${REPETITIONS} ${current.key}: ` +
          `p50=${measured.p50} p95=${measured.p95}\n`,
      )
    }
    rounds.push({ round: round + 1, order: order.map((s) => s.key) })
  }

  // --- agregação ---
  const dispersions = new Map<string, StyleDispersions>()
  for (const current of scenario.styles) {
    const measured = runs.get(current.key) as Measured[]
    const extras: Record<string, Dispersion> = {}
    for (const name of Object.keys(current.extraReadings ?? {})) {
      extras[name] = summarise(measured.map((m) => m.extras[name] as number))
    }
    dispersions.set(current.key, {
      p50: summarise(measured.map((m) => m.p50)),
      p95: summarise(measured.map((m) => m.p95)),
      iteration: scenario.publishIterationDuration
        ? summarise(measured.map((m) => m.iterationP95 as number))
        : undefined,
      extras,
    })
  }

  const comparisons: Comparison[] = []
  for (const statistic of ['p50', 'p95'] as const) {
    for (const [a, b] of pairsOf(scenario)) {
      comparisons.push(
        compare(
          statistic,
          { label: a.label, dispersion: (dispersions.get(a.key) as StyleDispersions)[statistic] },
          { label: b.label, dispersion: (dispersions.get(b.key) as StyleDispersions)[statistic] },
        ),
      )
    }
  }

  const totalDiscarded = scenario.styles.reduce(
    (sum, current) =>
      sum +
      (runs.get(current.key) as Measured[]).reduce((inner, m) => inner + m.discardedIterations, 0),
    0,
  )

  return {
    operation: scenario.operation,
    ...scenario.notes,
    load: {
      vus: scenario.vus,
      warmupIterationsPerVu: scenario.warmupIterations,
      measuredIterationsPerVu: scenario.measuredIterations,
      repetitions: REPETITIONS,
      executor: 'per-vu-iterations',
      rounds,
      roundsNote:
        'Os estilos sao intercalados em rodadas, e a ordem gira a cada rodada. A ' +
        'repeticao i de cada estilo foi medida na mesma rodada que a repeticao i dos ' +
        'outros — e por isso a contagem ordinal par a par compara execucoes vizinhas ' +
        'no tempo, nao a primeira de um com a quinta do outro.',
    },
    warmup: {
      note:
        'O aquecimento roda DENTRO do mesmo processo k6 da medicao, nas primeiras ' +
        'iteracoes de cada VU, e e descartado por tag (`phase=warmup`). As contagens ' +
        'abaixo sao LIDAS dos contadores do k6, nao ecoadas da configuracao, e run.ts ' +
        'se recusa a publicar se elas divergirem do esperado. Um aquecimento nao ' +
        'declarado e uma mao no resultado.',
      discardedIterationsPerRepetition: scenario.vus * scenario.warmupIterations,
      discardedIterationsTotal: totalDiscarded,
      measuredIterationsPerRepetition: scenario.vus * scenario.measuredIterations,
      pinnedCountersNote:
        'Alem das iteracoes, cada estilo fixa contadores proprios por fase (campo ' +
        '`pinnedCounters` em cada estilo): quantas emissoes cada iteracao produz. E a ' +
        'conferencia que pega um redirecionamento, uma retentativa ou um `return` cedo.',
    },
    ...prepared,
    ...(networkProbe === undefined ? {} : { networkProbe }),
    styles: Object.fromEntries(
      scenario.styles.map((current) => {
        const measured = runs.get(current.key) as Measured[]
        const d = dispersions.get(current.key) as StyleDispersions
        const published: Record<string, unknown> = {
          label: current.label,
          operation: current.operation,
          target: current.target,
          durationMetric: current.durationMetric,
          p50: publishDispersion(d.p50),
          p95: publishDispersion(d.p95),
          checks: {
            names: measured[0]?.checkNames ?? [],
            passesPerRepetition: measured.map((m) => m.checkPasses),
            failsPerRepetition: measured.map((m) => m.checkFails),
          },
          pinnedCounters: measured[0]?.pinned ?? {},
        }
        if (d.iteration !== undefined) {
          published.iterationDurationP95 = publishDispersion(d.iteration)
        }
        if (Object.keys(d.extras).length > 0) {
          published.extraReadings = Object.fromEntries(
            Object.entries(d.extras).map(([name, dispersion]) => [
              name,
              publishDispersion(dispersion),
            ]),
          )
        }
        return [current.key, published]
      }),
    ),
    comparisons: comparisons.map(publishComparison),
    comparisonsNote:
      'Pares, e nao um ranking. A relacao "indistinguivel" NAO e transitiva: A ~ B e ' +
      'B ~ C nao implicam A ~ C, e uma ordenacao total dos estilos esconderia ' +
      'exatamente isso. Cada frase em `claim` sai de aggregate.ts e e a mesma que o ' +
      'README cita palavra por palavra — aggregate.spec.ts falha se divergirem.',
    notApplicable: scenario.notApplicable,
  }
}

async function main(): Promise<void> {
  composeUp()
  try {
    NETWORK = composeNetwork()

    const report: Record<string, unknown> = {
      warning:
        'ESTE ARTEFATO NAO REPRODUZ, DE PROPOSITO. E tempo de parede numa maquina com ' +
        'carga variavel: rodar duas vezes produz dois arquivos diferentes, sempre. E o ' +
        'unico results.json deste repositorio FORA do `git diff --exit-code` do CI. O que ' +
        'substitui o guarda: 5 repeticoes em processos separados, mediana com intervalo ' +
        'min-max publicados ao lado, regra de indistinguibilidade aplicada em codigo ' +
        '(benchmark/latency/aggregate.ts, testada sobre dados fixos), afirmacao ordinal e ' +
        'nunca cardinal, e o bloco `environment` abaixo. LEIA benchmark/latency/README.md ' +
        'ANTES de usar qualquer numero daqui.',
      environment: environment(),
      sameDataNote:
        'Os QUATRO cenarios medem, em tempo, EXATAMENTE os dados que benchmark/payload/, ' +
        'benchmark/roundtrips/ e benchmark/notification/ mediram em bytes, em requisicoes ' +
        'e em ciclos. Os parametros sao LIDOS daqueles artefatos, nao reescritos aqui, e ' +
        'benchmark/latency/same-data.ts recusa a medicao se o que os servicos respondem ' +
        'divergir do que aqueles artefatos publicaram. Campo `sameDataGuard` em cada ' +
        'cenario — inclusive no A, que ate a Task 4 carregava o id do exame como ' +
        'constante escrita a mao e era a unica ligacao de prosa entre os artefatos.',
    }

    for (const scenario of SCENARIOS) {
      report[scenario.key] = await measureScenario(scenario)
    }

    writeFileSync(join(__dirname, 'results.json'), `${JSON.stringify(report, null, 2)}\n`)
    for (const scenario of SCENARIOS) {
      const published = report[scenario.key] as { comparisons: unknown[] }
      console.log(`\n=== ${scenario.key} ===`)
      console.log(JSON.stringify(published.comparisons, null, 2))
    }
  } finally {
    composeDown()
  }
}

void main()
