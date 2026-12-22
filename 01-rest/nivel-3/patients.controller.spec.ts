import { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AppModule } from './app.module'

describe('REST level 3 - the patient link resolves', () => {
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
    const response = await request(app.getHttpServer()).get('/patients/PAT-0001').expect(200)
    expect(response.body.id).toBe('PAT-0001')
    expect(response.body.name).toBe('Patient 1')
  })

  it('GET /patients/:id returns 404 for a missing id', async () => {
    await request(app.getHttpServer()).get('/patients/PAT-9999').expect(404)
  })

  // Fecha o laço do nível 3: o href que o exame anuncia é o que se segue aqui,
  // sem o teste montar URL nenhuma por conta própria.
  it('the patient link advertised by an exam resolves', async () => {
    const exam = await request(app.getHttpServer()).get('/exams/EXM-00001').expect(200)
    const patient = exam.body._links.find((l: { rel: string }) => l.rel === 'patient')

    const response = await request(app.getHttpServer()).get(patient.href).expect(200)
    expect(response.body.id).toBe(exam.body.patientId)
  })
})
