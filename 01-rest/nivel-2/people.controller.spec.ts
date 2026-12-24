import { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AppModule } from './app.module'

// O alvo da visão composta do benchmark de idas e voltas. As três chaves que
// ele carrega — paciente, solicitante e quem laudou — são exatamente o que
// estes dois controllers existem para resolver.
const TARGET = 'EXM-00184'

describe('REST level 2 - people endpoints', () => {
  let app: INestApplication

  beforeEach(async () => {
    const testingModule = await Test.createTestingModule({ imports: [AppModule] }).compile()
    app = testingModule.createNestApplication()
    await app.init()
  })

  afterEach(async () => {
    await app.close()
  })

  it('GET /patients/:id returns 200 and the patient', async () => {
    const response = await request(app.getHttpServer()).get('/patients/PAT-0004').expect(200)
    expect(response.body).toEqual({
      id: 'PAT-0004',
      name: 'Patient 4',
      birthDate: '2003-01-07',
      sex: 'female',
      insurance: 'SulAmerica',
    })
  })

  // A mensagem entra na asserção de propósito. Sem rota nenhuma registrada o
  // Nest também responde 404 — com "Cannot GET /patients/PAT-9999" —, então
  // `.expect(404)` sozinho passaria verde contra um controller inexistente e
  // guardaria nada. É a armadilha que este repositório já pegou quatro vezes:
  // um teste cujo nome promete mais do que o corpo verifica.
  it('GET /patients/:id returns 404 naming the id, not the framework default', async () => {
    const response = await request(app.getHttpServer()).get('/patients/PAT-9999').expect(404)
    expect(response.body.message).toBe('Patient PAT-9999 not found')
  })

  it('GET /practitioners/:crm returns 200 and the practitioner', async () => {
    const response = await request(app.getHttpServer())
      .get('/practitioners/CRM-10003')
      .expect(200)
    expect(response.body).toEqual({
      crm: 'CRM-10003',
      name: 'Practitioner 4',
      specialty: 'Nephrology',
    })
  })

  // Mesma razão da asserção de mensagem acima.
  it('GET /practitioners/:crm returns 404 naming the crm, not the framework default', async () => {
    const response = await request(app.getHttpServer())
      .get('/practitioners/CRM-99999')
      .expect(404)
    expect(response.body.message).toBe('Practitioner CRM-99999 not found')
  })

  // Fecha o laço do nível 2, do mesmo jeito que o spec do nível 3 fecha o
  // laço do hipertexto: as chaves estrangeiras que o exame devolve são
  // seguidas de verdade, e nenhuma URL deste teste é montada à mão a partir
  // de um id literal.
  //
  // Este é o teste que torna a linha de base do benchmark EXECUTÁVEL em vez
  // de hipotética: as quatro requisições abaixo são quatro das cinco que
  // `benchmark/roundtrips` conta.
  it('resolves every foreign key an exam carries, which is what the benchmark counts', async () => {
    const exam = await request(app.getHttpServer()).get(`/exams/${TARGET}`).expect(200)
    const { patientId, requesterCrm, result } = exam.body

    const patient = await request(app.getHttpServer()).get(`/patients/${patientId}`).expect(200)
    const requester = await request(app.getHttpServer())
      .get(`/practitioners/${requesterCrm}`)
      .expect(200)
    const reporter = await request(app.getHttpServer())
      .get(`/practitioners/${result.reportedBy}`)
      .expect(200)

    expect(patient.body.id).toBe(patientId)
    expect(requester.body.crm).toBe(requesterCrm)
    expect(reporter.body.crm).toBe(result.reportedBy)
    // O `reportedBy` do nível 2 é um CRM cru — é essa a travessia que custa
    // ao cliente REST uma requisição a mais, e que o GraphQL resolve dentro
    // da mesma resposta.
    expect(result.reportedBy).toBe('CRM-10000')
    expect(reporter.body.name).toBe('Practitioner 1')
  })
})
