import { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AppModule } from './app.module'

describe('REST level 1 - resources with URLs, single verb', () => {
  let app: INestApplication

  beforeEach(async () => {
    const testingModule = await Test.createTestingModule({ imports: [AppModule] }).compile()
    app = testingModule.createNestApplication()
    await app.init()
  })

  afterEach(async () => {
    await app.close()
  })

  it('each resource has its own URL', async () => {
    const response = await request(app.getHttpServer()).post('/exams/list').expect(201)
    expect(response.body.data).toHaveLength(200)
  })

  it('the URL carries the verb, because the HTTP method does not', async () => {
    const response = await request(app.getHttpServer())
      .post('/exams/get')
      .send({ id: 'EXM-00001' })
      .expect(201)
    expect(response.body.data.id).toBe('EXM-00001')
  })

  it('still signals the error in the body', async () => {
    const response = await request(app.getHttpServer())
      .post('/exams/get')
      .send({ id: 'EXM-99999' })
      .expect(201)
    expect(response.body.error).toBe('not found')
  })
})
