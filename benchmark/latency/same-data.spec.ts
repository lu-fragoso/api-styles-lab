import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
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
  type PublishedNotificationScenario,
} from './same-data'

// ---------------------------------------------------------------------------
// DADOS FIXOS. Nenhum teste deste arquivo sobe serviço, abre socket ou lê
// relógio — as guardas são funções puras, e é por isso que elas moram num
// módulo separado de `run.ts`.
//
// Cada caso abaixo é a MUTAÇÃO de um cenário que passa: parte-se do par que
// bate e muda-se exatamente uma coisa. Um teste que só verificasse o caminho
// feliz ficaria verde com a guarda inteira comentada.
// ---------------------------------------------------------------------------

const LISTING = ['EXM-00001', 'EXM-00002', 'EXM-00003']
const CONTEXT = { publishedIn: 'benchmark/payload', observedFrom: 'the service' }

describe('assertSameReadOne', () => {
  it('accepts the exam the other benchmark published', () => {
    expect(() => assertSameReadOne('EXM-00001', 'EXM-00001', CONTEXT)).not.toThrow()
  })

  it('refuses another exam, naming both ids', () => {
    // O modo de falha silencioso do cenário A: um `GET /exams/:id` apontado
    // para outro exame responde 200, depressa, com um corpo válido. A mediana
    // sairia plausível e as verificações ficariam verdes — elas conferem o id
    // PEDIDO, e esta guarda confere o id PUBLICADO do outro lado.
    expect(() => assertSameReadOne('EXM-00001', 'EXM-00099', CONTEXT)).toThrow(
      /benchmark\/payload published EXM-00001 and the service answered EXM-00099/,
    )
  })
})

describe('readPublishedReadOne', () => {
  const single = { restShape: 'single', sampleIds: ['EXM-00001'] }
  const array = { restShape: 'array', sampleIds: LISTING }

  it('picks the scenario by restShape, not by position and not by length', () => {
    expect(readPublishedReadOne({ scenarios: [single, array] })).toBe('EXM-00001')
    expect(readPublishedReadOne({ scenarios: [array, single] })).toBe('EXM-00001')
  })

  it('refuses an artifact with no single-resource scenario', () => {
    expect(() => readPublishedReadOne({ scenarios: [array] })).toThrow(
      /exactly one scenario with restShape 'single', found 0/,
    )
  })

  it('refuses an artifact with two single-resource scenarios', () => {
    expect(() => readPublishedReadOne({ scenarios: [single, single] })).toThrow(/found 2/)
  })

  it('refuses a single-resource scenario that published more than one id', () => {
    // Pegar o primeiro de vários mediria o tempo de um exame cujos bytes
    // ninguém publicou sozinho — e o erro seria invisível, porque o id
    // escolhido existiria.
    const two = { restShape: 'single', sampleIds: ['EXM-00001', 'EXM-00002'] }
    expect(() => readPublishedReadOne({ scenarios: [two] })).toThrow(/published 2 sampleIds/)
  })

  it('refuses a scenario whose sampleIds are missing or not strings', () => {
    expect(() => readPublishedReadOne({ scenarios: [{ restShape: 'single' }] })).toThrow(
      /`sampleIds` is not a non-empty array/,
    )
    expect(() =>
      readPublishedReadOne({ scenarios: [{ restShape: 'single', sampleIds: [7] }] }),
    ).toThrow(/`sampleIds\[0\]` is not a non-empty string/)
  })
})

describe('assertSameListing', () => {
  it('accepts the same ids in the same order', () => {
    expect(() => assertSameListing(LISTING, [...LISTING], CONTEXT)).not.toThrow()
  })

  it('refuses a shorter listing, naming both counts', () => {
    expect(() => assertSameListing(LISTING, LISTING.slice(0, 2), CONTEXT)).toThrow(
      /published 3 exams and the service answered 2/,
    )
  })

  it('refuses a listing of the same length with a different id', () => {
    // O modo de falha que o tamanho sozinho não pega: `?limit=50` devolvendo
    // OUTROS 50 exames. Os bytes de `benchmark/payload/` e o tempo daqui
    // passariam a falar de conjuntos diferentes com o mesmo rótulo.
    const observed = ['EXM-00001', 'EXM-00099', 'EXM-00003']
    expect(() => assertSameListing(LISTING, observed, CONTEXT)).toThrow(
      /at position 1, benchmark\/payload has EXM-00002 and the service answered EXM-00099/,
    )
  })

  it('refuses the same ids in a different order', () => {
    // A ordem é dado: `benchmark/payload/` serializa a lista na ordem em que
    // ela chega, e `?limit=50` corta em ordem de inserção. Uma comparação por
    // conjunto deixaria uma mudança de ordenação passar silenciosa.
    const shuffled = ['EXM-00002', 'EXM-00001', 'EXM-00003']
    expect(() => assertSameListing(LISTING, shuffled, CONTEXT)).toThrow(/at position 0/)
  })
})

describe('readPublishedListing', () => {
  const single = { restShape: 'single', sampleIds: ['EXM-00001'] }
  const array = { restShape: 'array', sampleIds: LISTING }

  it('picks the scenario by restShape, not by position or by length', () => {
    expect(readPublishedListing({ scenarios: [single, array] })).toEqual(LISTING)
    // Invertida a ordem, o resultado é o mesmo: não é o índice que decide.
    expect(readPublishedListing({ scenarios: [array, single] })).toEqual(LISTING)
  })

  it('refuses an artifact with no array scenario', () => {
    expect(() => readPublishedListing({ scenarios: [single] })).toThrow(
      /exactly one scenario with restShape 'array', found 0/,
    )
  })

  it('refuses an artifact with two array scenarios', () => {
    // Sem isto, um segundo cenário de lista acrescentado numa task futura
    // faria a guarda comparar contra o primeiro que aparecesse.
    expect(() => readPublishedListing({ scenarios: [array, array] })).toThrow(/found 2/)
  })

  it('refuses a scenario whose sampleIds are missing or not strings', () => {
    expect(() => readPublishedListing({ scenarios: [{ restShape: 'array' }] })).toThrow(
      /`sampleIds` is not a non-empty array/,
    )
    expect(() =>
      readPublishedListing({ scenarios: [{ restShape: 'array', sampleIds: ['a', 7] }] }),
    ).toThrow(/`sampleIds\[1\]` is not a non-empty string/)
  })
})

// ---------------------------------------------------------------------------

const VIEW: ComposedView = {
  examId: 'EXM-00184',
  patientId: 'PAT-0004',
  requesterCrm: 'CRM-10003',
  reportedBy: 'CRM-10000',
  previousExamIds: ['EXM-00164', 'EXM-00144', 'EXM-00124'],
}

describe('assertSameComposedView', () => {
  it('accepts two identical views', () => {
    expect(() => assertSameComposedView(VIEW, { ...VIEW })).not.toThrow()
  })

  // Um caso por campo. Uma implementação que conferisse quatro dos cinco
  // passaria em todos os outros — foi o que aconteceu com `reportedBy` na
  // primeira versão da guarda equivalente em `benchmark/roundtrips/`.
  const fields: ReadonlyArray<readonly [keyof ComposedView, ComposedView[keyof ComposedView]]> = [
    ['examId', 'EXM-00999'],
    ['patientId', 'PAT-0099'],
    ['requesterCrm', 'CRM-19999'],
    ['reportedBy', 'CRM-19998'],
    ['previousExamIds', ['EXM-00164', 'EXM-00144', 'EXM-00104']],
  ]

  for (const [field, mutated] of fields) {
    it(`refuses a view whose ${String(field)} diverges`, () => {
      const observed = { ...VIEW, [field]: mutated } as ComposedView
      expect(() => assertSameComposedView(VIEW, observed)).toThrow(
        new RegExp(`mismatch on ${field === 'previousExamIds' ? 'previousExams' : field}`),
      )
    })
  }

  it('refuses the same previous exams in a different order', () => {
    // O defeito concreto: `ExamRepository.list` corta em ordem de inserção
    // (crescente) e `Exam.previousExams` ordena por `requestedAt` decrescente.
    // Os dois lados devolvem três ids plausíveis; só a ORDEM os separa.
    const reversed = { ...VIEW, previousExamIds: [...VIEW.previousExamIds].reverse() }
    expect(() => assertSameComposedView(VIEW, reversed)).toThrow(/mismatch on previousExams/)
  })

  it('refuses a view with fewer previous exams', () => {
    const shorter = { ...VIEW, previousExamIds: VIEW.previousExamIds.slice(0, 2) }
    expect(() => assertSameComposedView(VIEW, shorter)).toThrow(/mismatch on previousExams/)
  })
})

describe('readPublishedComposedScenario', () => {
  const artifact = {
    scenario: {
      examId: 'EXM-00184',
      patientId: 'PAT-0004',
      requesterCrm: 'CRM-10003',
      reportedByCrm: 'CRM-10000',
      previousExamIds: ['EXM-00164', 'EXM-00144', 'EXM-00124'],
      graphqlQuery: '{ exam(id: "EXM-00184") { id } }',
    },
    httpRoundtrips: {
      restRequests: [{ request: 'GET /exams/EXM-00184', bytes: 252 }],
    },
  }

  it('reads the view, the query and the request list', () => {
    const read = readPublishedComposedScenario(artifact)
    expect(read.examId).toBe('EXM-00184')
    expect(read.reportedBy).toBe('CRM-10000')
    expect(read.graphqlQuery).toBe('{ exam(id: "EXM-00184") { id } }')
    expect(read.restRequests).toEqual(['GET /exams/EXM-00184'])
  })

  it('names the path it could not read instead of returning undefined', () => {
    // O modo de falha real: a forma do artefato irmão muda numa task futura,
    // o acesso otimista devolve `undefined`, e `undefined === undefined`
    // deixa a guarda verde sobre dados que ninguém conferiu.
    const without = { ...artifact, scenario: { ...artifact.scenario, reportedByCrm: undefined } }
    expect(() => readPublishedComposedScenario(without)).toThrow(
      /`scenario\.reportedByCrm` is not a non-empty string/,
    )
  })

  it('refuses an artifact with no rest request list', () => {
    expect(() =>
      readPublishedComposedScenario({ ...artifact, httpRoundtrips: { restRequests: [] } }),
    ).toThrow(/`httpRoundtrips.restRequests` is not a non-empty array/)
  })
})

describe('assertSameRestRoundtrip', () => {
  const FIVE = [
    'GET /exams/EXM-00184',
    'GET /patients/PAT-0004',
    'GET /practitioners/CRM-10003',
    'GET /practitioners/CRM-10000',
    'GET /exams?patientId=PAT-0004',
  ]

  it('accepts the same five requests in the same order', () => {
    expect(() => assertSameRestRoundtrip(FIVE, [...FIVE])).not.toThrow()
  })

  it('refuses four requests where five were published', () => {
    // É este "5 contra 1" que liga o cenário C a `benchmark/roundtrips/`. Um
    // endpoint novo que já devolvesse o paciente embutido deixaria a VISÃO
    // idêntica e mudaria a contagem — e o cenário passaria a medir outra
    // coisa sem que nenhum campo da visão se mexesse.
    expect(() => assertSameRestRoundtrip(FIVE, FIVE.slice(0, 4))).toThrow(
      /published 5 REST requests and the scenario makes 4/,
    )
  })

  it('refuses a different path at the same position', () => {
    const observed = [...FIVE]
    observed[4] = 'GET /exams?patientId=PAT-0004&limit=4'
    expect(() => assertSameRestRoundtrip(FIVE, observed)).toThrow(/at request 5/)
  })
})

// ---------------------------------------------------------------------------

const PUBLISHED_TRANSITION: PublishedNotificationScenario = {
  examId: 'EXM-00001',
  from: 'requested',
  to: 'collected',
}

const OBSERVED_POOL = {
  firstExamId: 'EXM-00001',
  from: 'requested',
  to: 'collected',
  poolSize: 50,
}

describe('readPublishedTransition', () => {
  const artifact = {
    scenario: {
      examId: 'EXM-00001',
      transitions: [
        { index: 1, from: 'requested', to: 'collected' },
        { index: 2, from: 'collected', to: 'in_analysis' },
        { index: 3, from: 'in_analysis', to: 'completed' },
      ],
    },
  }

  it('reads the FIRST transition, not the last and not a merge of the three', () => {
    expect(readPublishedTransition(artifact)).toEqual(PUBLISHED_TRANSITION)
  })

  it('refuses an artifact with no transitions', () => {
    expect(() => readPublishedTransition({ scenario: { examId: 'E', transitions: [] } })).toThrow(
      /`scenario.transitions` is not a non-empty array/,
    )
  })
})

describe('assertSameTransition', () => {
  it('accepts a pool that measures the same transition on the same exam', () => {
    expect(() => assertSameTransition(PUBLISHED_TRANSITION, OBSERVED_POOL, 50)).not.toThrow()
  })

  it('refuses a different transition', () => {
    const observed = { ...OBSERVED_POOL, from: 'collected', to: 'in_analysis' }
    expect(() => assertSameTransition(PUBLISHED_TRANSITION, observed, 50)).toThrow(
      /measured requested->collected and this scenario would measure collected->in_analysis/,
    )
  })

  it('refuses a pool that starts at a different exam', () => {
    const observed = { ...OBSERVED_POOL, firstExamId: 'EXM-00005' }
    expect(() => assertSameTransition(PUBLISHED_TRANSITION, observed, 50)).toThrow(
      /walked EXM-00001 and this scenario starts at EXM-00005/,
    )
  })

  it('refuses a pool that does not have exactly one exam per iteration', () => {
    // Um lote menor que o número de iterações significa que alguma iteração
    // reaproveitaria um exame — e um `PATCH` repetido devolve 400, que é
    // rápido e não notifica ninguém. Um lote maior significa que o serviço
    // não foi reiniciado e carrega estado da execução anterior.
    expect(() => assertSameTransition(PUBLISHED_TRANSITION, OBSERVED_POOL, 49)).toThrow(
      /offers 50 exams in requested and the scenario needs exactly 49/,
    )
    const bigger = { ...OBSERVED_POOL, poolSize: 51 }
    expect(() => assertSameTransition(PUBLISHED_TRANSITION, bigger, 50)).toThrow(/offers 51/)
  })
})

describe('assertPoolDrained', () => {
  it('accepts an empty pool', () => {
    expect(() => assertPoolDrained([], 'requested')).not.toThrow()
  })

  it('refuses a pool with anything left, naming how much', () => {
    // A pós-condição que pega um cenário que retornou cedo: ele publicaria
    // uma mediana plausível sobre metade das medições, e a metade que faltou
    // fica VISÍVEL no estado do serviço.
    expect(() => assertPoolDrained(['EXM-00101', 'EXM-00105'], 'requested')).toThrow(
      /2 exams are still in requested after the run \(EXM-00101, EXM-00105\)/,
    )
  })
})

// ---------------------------------------------------------------------------
// OS ARTEFATOS DE VERDADE.
//
// Os testes acima são sobre dados fixos e provam que as guardas pegam o que
// prometem. Estes provam a outra metade: que elas conseguem LER os três
// artefatos irmãos como eles estão versionados hoje. Sem isto, uma mudança de
// forma em `benchmark/payload/results.json` só apareceria quando alguém
// rodasse `yarn benchmark:latency` — e o CI, que roda `yarn test`, ficaria
// verde apontando para uma guarda que não consegue mais ler sua entrada.
// ---------------------------------------------------------------------------

const sibling = (name: string): unknown =>
  JSON.parse(readFileSync(join(__dirname, '..', name, 'results.json'), 'utf8'))

describe('reading the sibling artifacts as they are versioned today', () => {
  it('reads the single exam of benchmark/payload scenario A', () => {
    expect(readPublishedReadOne(sibling('payload'))).toBe('EXM-00001')
  })

  it('reads the 50 exams of benchmark/payload scenario B', () => {
    const ids = readPublishedListing(sibling('payload'))
    expect(ids.length).toBe(50)
    expect(ids[0]).toBe('EXM-00001')
    expect(ids[49]).toBe('EXM-00050')
  })

  it('reads the composed view and the five requests of benchmark/roundtrips', () => {
    const scenario = readPublishedComposedScenario(sibling('roundtrips'))
    expect(scenario.examId).toBe('EXM-00184')
    expect(scenario.patientId).toBe('PAT-0004')
    expect(scenario.previousExamIds.length).toBe(3)
    expect(scenario.restRequests.length).toBe(5)
    expect(scenario.graphqlQuery).toContain('previousExams(limit: 3)')
  })

  it('reads the first transition of benchmark/notification', () => {
    expect(readPublishedTransition(sibling('notification'))).toEqual({
      examId: 'EXM-00001',
      from: 'requested',
      to: 'collected',
    })
  })
})
