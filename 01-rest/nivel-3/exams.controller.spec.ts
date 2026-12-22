import { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AppModule } from './app.module'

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
    const self = response.body._links.find((l: { rel: string }) => l.rel === 'self')
    expect(self.href).toBe('/exams/EXM-00001')
    expect(self.method).toBe('GET')
  })

  it('a requested exam offers the collect transition', async () => {
    const response = await request(app.getHttpServer()).get('/exams/EXM-00001').expect(200)
    const links: { rel: string; targetStatus?: string }[] = response.body._links
    const rels = links.map((l) => l.rel)
    expect(response.body.status).toBe('requested')
    expect(rels).toContain('collect')
    expect(rels).not.toContain('report')
    const collect = links.find((l) => l.rel === 'collect')
    expect(collect?.targetStatus).toBe('collected')
  })

  it('a completed exam offers no workflow transitions', async () => {
    const response = await request(app.getHttpServer()).get('/exams/EXM-00004').expect(200)
    const rels = response.body._links.map((l: { rel: string }) => l.rel)
    expect(response.body.status).toBe('completed')
    expect(rels).toEqual(['self', 'patient'])
  })

  it('the collection carries navigation links', async () => {
    const response = await request(app.getHttpServer()).get('/exams').expect(200)
    expect(response.body._links.map((l: { rel: string }) => l.rel)).toContain('self')
    expect(response.body.items[0]._links).toBeDefined()
  })

  it('the collection offers only self, since this controller has no write endpoint', async () => {
    const response = await request(app.getHttpServer()).get('/exams').expect(200)
    const rels = response.body._links.map((l: { rel: string }) => l.rel)
    expect(rels).toEqual(['self'])
  })
})
