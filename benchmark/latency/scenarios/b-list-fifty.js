// CENÁRIO B — listar 50 exames, nos três estilos que têm essa operação.
//
// ATENÇÃO: este arquivo NÃO é TypeScript e não roda em Node. É um script k6,
// executado pelo runtime do k6 (`grafana/k6:1.3.0`, em container). Quem
// orquestra é `benchmark/latency/run.ts`.
//
// -----------------------------------------------------------------------
// A PERGUNTA DESTE CENÁRIO
//
// `benchmark/payload/` mediu, no cenário B, 10.236 bytes de JSON contra 3.984
// de Protobuf para OS MESMOS 50 exames — 2,57× de vantagem bruta. A pergunta
// aqui é se esses bytes viram alguma coisa no relógio quando não há rede.
//
// A hipótese honesta é que quase não viram, e publicar isso vale mais que o
// contrário: seria a evidência de que `benchmark/payload/` mede uma dimensão
// que esta bancada não enxerga. Esta bancada não vê bytes — ela vê tempo de
// serializar, transmitir por loopback e desserializar, e por loopback o custo
// de transmitir 6 KB a mais é quase nada.
//
// Os 50 exames são OS MESMOS do cenário B de `benchmark/payload/`
// (EXM-00001 a EXM-00050), e `run.ts` recusa a medição se divergirem — ver
// `benchmark/latency/same-data.ts`.
// -----------------------------------------------------------------------
//
// O aquecimento é idêntico ao do cenário A: mesmas primeiras iterações de
// cada VU, mesma tag `phase`, mesma contagem lida dos contadores do k6 em vez
// de ecoada da configuração. Ver o cabeçalho de `a-read-one.js`.

import { check } from 'k6'
import exec from 'k6/execution'
import grpc from 'k6/net/grpc'
import http from 'k6/http'

// --- entrada, toda obrigatória ---------------------------------------------
function required(name) {
  const value = __ENV[name]
  if (value === undefined || value === '') {
    throw new Error(`scenario b-list-fifty: missing required env var ${name}`)
  }
  return value
}

function requiredInt(name) {
  const raw = required(name)
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`scenario b-list-fifty: ${name} must be a non-negative integer, got ${raw}`)
  }
  return value
}

export const STYLE = required('STYLE')
const TARGET = required('TARGET')
const VUS = requiredInt('VUS')
const WARMUP_ITERATIONS = requiredInt('WARMUP_ITERATIONS')
const MEASURED_ITERATIONS = requiredInt('MEASURED_ITERATIONS')
const PROTO_IMPORT_PATH = required('PROTO_IMPORT_PATH')

/** A lista inteira, na ordem em que `benchmark/payload/results.json` a
 *  publicou. Ela chega por ambiente e não escrita aqui de propósito: quem a
 *  lê do artefato irmão é `run.ts`, e é lá que a guarda de mesmos dados
 *  compara o que o serviço devolveu com o que o outro benchmark publicou. */
const EXPECTED_IDS = required('EXPECTED_EXAM_IDS').split(',')
const LIMIT = EXPECTED_IDS.length

const STYLES = ['rest-level-2', 'grpc', 'graphql']
if (!STYLES.includes(STYLE)) {
  throw new Error(`scenario b-list-fifty: unknown STYLE ${STYLE}; expected one of ${STYLES}`)
}

const DURATION_METRIC = STYLE === 'grpc' ? 'grpc_req_duration' : 'http_req_duration'

const FIRST_ID = EXPECTED_IDS[0]
const LAST_ID = EXPECTED_IDS[EXPECTED_IDS.length - 1]

/** O nome carrega o recorte inteiro — quantidade e extremos. `run.ts` o
 *  confere contra o que pediu, do mesmo jeito que o cenário A confere o id
 *  do exame. "As verificações passaram" precisa dizer QUAL lista foi lida. */
const BODY_CHECK = `body is ${LIMIT} exams ${FIRST_ID}..${LAST_ID}`
const TRANSPORT_CHECK = 'transport ok'

/** Os mesmos campos do cenário A, sobre 50 exames em vez de 1. Pedir menos
 *  campos aqui faria o GraphQL carregar menos coisa que os outros dois e a
 *  diferença seria creditada ao protocolo. */
const GRAPHQL_QUERY =
  `query ListFifty($limit: Int!) { exams(limit: $limit) { id type status requestedAt ` +
  `completedAt result { values { key value } notes } } }`

const grpcClient = new grpc.Client()
if (STYLE === 'grpc') {
  // `load` só existe no contexto de init.
  grpcClient.load([PROTO_IMPORT_PATH], 'exams.proto')
}

/** Uma conexão por VU, aberta na primeira iteração — que é de aquecimento.
 *  É a simetria com o keep-alive que o cliente HTTP do k6 usa por padrão. */
let connected = false

export const options = {
  scenarios: {
    list_fifty: {
      executor: 'per-vu-iterations',
      vus: VUS,
      iterations: WARMUP_ITERATIONS + MEASURED_ITERATIONS,
      maxDuration: '10m',
      gracefulStop: '30s',
    },
  },
  thresholds: {
    // Threshold de verdade: uma verificação de corpo falha e o k6 sai 99.
    checks: ['rate==1.00'],
    // Os demais existem só para materializar as submétricas por tag.
    [`${DURATION_METRIC}{phase:measure}`]: ['max>=0'],
    [`${DURATION_METRIC}{phase:warmup}`]: ['max>=0'],
    'iterations{phase:measure}': ['count>=0'],
    'iterations{phase:warmup}': ['count>=0'],
    'iteration_duration{phase:measure}': ['max>=0'],
    // O único lugar desta bancada onde um byte aparece. Está aqui como
    // leitura SECUNDÁRIA e com ressalva: é byte de fio, com cabeçalho e
    // enquadramento, contado pelo cliente k6 — não é o byte de payload que
    // `benchmark/payload/` mede. As duas leituras não são a mesma pergunta.
    'data_received{phase:measure}': ['count>=0'],
  },
  summaryTrendStats: ['min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max', 'avg', 'count'],
  discardResponseBodies: false,
}

/** A verificação de conteúdo. 50 ids conferidos um a um em JavaScript, por
 *  iteração, custariam tempo de CLIENTE dentro de `iteration_duration` e
 *  enviesariam a leitura secundária contra os estilos HTTP. Então aqui se
 *  confere o recorte — tamanho e extremos —, e a conferência EXAUSTIVA da
 *  lista inteira contra `benchmark/payload/results.json` acontece uma vez,
 *  fora da medição, em `run.ts` (`assertSameListing`).
 *
 *  Tamanho e extremos não é "só o status": um `limit` ignorado devolveria
 *  200 exames, um filtro errado devolveria outra faixa, e as duas coisas
 *  reprovam aqui. */
function isExpectedListing(items, idOf) {
  if (!Array.isArray(items) || items.length !== LIMIT) return false
  return idOf(items[0]) === FIRST_ID && idOf(items[LIMIT - 1]) === LAST_ID
}

const identityId = (item) => (item === null || item === undefined ? undefined : item.id)

export default function () {
  const phase = exec.vu.iterationInInstance < WARMUP_ITERATIONS ? 'warmup' : 'measure'
  exec.vu.tags.phase = phase

  if (STYLE === 'grpc') {
    if (!connected) {
      grpcClient.connect(TARGET, { plaintext: true })
      connected = true
    }
    const res = grpcClient.invoke('exams.ExamsService/ListExams', { limit: LIMIT })
    check(res, {
      [TRANSPORT_CHECK]: (r) => r.status === grpc.StatusOK,
      [BODY_CHECK]: (r) => {
        if (r.status !== grpc.StatusOK) return false
        if (r.message === undefined || r.message === null) return false
        return isExpectedListing(r.message.items, identityId)
      },
    })
    return
  }

  if (STYLE === 'graphql') {
    const res = http.post(
      `http://${TARGET}/graphql`,
      JSON.stringify({ query: GRAPHQL_QUERY, variables: { limit: LIMIT } }),
      { headers: { 'Content-Type': 'application/json' } },
    )
    check(res, {
      [TRANSPORT_CHECK]: (r) => r.status === 200,
      [BODY_CHECK]: (r) => {
        if (r.status !== 200) return false
        let body
        try {
          body = JSON.parse(r.body)
        } catch (_) {
          return false
        }
        // GraphQL devolve 200 com `errors`. Conferir só o status seria medir
        // uma consulta quebrada e publicar o número dela.
        if (body.errors !== undefined) return false
        if (body.data === undefined || body.data === null) return false
        return isExpectedListing(body.data.exams, identityId)
      },
    })
    return
  }

  const res = http.get(`http://${TARGET}/exams?limit=${LIMIT}`)
  check(res, {
    [TRANSPORT_CHECK]: (r) => r.status === 200,
    [BODY_CHECK]: (r) => {
      if (r.status !== 200) return false
      let body
      try {
        body = JSON.parse(r.body)
      } catch (_) {
        return false
      }
      return isExpectedListing(body, identityId)
    },
  })
}

export const SUMMARY_BEGIN = '<<<K6-SUMMARY-BEGIN>>>'
export const SUMMARY_END = '<<<K6-SUMMARY-END>>>'

export function handleSummary(data) {
  return {
    stdout: `${SUMMARY_BEGIN}\n${JSON.stringify(data)}\n${SUMMARY_END}\n`,
  }
}
