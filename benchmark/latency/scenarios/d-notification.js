// CENÁRIO D — latência de notificação: polling contra push, EM TEMPO.
//
// ATENÇÃO: este arquivo NÃO é TypeScript e não roda em Node. É um script k6,
// executado pelo runtime do k6 (`grafana/k6:1.3.0`, em container). Quem
// orquestra é `benchmark/latency/run.ts`.
//
// -----------------------------------------------------------------------
// ESTE CENÁRIO CITA, NÃO REPETE
//
// `benchmark/notification/` já mediu isto EM CICLOS, sem relógio nenhum, e o
// achado mais forte de lá é independente de tempo e continua valendo:
// **passado o vão entre transições, o cliente de polling não chega atrasado,
// ele NUNCA VÊ o estado intermediário** — polling entrega estado, push
// entrega transições. Nada deste arquivo mede aquilo de novo, e nada deste
// arquivo pode contradizê-lo.
//
// O que este cenário acrescenta é a única dimensão que faltava lá: QUANTO
// TEMPO. E o que ele descobre, previsivelmente, é que o tempo do polling é o
// intervalo que alguém escolheu — por isso a varredura de intervalos, nunca
// um ponto único.
//
// -----------------------------------------------------------------------
// O MODELO DE TEMPO, E POR QUE ELE É O MESMO DE LÁ
//
// Uma iteração reproduz o modelo de duas fases daquela medição:
//
//   fase A — o cliente pergunta (`GET /exams/:id`) e vê o estado ANTERIOR;
//   fase B — o mundo muda (`PATCH /exams/:id/status`).
//
// A transição acontece logo DEPOIS da pergunta, que é o alinhamento de fase
// mais caro para o polling: ele espera um intervalo inteiro até a próxima
// pergunta. `benchmark/notification/` varreu os quatro alinhamentos possíveis
// e mediu o atraso indo de 1 a `intervalo` ciclos, com média
// `(intervalo + 1) / 2` — esse achado é citado, não remedido aqui.
//
// -----------------------------------------------------------------------
// O INSTANTE DE REFERÊNCIA
//
// A transição acontece DENTRO do `PATCH`, no servidor, e nenhum cliente
// observa esse instante. O que os dois lados têm em comum é o instante em
// que o `PATCH` foi ENVIADO, e é ele a referência: `discovery_delay` é
// `descoberta − envio do PATCH`, dos dois lados. A parcela de ida do `PATCH`
// entra nos dois números e está publicada à parte
// (`transition_request_duration`) para que o leitor possa descontá-la.
//
// O relógio do cliente k6 é `Date.now()`, de resolução de 1 ms — não existe
// `performance.now()` neste runtime. É por isso que o atraso do push NÃO é
// publicado como "quanto depois da resposta do PATCH": essa diferença fica
// abaixo do piso do relógio. No lugar dela vai uma contagem ordinal, que não
// depende de resolução nenhuma: em quantas iterações o evento chegou ANTES
// de a resposta do próprio `PATCH` voltar.
//
// -----------------------------------------------------------------------
// A VANTAGEM ESTRUTURAL DO PUSH, DITA EM VEZ DE ESCONDIDA
//
// Quando o evento acontece, a conexão do push JÁ ESTÁ ABERTA e a inscrição
// JÁ ESTÁ FEITA. Parte do que um cliente de polling paga é estabelecer
// conexão. Duas coisas decorrem disso, e as duas estão medidas:
//
//   1. o custo de abrir a conexão e se inscrever está publicado à parte
//      (`push_setup_duration`) em vez de somado ao atraso. É exatamente o
//      que uma conexão longeva amortizaria;
//   2. o polling é medido DAS DUAS FORMAS — com e sem keep-alive. Sem
//      keep-alive, cada pergunta paga `connect`, e esse custo cai DENTRO do
//      atraso. `http_req_connecting{phase:measure}` mostra a diferença.
//
// -----------------------------------------------------------------------
// O AQUECIMENTO, E A PERGUNTA QUE A TASK 1 DEIXOU EM ABERTO
//
// A Task 1 observou que o aquecimento por tag `phase` — "as primeiras N
// iterações de cada VU" — não traduz para uma conexão WebSocket longeva, que
// não tem "primeiras N iterações" no mesmo sentido.
//
// A resposta aqui é estrutural, não verbal: **a conexão é por iteração**.
// Cada iteração abre a conexão, se inscreve, provoca UMA transição, recebe o
// evento e fecha. Com isso "as primeiras N iterações" significa para o push
// exatamente o que significa para os estilos HTTP, e o aquecimento é o mesmo
// dispositivo, sem exceção escrita para um caso.
//
// O preço dessa escolha está dito e medido: o push paga a abertura da
// conexão em TODA iteração. Ele a paga FORA da janela medida (antes do
// instante de referência), e o que ele paga está publicado em
// `push_setup_duration` — que é, numericamente, o que um cliente de conexão
// longeva economizaria. A alternativa (uma conexão por VU, viva pelas 50
// iterações) amortizaria esse custo e tornaria o aquecimento intraduzível;
// trocar um aquecimento declarado por um número um pouco melhor para o push
// seria escolher o resultado.
//
// -----------------------------------------------------------------------
// UM VU, E O MOTIVO
//
// Este cenário roda com UM usuário virtual, diferente dos 10 dos cenários A,
// B e C. O que se mede aqui é um atraso entre dois eventos de uma mesma
// linha do tempo, não vazão sob concorrência. Com vários VUs, cada cliente
// de push receberia as transições de todos os outros (o gateway entrega a
// quem se inscreveu sem filtro) e o número mediria a diafonia entre eles.
// A dimensão "mais de um cliente" já está medida, em contagem, na varredura
// de clientes de `benchmark/notification/`.
// -----------------------------------------------------------------------

import { check } from 'k6'
import exec from 'k6/execution'
import http from 'k6/http'
import { Counter, Trend } from 'k6/metrics'
import { WebSocket } from 'k6/experimental/websockets'

// --- entrada, toda obrigatória ---------------------------------------------
function required(name) {
  const value = __ENV[name]
  if (value === undefined || value === '') {
    throw new Error(`scenario d-notification: missing required env var ${name}`)
  }
  return value
}

function requiredInt(name) {
  const raw = required(name)
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`scenario d-notification: ${name} must be a non-negative integer, got ${raw}`)
  }
  return value
}

export const STYLE = required('STYLE')
const TARGET = required('TARGET')
const VUS = requiredInt('VUS')
const WARMUP_ITERATIONS = requiredInt('WARMUP_ITERATIONS')
const MEASURED_ITERATIONS = requiredInt('MEASURED_ITERATIONS')

/** A transição medida, vinda de `benchmark/notification/results.json` por
 *  `run.ts`. Não está escrita aqui: é a transição nº 1 daquela medição, e
 *  `assertSameTransition` recusa a medição se as duas divergirem. */
const FROM_STATUS = required('FROM_STATUS')
const TO_STATUS = required('TO_STATUS')

/** Um exame por iteração, na ordem. A tabela `TRANSITIONS`
 *  (`01-rest/nivel-3/hateoas.ts`) é unidirecional: um exame aceita
 *  `requested -> collected` UMA vez e nunca mais. Reaproveitar o mesmo exame
 *  mediria um `PATCH` recusado com 400, que é rápido e não notifica ninguém.
 *  `run.ts` lê a lista do serviço recém-reiniciado e a passa aqui. */
const EXAM_IDS = required('EXAM_IDS').split(',')

const STYLES = ['polling', 'push']
if (!STYLES.includes(STYLE)) {
  throw new Error(`scenario d-notification: unknown STYLE ${STYLE}; expected one of ${STYLES}`)
}

if (VUS !== 1) {
  throw new Error(
    `scenario d-notification: VUS must be 1, got ${VUS}. With more than one VU every push ` +
      'client receives the transitions of all the others and the number measures crosstalk.',
  )
}

if (EXAM_IDS.length !== WARMUP_ITERATIONS + MEASURED_ITERATIONS) {
  throw new Error(
    `scenario d-notification: got ${EXAM_IDS.length} exam ids for ` +
      `${WARMUP_ITERATIONS + MEASURED_ITERATIONS} iterations. Each iteration consumes exactly ` +
      'one, because a transition cannot be applied twice to the same exam.',
  )
}

const IS_PUSH = STYLE === 'push'

/** O intervalo de polling, em milissegundos. É O PARÂMETRO QUE DETERMINA O
 *  RESULTADO, e é por isso que `run.ts` varre vários em vez de publicar um.
 *  Para o push ele não existe: um canal empurrado não tem intervalo. */
const POLL_INTERVAL_MS = IS_PUSH ? 0 : requiredInt('POLL_INTERVAL_MS')

/** `on` ou `off`. Sem keep-alive, cada pergunta do polling paga `connect`, e
 *  esse custo cai dentro do atraso medido. */
const KEEP_ALIVE = IS_PUSH ? 'n/a' : required('KEEP_ALIVE')
if (!IS_PUSH && KEEP_ALIVE !== 'on' && KEEP_ALIVE !== 'off') {
  throw new Error(`scenario d-notification: KEEP_ALIVE must be on or off, got ${KEEP_ALIVE}`)
}

/** Quantas perguntas agendadas o cliente faz antes de desistir. Com a fase
 *  deste modelo a descoberta acontece na PRIMEIRA; o teto existe para que um
 *  servidor que parou de responder faça a medição falhar depressa em vez de
 *  pendurar — a mesma lição da barreira de `benchmark/notification/`. */
const MAX_SCHEDULED_POLLS = 8

/** Teto de espera por evento do push, pelo mesmo motivo. Um gateway que
 *  deixasse de empurrar penduraria a medição, e uma guarda que não chega a
 *  rodar não é guarda nenhuma. */
const PUSH_DEADLINE_MS = 15_000

const BASELINE_CHECK = `baseline poll sees ${FROM_STATUS}`
const SUBSCRIBED_CHECK = 'subscribed before the transition'
const TRANSITION_CHECK = `transition ${FROM_STATUS}->${TO_STATUS} accepted`
const DISCOVERY_CHECK = `${STYLE} discovered ${TO_STATUS}`

const discoveryDelay = new Trend('discovery_delay', true)
const transitionRequestDuration = new Trend('transition_request_duration', true)
/** O período de polling REALIZADO, medido entre os envios de duas perguntas
 *  consecutivas. Existe para que o atraso publicado seja comparado com um
 *  intervalo MEDIDO e não com a constante de configuração — um campo que só
 *  pode repetir aquilo de que deriva não é medição. */
const pollPeriod = new Trend('poll_period', true)
const pollsUntilDiscovery = new Trend('polls_until_discovery')
/** Abrir a conexão e receber `subscribed`. É o que o push paga ANTES do
 *  instante de referência, e é exatamente o que uma conexão longeva
 *  amortizaria. */
const pushSetupDuration = new Trend('push_setup_duration', true)
/** Quantas vezes o evento chegou antes de a resposta do próprio `PATCH`
 *  voltar. Contagem ordinal, imune à resolução do relógio. */
const pushEventBeforePatchResponse = new Counter('push_event_before_patch_response')

const measureThresholds = {
  checks: ['rate==1.00'],
  'discovery_delay{phase:measure}': ['max>=0'],
  'discovery_delay{phase:warmup}': ['max>=0'],
  'transition_request_duration{phase:measure}': ['max>=0'],
  'iterations{phase:measure}': ['count>=0'],
  'iterations{phase:warmup}': ['count>=0'],
  'iteration_duration{phase:measure}': ['max>=0'],
  // A requisição que PROVOCA a transição, isolada por tag. É ela que `run.ts`
  // confere: exatamente uma por iteração, em cada fase. As perguntas de
  // polling ficam de fora desta conta de propósito — quantas foram preciso
  // fazer é resultado, não configuração.
  'http_reqs{phase:warmup,role:transition}': ['count>=0'],
  'http_reqs{phase:measure,role:transition}': ['count>=0'],
}

if (IS_PUSH) {
  measureThresholds['push_setup_duration{phase:measure}'] = ['max>=0']
  // O aperto de mao do WebSocket, medido pelo Go do k6 e nao pelo
  // `Date.now()` do cenario — e por isso com precisao abaixo do milissegundo,
  // que o relogio do cliente nao tem.
  measureThresholds['ws_connecting{phase:measure}'] = ['max>=0']
  // UMA sessao por iteracao. Nao e enfeite: e a verificacao, lida do contador
  // do k6, de que a conexao e mesmo por iteracao — que e a premissa de "as
  // primeiras N iteracoes significam para o push o que significam para os
  // estilos HTTP". Sem ela, a resposta a pergunta da Task 1 ficaria sendo uma
  // afirmacao da prosa.
  measureThresholds['ws_sessions{phase:measure}'] = ['count>=0']
  measureThresholds['ws_sessions{phase:warmup}'] = ['count>=0']
  // A contagem ordinal precisa existir como submétrica da fase medida, senão
  // o que `run.ts` leria seria a contagem das 50 iterações, aquecimento
  // incluído — e o aquecimento está declaradamente fora do publicado.
  measureThresholds['push_event_before_patch_response{phase:measure}'] = ['count>=0']
} else {
  measureThresholds['poll_period{phase:measure}'] = ['max>=0']
  measureThresholds['polls_until_discovery{phase:measure}'] = ['max>=0']
  measureThresholds['http_reqs{phase:warmup,role:baseline}'] = ['count>=0']
  measureThresholds['http_reqs{phase:measure,role:baseline}'] = ['count>=0']
  measureThresholds['http_reqs{phase:measure,role:poll}'] = ['count>=0']
  // Com keep-alive desligado, é aqui que o custo de abrir conexão aparece —
  // dentro do atraso, não ao lado dele.
  measureThresholds['http_req_connecting{phase:measure,role:poll}'] = ['max>=0']
}

export const options = {
  scenarios: {
    notification: {
      executor: 'per-vu-iterations',
      vus: VUS,
      iterations: WARMUP_ITERATIONS + MEASURED_ITERATIONS,
      // O teto precisa caber a varredura inteira: 50 iterações a 500 ms de
      // intervalo são 25 s só de espera agendada.
      maxDuration: '15m',
      gracefulStop: '30s',
    },
  },
  thresholds: measureThresholds,
  summaryTrendStats: ['min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max', 'avg', 'count'],
  discardResponseBodies: false,
  // O interruptor do keep-alive. `true` faz o k6 fechar a conexão depois de
  // cada requisição; com `false` (o padrão) a conexão é reaproveitada pela VU.
  noConnectionReuse: !IS_PUSH && KEEP_ALIVE === 'off',
}

function sleepMs(ms) {
  return new Promise((done) => {
    setTimeout(done, ms)
  })
}

function statusOf(res) {
  if (res.status !== 200) return undefined
  let body
  try {
    body = JSON.parse(res.body)
  } catch (_) {
    return undefined
  }
  return body === null || body === undefined ? undefined : body.status
}

function transitionRequest(base, examId) {
  return http.asyncRequest(
    'PATCH',
    `${base}/exams/${examId}/status`,
    JSON.stringify({ status: TO_STATUS }),
    { headers: { 'Content-Type': 'application/json' }, tags: { role: 'transition' } },
  )
}

// ---------------------------------------------------------------------------
// POLLING
// ---------------------------------------------------------------------------

async function pollingIteration(base, examId) {
  // fase A: a pergunta que ancora o calendário e revela o estado anterior.
  const firstSentAt = Date.now()
  const baseline = await http.asyncRequest('GET', `${base}/exams/${examId}`, null, {
    tags: { role: 'baseline' },
  })
  check(baseline, { [BASELINE_CHECK]: (r) => statusOf(r) === FROM_STATUS })

  // fase B: o mundo muda, logo depois da pergunta.
  const patchSentAt = Date.now()
  const patched = await transitionRequest(base, examId)
  transitionRequestDuration.add(patched.timings.duration)
  check(patched, { [TRANSITION_CHECK]: (r) => statusOf(r) === TO_STATUS })

  let previousSentAt = firstSentAt
  let discoveredAt = 0
  let polls = 0
  for (let k = 1; k <= MAX_SCHEDULED_POLLS; k += 1) {
    // O calendário é ancorado na PRIMEIRA pergunta, não na anterior: assim o
    // atraso de uma pergunta não empurra todas as seguintes, que é como um
    // cliente de polling de verdade se comporta.
    const dueAt = firstSentAt + k * POLL_INTERVAL_MS
    const wait = dueAt - Date.now()
    if (wait > 0) await sleepMs(wait)

    const sentAt = Date.now()
    const res = await http.asyncRequest('GET', `${base}/exams/${examId}`, null, {
      tags: { role: 'poll' },
    })
    polls += 1
    pollPeriod.add(sentAt - previousSentAt)
    previousSentAt = sentAt

    if (statusOf(res) === TO_STATUS) {
      discoveredAt = Date.now()
      break
    }
  }

  check(discoveredAt, { [DISCOVERY_CHECK]: (at) => at !== 0 })
  if (discoveredAt === 0) return

  discoveryDelay.add(discoveredAt - patchSentAt)
  pollsUntilDiscovery.add(polls)
}

// ---------------------------------------------------------------------------
// PUSH
// ---------------------------------------------------------------------------

function openSubscribed(url, examId) {
  // Um `onmessage` só, dois destinos: a confirmação da inscrição e o evento.
  // Separá-los em dois handlers substituiria o primeiro pelo segundo.
  let resolveSubscribed
  let rejectSubscribed
  let resolveEvent
  let rejectEvent
  const subscribed = new Promise((res, rej) => {
    resolveSubscribed = res
    rejectSubscribed = rej
  })
  const event = new Promise((res, rej) => {
    resolveEvent = res
    rejectEvent = rej
  })
  const state = { eventAt: 0, event: undefined, subscribed, eventPromise: event }

  const ws = new WebSocket(url)
  ws.onopen = () => {
    ws.send(JSON.stringify({ type: 'subscribe' }))
  }
  ws.onmessage = (message) => {
    let parsed
    try {
      parsed = JSON.parse(message.data)
    } catch (_) {
      rejectSubscribed(new Error(`unparseable server message: ${String(message.data)}`))
      rejectEvent(new Error('unparseable server message'))
      return
    }
    if (parsed.type === 'subscribed') {
      resolveSubscribed(parsed)
      return
    }
    if (parsed.type === 'exam.status_changed' && parsed.examId === examId) {
      // O carimbo é tomado AQUI, dentro do callback — o primeiro instante em
      // que o cliente pode dizer que soube.
      state.eventAt = Date.now()
      state.event = parsed
      resolveEvent(parsed)
      return
    }
    // Qualquer outra coisa (inclusive `error`) derruba a iteração em vez de
    // ser ignorada em silêncio.
    rejectSubscribed(new Error(`unexpected server message: ${String(message.data)}`))
    rejectEvent(new Error(`unexpected server message: ${String(message.data)}`))
  }
  ws.onerror = (error) => {
    const failure = new Error(`websocket error: ${String(error && error.error)}`)
    rejectSubscribed(failure)
    rejectEvent(failure)
  }

  state.socket = ws
  return state
}

function withDeadline(promise, ms, what) {
  let timer
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${what} did not arrive within ${ms} ms`))
    }, ms)
  })
  return Promise.race([promise, deadline]).then(
    (value) => {
      clearTimeout(timer)
      return value
    },
    (error) => {
      clearTimeout(timer)
      throw error
    },
  )
}

async function pushIteration(base, wsUrl, examId) {
  const connectStartedAt = Date.now()
  const session = openSubscribed(wsUrl, examId)

  const confirmation = await withDeadline(session.subscribed, PUSH_DEADLINE_MS, 'subscribed')
  pushSetupDuration.add(Date.now() - connectStartedAt)
  check(confirmation, { [SUBSCRIBED_CHECK]: (c) => c !== undefined && c.type === 'subscribed' })

  const patchSentAt = Date.now()
  let patchDoneAt = 0
  const patching = transitionRequest(base, examId).then((res) => {
    patchDoneAt = Date.now()
    return res
  })

  // As duas coisas correm JUNTAS no laço de eventos do k6, e é por isso que o
  // `PATCH` usa `asyncRequest`: uma requisição bloqueante seguraria o laço e
  // o carimbo do evento mediria quando o JavaScript voltou a rodar, não
  // quando o quadro chegou.
  const [patched] = await Promise.all([
    patching,
    withDeadline(session.eventPromise, PUSH_DEADLINE_MS, 'push event'),
  ])

  transitionRequestDuration.add(patched.timings.duration)
  check(patched, { [TRANSITION_CHECK]: (r) => statusOf(r) === TO_STATUS })

  const event = session.event
  check(event, {
    [DISCOVERY_CHECK]: (e) =>
      e !== undefined &&
      e.examId === examId &&
      e.from === FROM_STATUS &&
      e.to === TO_STATUS &&
      typeof e.sequence === 'number',
  })

  discoveryDelay.add(session.eventAt - patchSentAt)
  if (patchDoneAt !== 0 && session.eventAt < patchDoneAt) {
    pushEventBeforePatchResponse.add(1)
  }

  session.socket.close()
}

// ---------------------------------------------------------------------------

export default async function () {
  const iteration = exec.vu.iterationInInstance
  const phase = iteration < WARMUP_ITERATIONS ? 'warmup' : 'measure'
  exec.vu.tags.phase = phase

  const examId = EXAM_IDS[iteration]
  if (examId === undefined) {
    throw new Error(`scenario d-notification: no exam id for iteration ${iteration}`)
  }

  const base = `http://${TARGET}`
  if (IS_PUSH) {
    await pushIteration(base, `ws://${TARGET}/events`, examId)
    return
  }
  await pollingIteration(base, examId)
}

export const SUMMARY_BEGIN = '<<<K6-SUMMARY-BEGIN>>>'
export const SUMMARY_END = '<<<K6-SUMMARY-END>>>'

export function handleSummary(data) {
  return {
    stdout: `${SUMMARY_BEGIN}\n${JSON.stringify(data)}\n${SUMMARY_END}\n`,
  }
}
