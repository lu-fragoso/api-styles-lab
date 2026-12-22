import { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AppModule } from './app.module'

describe('REST level 0 - single endpoint, no convention', () => {
  let app: INestApplication

  beforeEach(async () => {
    const testingModule = await Test.createTestingModule({ imports: [AppModule] }).compile()
    app = testingModule.createNestApplication()
    await app.init()
  })

  afterEach(async () => {
    await app.close()
  })

  it('exposes everything through a single POST endpoint', async () => {
    const response = await request(app.getHttpServer())
      .post('/api')
      .send({ action: 'listExams' })
      .expect(201)
    expect(response.body.data).toHaveLength(200)
  })

  it('uses the body to pick the operation, not the URL', async () => {
    const response = await request(app.getHttpServer())
      .post('/api')
      .send({ action: 'getExam', id: 'EXM-00001' })
      .expect(201)
    expect(response.body.data.id).toBe('EXM-00001')
  })

  it('signals the error in the body with status 201 - the level 0 hallmark', async () => {
    const response = await request(app.getHttpServer())
      .post('/api')
      .send({ action: 'getExam', id: 'EXM-99999' })
      .expect(201)
    expect(response.body.error).toBe('not found')
  })
})
