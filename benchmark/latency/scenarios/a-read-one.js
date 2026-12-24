// CENÁRIO A — ler um exame, nos estilos que têm essa operação.
//
// ATENÇÃO: este arquivo NÃO é TypeScript e não roda em Node. É um script k6,
// executado pelo runtime do k6 (`grafana/k6:1.3.0`, em container), onde
// `k6/http`, `k6/net/grpc` e `k6/execution` existem e `node:*` não. Ele está
// fora do `include` do `tsconfig.json` de propósito — `tsc` com `checkJs`
// tentaria resolver `k6/http` e falharia. Quem orquestra é
// `benchmark/latency/run.ts`, esse sim TypeScript e sob `tsc`.
//
// -----------------------------------------------------------------------
// O AQUECIMENTO, E POR QUE ELE MORA AQUI DENTRO
//
// As primeiras requisições mentem: o V8 do servidor ainda não compilou os
// caminhos quentes, o pool de conexões ainda não existe e o roteador do Nest
// ainda não resolveu a rota. Um aquecimento num PROCESSO k6 separado não
// resolveria o segundo item — a conexão que ele abriu morre com ele, e a
// medição voltaria a pagar o `connect`.
//
// Então o aquecimento acontece no MESMO processo, nas primeiras
// `WARMUP_ITERATIONS` iterações de cada VU, e é descartado por TAG: tudo que
// ele emite recebe `phase=warmup`, e o número publicado sai da submétrica
// `{phase:measure}`. As submétricas são materializadas pelos `thresholds`
// abaixo — é o idioma do k6 para isso, e é por isso que existem thresholds
// deliberadamente sempre-verdadeiros aqui (ver o comentário em `options`).
//
// A contagem do que foi descartado NÃO é uma constante de configuração
// ecoada de volta: sai do contador `{phase:warmup}` do próprio k6, e
// `run.ts` se recusa a publicar se ela divergir do esperado.
// -----------------------------------------------------------------------

import { check } from 'k6'
import exec from 'k6/execution'
import grpc from 'k6/net/grpc'
import http from 'k6/http'

// --- entrada, toda obrigatória ---------------------------------------------
// Nenhum valor-padrão. Um default silencioso aqui é como se mede a coisa
// errada sem perceber: `TARGET` com fallback para localhost mediria o
// próprio container do k6 recusando conexão, depressa.
function required(name) {
  const value = __ENV[name]
  if (value === undefined || value === '') {
    throw new Error(`scenario a-read-one: missing required env var ${name}`)
  }
  return value
}

function requiredInt(name) {
  const raw = required(name)
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`scenario a-read-one: ${name} must be a non-negative integer, got ${raw}`)
  }
  return value
}

export const STYLE = required('STYLE')
const TARGET = required('TARGET')
const EXAM_ID = required('EXAM_ID')
const VUS = requiredInt('VUS')
const WARMUP_ITERATIONS = requiredInt('WARMUP_ITERATIONS')
const MEASURED_ITERATIONS = requiredInt('MEASURED_ITERATIONS')
const PROTO_IMPORT_PATH = required('PROTO_IMPORT_PATH')

const STYLES = ['rest-level-2', 'grpc', 'graphql']
if (!STYLES.includes(STYLE)) {
  throw new Error(`scenario a-read-one: unknown STYLE ${STYLE}; expected one of ${STYLES}`)
}

// A métrica de duração é NATIVA do protocolo, e os dois nomes medem a mesma
// coisa por definições próximas mas não idênticas — ver "O que o relógio
// conta" no README ao lado. O nome usado entra no `results.json`.
const DURATION_METRIC = STYLE === 'grpc' ? 'grpc_req_duration' : 'http_req_duration'

// O nome da verificação carrega o id do exame DE PROPÓSITO: ele aparece no
// resumo, vai para o `results.json` e `run.ts` o compara com o id que pediu.
// Sem isso, "as verificações passaram" não diz QUAL exame foi lido.
const BODY_CHECK = `body is exam ${EXAM_ID}`

const GRAPHQL_QUERY =
  'query ReadOne($id: ID!) { exam(id: $id) { id type status requestedAt completedAt ' +
  'result { values { key value } notes } } }'

const grpcClient = new grpc.Client()
if (STYLE === 'grpc') {
  // `load` só existe no contexto de init.
  grpcClient.load([PROTO_IMPORT_PATH], 'exams.proto')
}

export const options = {
  scenarios: {
    read_one: {
      // `per-vu-iterations`, e não `shared-iterations`, por um motivo que
      // muda o resultado: com iterações compartilhadas o k6 distribui o
      // trabalho dinamicamente e cada VU faz um número diferente de
      // iterações, então `iterationInInstance` deixa de separar aquecimento
      // de medição em todas elas. Aqui cada VU faz exatamente
      // WARMUP + MEASURED, nessa ordem.
      executor: 'per-vu-iterations',
      vus: VUS,
      iterations: WARMUP_ITERATIONS + MEASURED_ITERATIONS,
      maxDuration: '5m',
      gracefulStop: '30s',
    },
  },
  // Dois tipos de threshold convivem aqui, e confundi-los seria ruim:
  //
  //  * `checks` é um threshold DE VERDADE. Se qualquer verificação de corpo
  //    falhar, o k6 sai com código 99 e `run.ts` aborta sem publicar. É a
  //    guarda contra medir 404 — que é rápido, consistente e não tem nada a
  //    ver com ler um exame.
  //
  //  * os demais são sempre-verdadeiros e existem APENAS para materializar
  //    a submétrica com seletor de tag. É o idioma documentado do k6 para
  //    isso. Nenhuma asserção depende deles; o que depende deles é a
  //    existência das chaves `...{phase:measure}` no resumo — e `run.ts`
  //    lança se elas não estiverem lá.
  thresholds: {
    checks: ['rate==1.00'],
    [`${DURATION_METRIC}{phase:measure}`]: ['max>=0'],
    [`${DURATION_METRIC}{phase:warmup}`]: ['max>=0'],
    'iterations{phase:measure}': ['count>=0'],
    'iterations{phase:warmup}': ['count>=0'],
    'iteration_duration{phase:measure}': ['max>=0'],
  },
  summaryTrendStats: ['min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max', 'avg', 'count'],
  // Os corpos são lidos e verificados — descartá-los faria a verificação de
  // conteúdo virar uma verificação de status, que é a mesma coisa que não
  // verificar.
  discardResponseBodies: false,
}

let connected = false

export default function () {
  const phase = exec.vu.iterationInInstance < WARMUP_ITERATIONS ? 'warmup' : 'measure'
  // Tag de VU, não de requisição: ela alcança também `iteration_duration`,
  // que o k6 emite por conta própria e que uma tag por requisição não
  // tocaria.
  exec.vu.tags.phase = phase

  if (STYLE === 'grpc') {
    if (!connected) {
      // Uma conexão por VU, aberta na primeira iteração — que é de
      // aquecimento. É a simetria com o keep-alive que o cliente HTTP do k6
      // usa por padrão: nenhum dos lados paga `connect` na fase medida.
      grpcClient.connect(TARGET, { plaintext: true })
      connected = true
    }
    const res = grpcClient.invoke('exams.ExamsService/GetExam', { id: EXAM_ID })
    check(res, {
      'transport ok': (r) => r.status === grpc.StatusOK,
      [BODY_CHECK]: (r) => r.message !== undefined && r.message !== null && r.message.id === EXAM_ID,
    })
    return
  }

  if (STYLE === 'graphql') {
    const res = http.post(
      `http://${TARGET}/graphql`,
      JSON.stringify({ query: GRAPHQL_QUERY, variables: { id: EXAM_ID } }),
      { headers: { 'Content-Type': 'application/json' } },
    )
    check(res, {
      'transport ok': (r) => r.status === 200,
      // GraphQL devolve 200 com `errors` quando a consulta quebra. Conferir
      // só o status aqui seria medir uma consulta inválida e publicar o
      // número dela.
      [BODY_CHECK]: (r) => {
        if (r.status !== 200) return false
        let body
        try {
          body = JSON.parse(r.body)
        } catch (_) {
          return false
        }
        return (
          body.errors === undefined &&
          body.data !== undefined &&
          body.data !== null &&
          body.data.exam !== null &&
          body.data.exam.id === EXAM_ID
        )
      },
    })
    return
  }

  const res = http.get(`http://${TARGET}/exams/${EXAM_ID}`)
  check(res, {
    'transport ok': (r) => r.status === 200,
    [BODY_CHECK]: (r) => {
      if (r.status !== 200) return false
      let body
      try {
        body = JSON.parse(r.body)
      } catch (_) {
        return false
      }
      return body.id === EXAM_ID
    },
  })
}

// O resumo sai por stdout entre sentinelas, e não por arquivo montado: o
// container do k6 roda como usuário não-root, e um volume de escrita vindo do
// Windows é mais uma variável entre a medição e o artefato. As sentinelas
// tornam a extração imune a qualquer outra linha que o k6 resolva imprimir.
export const SUMMARY_BEGIN = '<<<K6-SUMMARY-BEGIN>>>'
export const SUMMARY_END = '<<<K6-SUMMARY-END>>>'

export function handleSummary(data) {
  return {
    stdout: `${SUMMARY_BEGIN}\n${JSON.stringify(data)}\n${SUMMARY_END}\n`,
  }
}
