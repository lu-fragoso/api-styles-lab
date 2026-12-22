import { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AppModule } from './app.module'

interface Link {
  rel: string
  href: string
  method: string
  targetStatus?: string
}

describe('REST level 3 - HATEOAS', () => {
  let app: INestApplication

  beforeEach(async () => {
    const testingModule = await Test.createTestingModule({ imports: [AppModule] }).compile()
    app = testingModule.createNestApplication()
    await app.init()
  })

  afterEach(async () => {
    await app.close()
  })

  it('each element carries a self link', async () => {
    const response = await request(app.getHttpServer()).get('/exams/EXM-00001').expect(200)
    const self = response.body._links.find((l: Link) => l.rel === 'self')
    expect(self.href).toBe('/exams/EXM-00001')
    expect(self.method).toBe('GET')
  })

  it('a requested exam offers the collect transition', async () => {
    const response = await request(app.getHttpServer()).get('/exams/EXM-00001').expect(200)
    const links: Link[] = response.body._links
    const rels = links.map((l) => l.rel)
    expect(response.body.status).toBe('requested')
    expect(rels).toContain('collect')
    expect(rels).not.toContain('report')
    const collect = links.find((l) => l.rel === 'collect')
    expect(collect?.targetStatus).toBe('collected')
  })

  it('a completed exam offers no workflow transitions', async () => {
    const response = await request(app.getHttpServer()).get('/exams/EXM-00004').expect(200)
    const rels = response.body._links.map((l: Link) => l.rel)
    expect(response.body.status).toBe('completed')
    expect(rels).toEqual(['self', 'patient'])
  })

  it('the collection carries navigation links', async () => {
    const response = await request(app.getHttpServer()).get('/exams').expect(200)
    expect(response.body._links.map((l: Link) => l.rel)).toContain('self')
    expect(response.body.items[0]._links).toBeDefined()
  })

  it('the collection offers only self, since there is no create endpoint', async () => {
    const response = await request(app.getHttpServer()).get('/exams').expect(200)
    const rels = response.body._links.map((l: Link) => l.rel)
    expect(rels).toEqual(['self'])
  })

  // O teste central do nível 3: o cliente não sabe a URL nem o payload de
  // antemão, lê os dois do hipertexto que o servidor acabou de devolver.
  it('following the advertised collect link moves the exam to collected', async () => {
    const before = await request(app.getHttpServer()).get('/exams/EXM-00001').expect(200)
    const collect: Link = before.body._links.find((l: Link) => l.rel === 'collect')
    expect(collect.method).toBe('PATCH')

    const after = await request(app.getHttpServer())
      .patch(collect.href)
      .send({ status: collect.targetStatus })
      .expect(200)

    expect(after.body.status).toBe('collected')
    const rels = after.body._links.map((l: Link) => l.rel)
    expect(rels).toContain('analyze')
    expect(rels).not.toContain('collect')
  })

  it('PATCH /exams/:id/status refuses a transition the links do not offer', async () => {
    const response = await request(app.getHttpServer())
      .patch('/exams/EXM-00001/status')
      .send({ status: 'completed' })
      .expect(400)
    expect(response.body.message).toContain('collected')
  })

  it('PATCH /exams/:id/status refuses any transition out of completed', async () => {
    await request(app.getHttpServer())
      .patch('/exams/EXM-00004/status')
      .send({ status: 'collected' })
      .expect(400)
  })

  it('PATCH /exams/:id/status returns 400 for an invalid status', async () => {
    await request(app.getHttpServer())
      .patch('/exams/EXM-00001/status')
      .send({ status: 'bogus' })
      .expect(400)
  })

  it('PATCH /exams/:id/status returns 404 for a missing id', async () => {
    await request(app.getHttpServer())
      .patch('/exams/EXM-99999/status')
      .send({ status: 'collected' })
      .expect(404)
  })

  it('GET /exams?patientId filters the collection, matching level 2', async () => {
    const response = await request(app.getHttpServer())
      .get('/exams')
      .query({ patientId: 'PAT-0001' })
      .expect(200)
    expect(response.body.items).toHaveLength(10)
    expect(response.body.total).toBe(10)
  })

  it('GET /exams?limit=10 returns a page of 10 but reports the full total', async () => {
    const response = await request(app.getHttpServer())
      .get('/exams')
      .query({ limit: '10' })
      .expect(200)
    expect(response.body.items).toHaveLength(10)
    expect(response.body.total).toBe(200)
  })

  it('GET /exams?status=bogus returns 400 instead of an empty collection', async () => {
    await request(app.getHttpServer()).get('/exams').query({ status: 'bogus' }).expect(400)
  })

  it('GET /exams?limit=abc returns 400 instead of an empty collection', async () => {
    await request(app.getHttpServer()).get('/exams').query({ limit: 'abc' }).expect(400)
  })
})
