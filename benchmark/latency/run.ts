import { execFileSync, spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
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

// ---------------------------------------------------------------------------
// O ORQUESTRADOR DO CENÁRIO A.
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
//      publicado. Medir 404 é rápido e não tem nada a ver com ler um exame.
// ---------------------------------------------------------------------------

const REPO_ROOT = resolve(__dirname, '..', '..')
const SCENARIO_IN_CONTAINER = '/repo/benchmark/latency/scenarios/a-read-one.js'
const PROTO_IMPORT_PATH_IN_CONTAINER = '/repo/02-grpc'

/** A imagem fica PINADA na tag, e esse é o motivo principal de o k6 rodar em
 *  container em vez de instalado no host: a versão da ferramenta entra no
 *  artefato sem depender do que está instalado na máquina de quem rodou. */
const K6_IMAGE = 'grafana/k6:1.3.0'

/** O mesmo exame do `benchmark/payload/` cenário A. Não é coincidência: é
 *  para que "ler um exame" signifique a mesma coisa nas duas medições. */
const EXAM_ID = 'EXM-00001'

const VUS = 10
/** Por VU. Descartadas, e contadas no artefato. */
const WARMUP_ITERATIONS = 20
/** Por VU. São estas que entram no número publicado. */
const MEASURED_ITERATIONS = 200
const REPETITIONS = 5

/** `docker compose up -d` sobe estes; o `depends_on` do compose arrasta
 *  `rest-nivel-0` junto (ver o cabeçalho do `docker-compose.yml`). */
const COMPOSE_SERVICES = ['rest-nivel-2', 'grpc', 'graphql'] as const

interface StyleSpec {
  /** Chave no `results.json`. */
  readonly key: string
  /** Como o estilo aparece na prosa — entra literalmente na frase publicável. */
  readonly label: string
  /** Serviço do compose, e por isso também o nome DNS na rede do compose. */
  readonly service: string
  readonly port: number
  /** O alvo como o k6 o enxerga de DENTRO da rede do compose. Um container
   *  não enxerga o `localhost` do host; aqui nem precisa, porque os dois
   *  lados estão na mesma rede. */
  readonly target: string
  /** A métrica nativa do protocolo. Os dois nomes medem coisas próximas, não
   *  idênticas — ver "O que o relógio conta" no README. */
  readonly durationMetric: string
  readonly operation: string
}

const STYLES: readonly StyleSpec[] = [
  {
    key: 'rest-level-2',
    label: 'REST nível 2',
    service: 'rest-nivel-2',
    port: 3002,
    target: 'rest-nivel-2:3002',
    durationMetric: 'http_req_duration',
    operation: `GET /exams/${EXAM_ID}`,
  },
  {
    key: 'grpc',
    label: 'gRPC',
    service: 'grpc',
    port: 3010,
    target: 'grpc:3010',
    durationMetric: 'grpc_req_duration',
    operation: 'exams.ExamsService/GetExam',
  },
  {
    key: 'graphql',
    label: 'GraphQL',
    service: 'graphql',
    port: 3020,
    target: 'graphql:3020',
    durationMetric: 'http_req_duration',
    operation: 'POST /graphql { exam(id:) }',
  },
]

const BODY_CHECK = `body is exam ${EXAM_ID}`
const TRANSPORT_CHECK = 'transport ok'
const CHECKS_PER_ITERATION = 2

const SUMMARY_BEGIN = '<<<K6-SUMMARY-BEGIN>>>'
const SUMMARY_END = '<<<K6-SUMMARY-END>>>'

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

function composeUp(): void {
  run('docker', ['compose', 'up', '-d', ...COMPOSE_SERVICES])
}

function composeDown(): void {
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

interface K6Run {
  readonly summary: K6Summary
  readonly exitCode: number
}

function runK6(
  style: StyleSpec,
  network: string,
  warmupIterations: number,
  measuredIterations: number,
  vus: number,
): K6Run {
  const result = spawnSync(
    'docker',
    [
      'run',
      '--rm',
      '--network',
      network,
      '-v',
      `${REPO_ROOT}:/repo:ro`,
      '-e',
      `STYLE=${style.key}`,
      '-e',
      `TARGET=${style.target}`,
      '-e',
      `EXAM_ID=${EXAM_ID}`,
      '-e',
      `VUS=${vus}`,
      '-e',
      `WARMUP_ITERATIONS=${warmupIterations}`,
      '-e',
      `MEASURED_ITERATIONS=${measuredIterations}`,
      '-e',
      `PROTO_IMPORT_PATH=${PROTO_IMPORT_PATH_IN_CONTAINER}`,
      K6_IMAGE,
      'run',
      '--quiet',
      SCENARIO_IN_CONTAINER,
    ],
    { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 },
  )
  if (result.error !== undefined) throw result.error

  const stdout = result.stdout ?? ''
  const begin = stdout.indexOf(SUMMARY_BEGIN)
  const end = stdout.indexOf(SUMMARY_END)
  if (begin === -1 || end === -1) {
    throw new Error(
      `k6 (${style.key}) produced no summary between the sentinels.\n` +
        `exit=${String(result.status)}\nstdout:\n${stdout.slice(0, 4000)}\n` +
        `stderr:\n${(result.stderr ?? '').slice(0, 4000)}`,
    )
  }
  const json = stdout.slice(begin + SUMMARY_BEGIN.length, end).trim()
  return { summary: JSON.parse(json) as K6Summary, exitCode: result.status ?? -1 }
}

// ---------------------------------------------------------------------------
// Prontidão: sondar até responder, nunca esperar um tempo fixo
// ---------------------------------------------------------------------------

interface Readiness {
  /** Quantas tentativas até a resposta certa. 1 significa "já estava de pé". */
  readonly attemptsFromHost: number
  /** O id que o serviço devolveu, lido da resposta — não o que foi pedido. */
  readonly examIdReturnedToHost: string
  readonly attemptsThroughComposeNetwork: number
  readonly requestsSpentProbing: number
}

const READINESS_DEADLINE_MS = 120_000
const READINESS_GAP_MS = 150

/** A pausa entre TENTATIVAS, que é outra coisa que esperar um tempo fixo
 *  antes de medir: o laço só sai quando a resposta chega, e o `sleep` existe
 *  para não transformar a sondagem em espera ocupada. */
function pause(ms: number): Promise<void> {
  return new Promise((done) => {
    setTimeout(done, ms)
  })
}

async function pollUntilAnswered(
  what: string,
  probe: () => Promise<string>,
): Promise<{ attempts: number; examId: string }> {
  const deadline = Date.now() + READINESS_DEADLINE_MS
  let attempts = 0
  let lastError = 'never attempted'
  while (Date.now() < deadline) {
    attempts += 1
    try {
      const examId = await probe()
      if (examId === EXAM_ID) return { attempts, examId }
      lastError = `answered with exam id ${examId}, expected ${EXAM_ID}`
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error)
    }
    await pause(READINESS_GAP_MS)
  }
  throw new Error(`${what} never answered correctly after ${attempts} attempts: ${lastError}`)
}

async function probeRestFromHost(port: number): Promise<string> {
  const response = await fetch(`http://localhost:${port}/exams/${EXAM_ID}`)
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const body = (await response.json()) as { id?: string }
  if (typeof body.id !== 'string') throw new Error('response has no string `id`')
  return body.id
}

async function probeGraphqlFromHost(port: number): Promise<string> {
  const response = await fetch(`http://localhost:${port}/graphql`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      query: 'query ReadOne($id: ID!) { exam(id: $id) { id } }',
      variables: { id: EXAM_ID },
    }),
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const body = (await response.json()) as {
    errors?: unknown
    data?: { exam?: { id?: string } | null }
  }
  // GraphQL devolve 200 com `errors`. Aceitar o status seria aceitar a falha.
  if (body.errors !== undefined) throw new Error(`GraphQL errors: ${JSON.stringify(body.errors)}`)
  const id = body.data?.exam?.id
  if (typeof id !== 'string') throw new Error('response has no data.exam.id')
  return id
}

async function probeGrpcFromHost(port: number): Promise<string> {
  const client = createExamsClient(`localhost:${port}`)
  try {
    const exam = await client.getExam({ id: EXAM_ID })
    return exam.id
  } finally {
    client.close()
  }
}

function probeFromHost(style: StyleSpec): Promise<string> {
  if (style.key === 'grpc') return probeGrpcFromHost(style.port)
  if (style.key === 'graphql') return probeGraphqlFromHost(style.port)
  return probeRestFromHost(style.port)
}

/** A segunda sondagem, e a que importa mais: ela usa EXATAMENTE o caminho que
 *  vai ser medido — um container k6 na rede do compose, falando com o nome do
 *  serviço. A primeira prova que o processo está de pé; esta prova que o k6
 *  chega nele e recebe o exame certo. As duas são por sondagem. */
async function pollThroughComposeNetwork(
  style: StyleSpec,
  network: string,
): Promise<{ attempts: number; requests: number }> {
  const deadline = Date.now() + READINESS_DEADLINE_MS
  let attempts = 0
  let requests = 0
  let lastError = 'never attempted'
  while (Date.now() < deadline) {
    attempts += 1
    try {
      const { summary, exitCode } = runK6(style, network, 1, 1, 1)
      const checks = readCheckCounts(summary)
      requests += checks.passes + checks.fails
      if (exitCode === 0 && checks.fails === 0 && checks.passes === 2 * CHECKS_PER_ITERATION) {
        return { attempts, requests }
      }
      lastError = `exit=${exitCode} passes=${checks.passes} fails=${checks.fails}`
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error)
    }
    await pause(READINESS_GAP_MS)
  }
  throw new Error(
    `k6 never reached ${style.target} on network ${network} after ${attempts} attempts: ${lastError}`,
  )
}

// ---------------------------------------------------------------------------
// Uma execução medida
// ---------------------------------------------------------------------------

interface Measured {
  readonly p50: number
  readonly p95: number
  readonly iterationP95: number
  readonly measuredRequests: number
  readonly discardedRequests: number
  readonly discardedIterations: number
  readonly checkPasses: number
  readonly checkFails: number
  readonly checkNames: readonly string[]
}

interface K6RootGroup {
  readonly root_group?: {
    readonly checks?: ReadonlyArray<{ name?: string; passes?: number; fails?: number }>
  }
}

function measureOnce(style: StyleSpec, network: string): Measured {
  const { summary, exitCode } = runK6(style, network, WARMUP_ITERATIONS, MEASURED_ITERATIONS, VUS)

  // O k6 sai com 99 se um threshold falhar, e `checks: ['rate==1.00']` é um
  // threshold de verdade. Publicar depois de um 99 seria publicar um número
  // que o próprio medidor recusou.
  if (exitCode !== 0) {
    throw new Error(`k6 (${style.key}) exited ${exitCode} — a threshold failed; refusing to publish`)
  }

  const checks = readCheckCounts(summary)
  const expectedIterations = VUS * (WARMUP_ITERATIONS + MEASURED_ITERATIONS)
  const expectedPasses = expectedIterations * CHECKS_PER_ITERATION
  if (checks.fails !== 0) {
    throw new Error(`k6 (${style.key}) had ${checks.fails} failed checks; refusing to publish`)
  }
  if (checks.passes !== expectedPasses) {
    throw new Error(
      `k6 (${style.key}) passed ${checks.passes} checks, expected ${expectedPasses}. ` +
        'A scenario that returns early verifies fewer bodies than it measures.',
    )
  }

  const names = ((summary as K6SummaryWithGroup).root_group?.checks ?? [])
    .map((check) => check.name ?? '')
    .sort()
  // O nome carrega o id do exame. Sem esta conferência, "as verificações
  // passaram" não diria QUAL exame foi lido — e ler o exame errado depressa é
  // exatamente o defeito que um benchmark de latência esconde bem.
  const expectedNames = [BODY_CHECK, TRANSPORT_CHECK].sort()
  if (names.length !== expectedNames.length || names.some((n, i) => n !== expectedNames[i])) {
    throw new Error(
      `k6 (${style.key}) ran checks [${names.join(', ')}], expected [${expectedNames.join(', ')}]`,
    )
  }

  const discardedRequests = readMetricValue(
    summary,
    `${style.durationMetric}{phase:warmup}`,
    'count',
  )
  const discardedIterations = readMetricValue(summary, 'iterations{phase:warmup}', 'count')
  const measuredRequests = readMetricValue(
    summary,
    `${style.durationMetric}{phase:measure}`,
    'count',
  )

  // A conferência que torna a contagem de descarte uma LEITURA e não um eco
  // da configuração: o k6 contou, e o contado tem de bater com o pedido. Se
  // um redirecionamento, uma retentativa ou um `return` cedo acrescentasse ou
  // subtraísse requisições, é aqui que aparece.
  const expectedDiscarded = VUS * WARMUP_ITERATIONS
  const expectedMeasured = VUS * MEASURED_ITERATIONS
  if (discardedRequests !== expectedDiscarded || discardedIterations !== expectedDiscarded) {
    throw new Error(
      `k6 (${style.key}) discarded ${discardedRequests} requests / ${discardedIterations} ` +
        `iterations in warm-up, expected ${expectedDiscarded} of each`,
    )
  }
  if (measuredRequests !== expectedMeasured) {
    throw new Error(
      `k6 (${style.key}) measured ${measuredRequests} requests, expected ${expectedMeasured}`,
    )
  }

  return {
    p50: roundMs(readMetricValue(summary, `${style.durationMetric}{phase:measure}`, 'med')),
    p95: roundMs(readMetricValue(summary, `${style.durationMetric}{phase:measure}`, 'p(95)')),
    iterationP95: roundMs(readMetricValue(summary, 'iteration_duration{phase:measure}', 'p(95)')),
    measuredRequests,
    discardedRequests,
    discardedIterations,
    checkPasses: checks.passes,
    checkFails: checks.fails,
    checkNames: names,
  }
}

type K6SummaryWithGroup = K6Summary & K6RootGroup

// ---------------------------------------------------------------------------
// Ambiente
// ---------------------------------------------------------------------------

function environment(network: string): Record<string, unknown> {
  const k6Version = run('docker', ['run', '--rm', K6_IMAGE, 'version'])
  const dockerServer = run('docker', ['version', '--format', '{{.Server.Version}}'])
  const dockerOs = run('docker', [
    'version',
    '--format',
    '{{.Server.Os}}/{{.Server.Arch}}',
  ])
  // O Node que importa para o NÚMERO não é o deste processo: é o que roda os
  // serviços dentro dos containers. Os dois entram, com os papéis ditos.
  const nodeUnderTest = run('docker', ['run', '--rm', 'api-styles-lab:local', 'node', '-v'])
  const cpusUnderTest = run('docker', [
    'run',
    '--rm',
    'api-styles-lab:local',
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
    composeNetwork: network,
    targetsAre: 'compose service names, resolved by the compose network DNS',
    targetChoiceNote:
      'A alternativa era `yarn start:*` no host com alvo host.docker.internal:PORTA. ' +
      'Nao foi a escolhida: ali cada requisicao atravessaria a fronteira entre a VM do ' +
      'Docker Desktop e o host, e esse custo entraria em todos os numeros. Aqui k6 e ' +
      'servicos estao na MESMA rede de containers. A escolha muda o numero, e por isso ' +
      'esta gravada.',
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

async function main(): Promise<void> {
  composeUp()
  try {
    const network = composeNetwork()

    // --- prontidão, por sondagem, antes de qualquer medição ---
    const readiness: Record<string, Readiness> = {}
    for (const style of STYLES) {
      const fromHost = await pollUntilAnswered(`${style.key} on localhost:${style.port}`, () =>
        probeFromHost(style),
      )
      const throughNetwork = await pollThroughComposeNetwork(style, network)
      readiness[style.key] = {
        attemptsFromHost: fromHost.attempts,
        examIdReturnedToHost: fromHost.examId,
        attemptsThroughComposeNetwork: throughNetwork.attempts,
        requestsSpentProbing: throughNetwork.requests,
      }
    }

    // --- 5 rodadas, os três estilos em cada uma ---
    //
    // Intercalado, e não cinco seguidas por estilo, por duas razões que se
    // somam: (a) a repetição i de cada estilo acontece sob a mesma carga de
    // máquina, o que é o que torna a contagem ordinal par a par honesta;
    // (b) a ordem dentro da rodada gira, para que nenhum estilo ocupe sempre
    // a mesma posição — a primeira execução depois de uma pausa e a última
    // antes dela não custam a mesma coisa.
    const runs = new Map<string, Measured[]>(STYLES.map((style) => [style.key, []]))
    const rounds: Array<Record<string, unknown>> = []
    for (let round = 0; round < REPETITIONS; round += 1) {
      const order = STYLES.map((_, i) => STYLES[(i + round) % STYLES.length] as StyleSpec)
      for (const style of order) {
        const measured = measureOnce(style, network)
        ;(runs.get(style.key) as Measured[]).push(measured)
      }
      rounds.push({ round: round + 1, order: order.map((style) => style.key) })
    }

    // --- agregação ---
    const dispersions = new Map<string, { p50: Dispersion; p95: Dispersion; iteration: Dispersion }>()
    for (const style of STYLES) {
      const measured = runs.get(style.key) as Measured[]
      dispersions.set(style.key, {
        p50: summarise(measured.map((m) => m.p50)),
        p95: summarise(measured.map((m) => m.p95)),
        iteration: summarise(measured.map((m) => m.iterationP95)),
      })
    }

    const comparisons: Comparison[] = []
    for (const statistic of ['p50', 'p95'] as const) {
      for (let i = 0; i < STYLES.length; i += 1) {
        for (let j = i + 1; j < STYLES.length; j += 1) {
          const a = STYLES[i] as StyleSpec
          const b = STYLES[j] as StyleSpec
          comparisons.push(
            compare(
              statistic,
              { label: a.label, dispersion: (dispersions.get(a.key) as never)[statistic] },
              { label: b.label, dispersion: (dispersions.get(b.key) as never)[statistic] },
            ),
          )
        }
      }
    }

    const totalDiscarded = STYLES.reduce(
      (sum, style) =>
        sum +
        (runs.get(style.key) as Measured[]).reduce((inner, m) => inner + m.discardedRequests, 0),
      0,
    )
    const totalProbe = STYLES.reduce(
      (sum, style) => sum + (readiness[style.key] as Readiness).requestsSpentProbing,
      0,
    )

    const report = {
      warning:
        'ESTE ARTEFATO NAO REPRODUZ, DE PROPOSITO. E tempo de parede numa maquina com ' +
        'carga variavel: rodar duas vezes produz dois arquivos diferentes, sempre. E o ' +
        'unico results.json deste repositorio FORA do `git diff --exit-code` do CI. O que ' +
        'substitui o guarda: 5 repeticoes em processos separados, mediana com intervalo ' +
        'min-max publicados ao lado, regra de indistinguibilidade aplicada em codigo ' +
        '(benchmark/latency/aggregate.ts, testada sobre dados fixos), afirmacao ordinal e ' +
        'nunca cardinal, e o bloco `environment` abaixo. LEIA benchmark/latency/README.md ' +
        'ANTES de usar qualquer numero daqui.',
      environment: environment(network),
      scenarioA: {
        operation: 'ler um exame',
        examId: EXAM_ID,
        note:
          'O mesmo exame do cenario A de benchmark/payload/, para que "ler um exame" ' +
          'signifique a mesma coisa nas duas medicoes.',
        load: {
          vus: VUS,
          warmupIterationsPerVu: WARMUP_ITERATIONS,
          measuredIterationsPerVu: MEASURED_ITERATIONS,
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
          discardedRequestsPerRepetition: VUS * WARMUP_ITERATIONS,
          discardedRequestsTotal: totalDiscarded,
          measuredRequestsPerRepetition: VUS * MEASURED_ITERATIONS,
          requestsSpentProbingReadiness: totalProbe,
          probingNote:
            'As requisicoes de sondagem de prontidao tambem sao descartadas e tambem ' +
            'estao declaradas: elas chegaram ao servidor antes da medicao.',
        },
        readiness: {
          note:
            'Duas sondagens por estilo, as duas por tentativa-ate-responder e nenhuma por ' +
            'espera de tempo fixo. A primeira, do host pela porta publicada, prova que o ' +
            'processo esta de pe e devolve o exame certo. A segunda usa EXATAMENTE o ' +
            'caminho medido — um container k6 na rede do compose falando com o nome do ' +
            'servico. `attempts: 1` significa que ja estava de pe na primeira tentativa.',
          byStyle: readiness,
        },
        styles: Object.fromEntries(
          STYLES.map((style) => {
            const measured = runs.get(style.key) as Measured[]
            const d = dispersions.get(style.key) as {
              p50: Dispersion
              p95: Dispersion
              iteration: Dispersion
            }
            return [
              style.key,
              {
                label: style.label,
                operation: style.operation,
                target: style.target,
                durationMetric: style.durationMetric,
                p50: publishDispersion(d.p50),
                p95: publishDispersion(d.p95),
                iterationDurationP95: publishDispersion(d.iteration),
                checks: {
                  names: measured[0]?.checkNames ?? [],
                  passesPerRepetition: measured.map((m) => m.checkPasses),
                  failsPerRepetition: measured.map((m) => m.checkFails),
                },
              },
            ]
          }),
        ),
        comparisons: comparisons.map(publishComparison),
        comparisonsNote:
          'Pares, e nao um ranking. A relacao "indistinguivel" NAO e transitiva: A ~ B e ' +
          'B ~ C nao implicam A ~ C, e uma ordenacao total dos tres estilos esconderia ' +
          'exatamente isso. Cada frase em `claim` sai de aggregate.ts e e a mesma que o ' +
          'README cita palavra por palavra — aggregate.spec.ts falha se divergirem.',
        notApplicable: {
          websocket:
            'O cenario A NAO SE APLICA ao WebSocket, e inventar um equivalente forcado ' +
            'mediria outra coisa com o nome certo. "Ler um exame" e uma pergunta com ' +
            'resposta; o canal da porta 3030 nao responde perguntas — ele empurra ' +
            'transicoes de estado para quem assinou (ver 04-websocket/protocol.ts: as ' +
            'unicas mensagens de cliente sao `subscribe` e `unsubscribe`). Simular um ' +
            'read-one por cima dele exigiria inventar uma mensagem de requisicao que o ' +
            'protocolo nao tem, e o numero resultante mediria a invencao, nao o estilo. ' +
            'O que o WebSocket tem e o cenario D, ja medido em ciclos em ' +
            'benchmark/notification/ e a ser medido em tempo na Task 3 deste plano.',
        },
      },
    }

    writeFileSync(join(__dirname, 'results.json'), `${JSON.stringify(report, null, 2)}\n`)
    console.log(JSON.stringify(report.scenarioA.comparisons, null, 2))
  } finally {
    composeDown()
  }
}

void main()
