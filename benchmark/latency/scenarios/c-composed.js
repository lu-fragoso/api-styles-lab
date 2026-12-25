// CENÁRIO C — a visão composta, nos dois estilos que conseguem montá-la.
//
// ATENÇÃO: este arquivo NÃO é TypeScript e não roda em Node. É um script k6,
// executado pelo runtime do k6 (`grafana/k6:1.3.0`, em container). Quem
// orquestra é `benchmark/latency/run.ts`.
//
// -----------------------------------------------------------------------
// A PERGUNTA DESTE CENÁRIO
//
// `benchmark/roundtrips/` mediu **5 requisições contra 1** para montar a
// mesma visão composta. A pergunta aqui é quanto isso custa no relógio
// quando não há RTT nenhum entre as duas pontas.
//
// A resposta esperada é "quase o mesmo", e ela é o achado, não a decepção:
// a vantagem de uma ida e volta contra cinco é uma vantagem de REDE, e esta
// bancada não tem rede. Contagem de idas e voltas e latência local respondem
// perguntas diferentes, e extrapolar uma para a outra é exatamente o erro
// corrigido no `hospital-integration` em 24/12.
//
// -----------------------------------------------------------------------
// O QUE É MEDIDO, E POR QUE NÃO É `http_req_duration`
//
// No lado REST uma iteração emite CINCO `http_req_duration` diferentes, de
// cinco requisições diferentes; a mediana delas não é o custo da visão
// composta, é a mediana de cinco coisas distintas. O que esta medição
// publica é a métrica customizada `composed_view_duration`: a SOMA das
// durações de protocolo das requisições de uma iteração — 5 do lado REST, 1
// do lado GraphQL.
//
// Soma de durações de protocolo, e não tempo de parede da iteração, pela
// mesma razão que o README dá para `iterationDurationP95`: o tempo de parede
// inclui o JavaScript do cenário, e o lado REST faz cinco `JSON.parse` onde o
// GraphQL faz um. Esse custo é do cliente de teste, não do servidor. O tempo
// de parede continua publicado como leitura secundária, com a ressalva.
//
// -----------------------------------------------------------------------
// O gRPC NÃO PARTICIPA, e isso é declarado em vez de contornado.
//
// A visão composta precisa de paciente e de médico. O `exams.proto` tem
// `ExamsService` e mais nada: não existe `PatientsService` nem
// `PractitionersService`. Montar a visão em gRPC exigiria inventar serviços
// que o contrato não tem — e o número mediria a invenção. É a mesma decisão,
// pelo mesmo motivo, que deixou o WebSocket fora do cenário A.
// -----------------------------------------------------------------------

import { check } from 'k6'
import exec from 'k6/execution'
import http from 'k6/http'
import { Trend } from 'k6/metrics'

// --- entrada, toda obrigatória ---------------------------------------------
function required(name) {
  const value = __ENV[name]
  if (value === undefined || value === '') {
    throw new Error(`scenario c-composed: missing required env var ${name}`)
  }
  return value
}

function requiredInt(name) {
  const raw = required(name)
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`scenario c-composed: ${name} must be a non-negative integer, got ${raw}`)
  }
  return value
}

export const STYLE = required('STYLE')
const TARGET = required('TARGET')
const VUS = requiredInt('VUS')
const WARMUP_ITERATIONS = requiredInt('WARMUP_ITERATIONS')
const MEASURED_ITERATIONS = requiredInt('MEASURED_ITERATIONS')

/** O alvo e a visão esperada vêm de `benchmark/roundtrips/results.json`,
 *  lidos por `run.ts`. Não estão escritos aqui de propósito: o cenário C
 *  deste repositório tem UMA forma, e tê-la escrita duas vezes com campos
 *  diferentes faria o número publicado medir uma visão que benchmark nenhum
 *  fixa. */
const EXAM_ID = required('EXAM_ID')
const PREVIOUS_LIMIT = requiredInt('PREVIOUS_LIMIT')
const EXPECTED_PATIENT_ID = required('EXPECTED_PATIENT_ID')
const EXPECTED_REQUESTER_CRM = required('EXPECTED_REQUESTER_CRM')
const EXPECTED_REPORTED_BY = required('EXPECTED_REPORTED_BY')
const EXPECTED_PREVIOUS_IDS = required('EXPECTED_PREVIOUS_EXAM_IDS')

/** A consulta GraphQL também vem do artefato irmão, palavra por palavra.
 *  Reescrevê-la aqui seria a forma mais fácil de medir outra visão com o
 *  mesmo nome. */
const COMPOSED_QUERY = required('COMPOSED_QUERY')

const STYLES = ['rest-level-2', 'graphql']
if (!STYLES.includes(STYLE)) {
  throw new Error(`scenario c-composed: unknown STYLE ${STYLE}; expected one of ${STYLES}`)
}

/** O nome carrega o alvo e o paciente. `run.ts` o confere contra o que pediu:
 *  "as verificações passaram" precisa dizer QUAL visão foi montada. */
const VIEW_CHECK = `composed view is ${EXAM_ID} of ${EXPECTED_PATIENT_ID}`
const TRANSPORT_CHECK = 'transport ok'

/** A soma das durações de protocolo de uma iteração. `true` liga a unidade de
 *  tempo, para que o resumo traga as mesmas estatísticas das métricas
 *  nativas. */
const composedViewDuration = new Trend('composed_view_duration', true)

export const options = {
  scenarios: {
    composed: {
      executor: 'per-vu-iterations',
      vus: VUS,
      iterations: WARMUP_ITERATIONS + MEASURED_ITERATIONS,
      maxDuration: '10m',
      gracefulStop: '30s',
    },
  },
  thresholds: {
    checks: ['rate==1.00'],
    'composed_view_duration{phase:measure}': ['max>=0'],
    'composed_view_duration{phase:warmup}': ['max>=0'],
    'http_req_duration{phase:measure}': ['max>=0'],
    // A contagem bruta de requisições por fase. É ela que `run.ts` confere
    // contra 5 (REST) ou 1 (GraphQL) por iteração — a conferência que pegaria
    // um redirecionamento, uma retentativa ou um `return` cedo.
    'http_reqs{phase:measure}': ['count>=0'],
    'http_reqs{phase:warmup}': ['count>=0'],
    'iterations{phase:measure}': ['count>=0'],
    'iterations{phase:warmup}': ['count>=0'],
    'iteration_duration{phase:measure}': ['max>=0'],
  },
  summaryTrendStats: ['min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max', 'avg', 'count'],
  discardResponseBodies: false,
}

function parse(res) {
  if (res.status !== 200) return undefined
  try {
    return JSON.parse(res.body)
  } catch (_) {
    return undefined
  }
}

/** A ordenação que o cliente REST faz SOZINHO, porque o nível 2 não tem
 *  parâmetro de ordenação. É a mesma de `sortMostRecentFirst` em
 *  `benchmark/roundtrips/measure.ts` — `requestedAt` decrescente, desempate
 *  por id decrescente —, e precisa ser: é o que torna os dois lados
 *  comparáveis. Que o cliente tenha de duplicar a regra do servidor é o
 *  achado daquele benchmark, e aqui ele vira custo de CPU do cliente dentro
 *  de `iteration_duration` (fora de `composed_view_duration`). */
function mostRecentFirst(exams) {
  return exams.slice().sort((a, b) => {
    if (a.requestedAt !== b.requestedAt) return a.requestedAt < b.requestedAt ? 1 : -1
    return a.id < b.id ? 1 : -1
  })
}

/** A visão montada, comparada contra o que `benchmark/roundtrips/` publicou.
 *  Conferir só o status deixaria passar um 404 em qualquer uma das cinco
 *  requisições — rápido, consistente e sem relação nenhuma com montar a
 *  visão composta. */
function viewMatches(view) {
  return (
    view !== undefined &&
    view.patientId === EXPECTED_PATIENT_ID &&
    view.requesterCrm === EXPECTED_REQUESTER_CRM &&
    view.reportedBy === EXPECTED_REPORTED_BY &&
    view.previousExamIds === EXPECTED_PREVIOUS_IDS
  )
}

function composeByRest(base) {
  // (1) o exame alvo. Os ids das requisições seguintes saem DAQUI, do corpo
  // da resposta — não de constantes. Uma visão composta cujos ids já fossem
  // conhecidos não seria composta: seriam cinco requisições independentes.
  const examRes = http.get(`${base}/exams/${EXAM_ID}`)
  const exam = parse(examRes)
  if (exam === undefined || typeof exam.patientId !== 'string') {
    return { ok: false, duration: examRes.timings.duration, view: undefined }
  }

  const requesterCrm = exam.requesterCrm
  const reportedBy = exam.result === null || exam.result === undefined ? '' : exam.result.reportedBy

  // (2) o paciente, (3) o solicitante, (4) quem laudou.
  const patientRes = http.get(`${base}/patients/${exam.patientId}`)
  const requesterRes = http.get(`${base}/practitioners/${requesterCrm}`)
  const reporterRes = http.get(`${base}/practitioners/${reportedBy}`)

  // (5) o histórico. O nível 2 não sabe dizer "os 3 mais recentes", então o
  // cliente carrega os 10 exames do paciente e corta aqui — ver o README de
  // benchmark/roundtrips/.
  const historyRes = http.get(`${base}/exams?patientId=${exam.patientId}`)
  const history = parse(historyRes)

  const duration =
    examRes.timings.duration +
    patientRes.timings.duration +
    requesterRes.timings.duration +
    reporterRes.timings.duration +
    historyRes.timings.duration

  const allOk =
    examRes.status === 200 &&
    patientRes.status === 200 &&
    requesterRes.status === 200 &&
    reporterRes.status === 200 &&
    historyRes.status === 200

  if (!allOk || !Array.isArray(history)) {
    return { ok: false, duration, view: undefined }
  }

  const previous = mostRecentFirst(history)
    .filter((e) => e.id !== EXAM_ID)
    .slice(0, PREVIOUS_LIMIT)

  // Cada corpo é desserializado UMA vez. Chamar `parse` duas vezes sobre a
  // mesma resposta cobraria um `JSON.parse` a mais por iteração ao lado REST
  // dentro de `iteration_duration` — custo do cliente de teste entrando numa
  // leitura que já é enviesada contra os estilos HTTP.
  const patient = parse(patientRes)
  const requester = parse(requesterRes)
  const reporter = parse(reporterRes)
  const crmOf = (person) => (person === undefined || person === null ? '' : person.crm)

  return {
    ok: true,
    duration,
    view: {
      patientId: patient === undefined || patient === null ? '' : patient.id,
      requesterCrm: crmOf(requester),
      reportedBy: crmOf(reporter),
      previousExamIds: previous.map((e) => e.id).join(','),
    },
  }
}

function composeByGraphql(base) {
  const res = http.post(`${base}/graphql`, JSON.stringify({ query: COMPOSED_QUERY }), {
    headers: { 'Content-Type': 'application/json' },
  })
  const duration = res.timings.duration
  const body = parse(res)
  // GraphQL devolve 200 com `errors`. Aceitar o status seria medir a falha.
  if (
    body === undefined ||
    body.errors !== undefined ||
    body.data === undefined ||
    body.data === null ||
    body.data.exam === null ||
    body.data.exam === undefined
  ) {
    return { ok: false, duration, view: undefined }
  }
  const exam = body.data.exam
  return {
    ok: res.status === 200,
    duration,
    view: {
      patientId: exam.patient === null || exam.patient === undefined ? '' : exam.patient.id,
      requesterCrm:
        exam.requester === null || exam.requester === undefined ? '' : exam.requester.crm,
      reportedBy:
        exam.result === null || exam.result === undefined
          ? ''
          : exam.result.reportedBy === null || exam.result.reportedBy === undefined
            ? ''
            : exam.result.reportedBy.crm,
      previousExamIds: (exam.previousExams === undefined || exam.previousExams === null
        ? []
        : exam.previousExams
      )
        .map((e) => e.id)
        .join(','),
    },
  }
}

export default function () {
  const phase = exec.vu.iterationInInstance < WARMUP_ITERATIONS ? 'warmup' : 'measure'
  exec.vu.tags.phase = phase

  const base = `http://${TARGET}`
  const assembled = STYLE === 'graphql' ? composeByGraphql(base) : composeByRest(base)

  // A soma entra SEMPRE, inclusive quando a montagem falhou: uma amostra que
  // some quando o cenário erra faria a contagem de amostras divergir da
  // contagem de iterações, e é exatamente essa divergência que `run.ts` usa
  // para detectar um cenário que retorna cedo.
  composedViewDuration.add(assembled.duration)

  check(assembled, {
    [TRANSPORT_CHECK]: (a) => a.ok,
    [VIEW_CHECK]: (a) => viewMatches(a.view),
  })
}

export const SUMMARY_BEGIN = '<<<K6-SUMMARY-BEGIN>>>'
export const SUMMARY_END = '<<<K6-SUMMARY-END>>>'

export function handleSummary(data) {
  return {
    stdout: `${SUMMARY_BEGIN}\n${JSON.stringify(data)}\n${SUMMARY_END}\n`,
  }
}
