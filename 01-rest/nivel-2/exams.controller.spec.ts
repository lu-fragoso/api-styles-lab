import { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AppModule } from './app.module'

describe('REST level 2 - correct verbs and status codes', () => {
  let app: INestApplication

  // cada teste compila um módulo novo, o que gera um repositório novo
  // (a factory do ExamRepository roda de novo por app) — assim um DELETE
  // em um teste não contamina a contagem de outro.
  beforeEach(async () => {
    const testingModule = await Test.createTestingModule({ imports: [AppModule] }).compile()
    app = testingModule.createNestApplication()
    await app.init()
  })

  afterEach(async () => {
    await app.close()
  })

  it('GET /exams returns 200 and the collection', async () => {
    const response = await request(app.getHttpServer()).get('/exams').expect(200)
    expect(response.body).toHaveLength(200)
  })

  it('GET /exams?status=completed filters the collection', async () => {
    const response = await request(app.getHttpServer())
      .get('/exams')
      .query({ status: 'completed' })
      .expect(200)
    expect(response.body).toHaveLength(50)
  })

  it('GET /exams?status=bogus returns 400 instead of an empty collection', async () => {
    await request(app.getHttpServer()).get('/exams').query({ status: 'bogus' }).expect(400)
  })

  it('GET /exams?limit=abc returns 400 instead of an empty collection', async () => {
    await request(app.getHttpServer()).get('/exams').query({ limit: 'abc' }).expect(400)
  })

  it('GET /exams?patientId filters the collection', async () => {
    const response = await request(app.getHttpServer())
      .get('/exams')
      .query({ patientId: 'PAT-0001' })
      .expect(200)
    expect(response.body).toHaveLength(10)
  })

  it('GET /exams/:id returns 200 and the element', async () => {
    const response = await request(app.getHttpServer()).get('/exams/EXM-00001').expect(200)
    expect(response.body.id).toBe('EXM-00001')
  })

  it('GET /exams/:id returns 404 for a missing id', async () => {
    await request(app.getHttpServer()).get('/exams/EXM-99999').expect(404)
  })

  it('POST /exams returns 201 and creates the resource', async () => {
    const response = await request(app.getHttpServer())
      .post('/exams')
      .send({ patientId: 'PAT-0001', requesterCrm: 'CRM-10000', type: 'glucose' })
      .expect(201)
    expect(response.body.status).toBe('requested')
  })

  it('POST /exams returns 400 when a required field is missing', async () => {
    await request(app.getHttpServer())
      .post('/exams')
      .send({ patientId: 'PAT-0001' })
      .expect(400)
  })

  it('PUT /exams/:id returns 200 and replaces the whole resource', async () => {
    const current = await request(app.getHttpServer()).get('/exams/EXM-00005').expect(200)
    const { id, ...rest } = current.body
    const response = await request(app.getHttpServer())
      .put('/exams/EXM-00005')
      .send({ ...rest, status: 'collected' })
      .expect(200)
    expect(response.body.status).toBe('collected')
    expect(response.body.id).toBe('EXM-00005')
  })

  it('PUT /exams/:id returns 400 when a required field is missing', async () => {
    const current = await request(app.getHttpServer()).get('/exams/EXM-00005').expect(200)
    const { id, patientId, ...rest } = current.body
    await request(app.getHttpServer())
      .put('/exams/EXM-00005')
      .send(rest)
      .expect(400)
  })

  it('PATCH /exams/:id returns 200 and patches it', async () => {
    const response = await request(app.getHttpServer())
      .patch('/exams/EXM-00002')
      .send({ status: 'in_analysis' })
      .expect(200)
    expect(response.body.status).toBe('in_analysis')
  })

  it('PATCH /exams/:id returns 400 for an invalid status', async () => {
    await request(app.getHttpServer())
      .patch('/exams/EXM-00002')
      .send({ status: 'bogus' })
      .expect(400)
  })

  it('DELETE /exams/:id returns 204 and removes it', async () => {
    await request(app.getHttpServer()).delete('/exams/EXM-00003').expect(204)
    await request(app.getHttpServer()).get('/exams/EXM-00003').expect(404)
  })

  it('DELETE on a missing id returns 404', async () => {
    await request(app.getHttpServer()).delete('/exams/EXM-99999').expect(404)
  })
})
