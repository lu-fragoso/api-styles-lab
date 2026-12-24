import { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExamEvent } from '@shared/events/exam-events'
import { ExamEventEmitter } from '@shared/events/exam-events'
import { AppModule } from './app.module'

// Arquivo separado de `exams.controller.spec.ts` de propósito: aquele spec
// descreve a resposta HTTP do nível 3 e não muda nem nos imports, o que torna
// "nenhum teste existente foi alterado" uma propriedade verificável no diff em
// vez de uma afirmação. O que se testa aqui é a outra saída do mesmo endpoint
// — o evento —, e ela tem a sua própria montagem.
describe('REST level 3 - status transitions emit exam events', () => {
  let app: INestApplication
  let events: ExamEventEmitter
  let received: ExamEvent[]

  beforeEach(async () => {
    const testingModule = await Test.createTestingModule({ imports: [AppModule] }).compile()
    app = testingModule.createNestApplication()
    await app.init()

    // O emissor vem do container — é o MESMO objeto que o controller recebeu
    // por injeção. Um `new ExamEventEmitter()` construído aqui ficaria
    // eternamente com zero eventos, e todos os testes negativos deste arquivo
    // passariam por acidente. O primeiro teste é o que protege os outros:
    // se este `get` devolvesse outra instância, ele ficaria vermelho.
    events = testingModule.get(ExamEventEmitter)
    received = []
    events.subscribe((event) => received.push(event))
  })

  afterEach(async () => {
    await app.close()
  })

  it('emits exactly one event, carrying the status the exam came from', async () => {
    await request(app.getHttpServer())
      .patch('/exams/EXM-00001/status')
      .send({ status: 'collected' })
      .expect(200)

    // Igualdade com o objeto inteiro, e não `toHaveLength(1)`: contar eventos
    // deixaria passar um `from` igual ao `to` — a forma de errar que parece
    // plausível, porque o repositório já gravou o estado novo quando o evento
    // é montado.
    expect(received).toEqual([
      {
        type: 'exam.status_changed',
        examId: 'EXM-00001',
        from: 'requested',
        to: 'collected',
        sequence: 1,
      },
    ])
  })

  it('emits each step of a two-step walk with the right from, to and sequence', async () => {
    await request(app.getHttpServer())
      .patch('/exams/EXM-00001/status')
      .send({ status: 'collected' })
      .expect(200)

    await request(app.getHttpServer())
      .patch('/exams/EXM-00001/status')
      .send({ status: 'in_analysis' })
      .expect(200)

    // O `from` do segundo evento é o `to` do primeiro, e a sequência anda
    // entre requisições: é assim que um cliente que reconectou descobre o que
    // perdeu.
    expect(received).toEqual([
      {
        type: 'exam.status_changed',
        examId: 'EXM-00001',
        from: 'requested',
        to: 'collected',
        sequence: 1,
      },
      {
        type: 'exam.status_changed',
        examId: 'EXM-00001',
        from: 'collected',
        to: 'in_analysis',
        sequence: 2,
      },
    ])
  })

  // O teste que importa. Um evento emitido para uma transição que o endpoint
  // vai recusar é pior que evento nenhum: o assinante não tem como desfazer o
  // que já ouviu, e o estado que ele anunciou nunca existiu.
  it('emits nothing when the endpoint rejects an illegal transition with 400', async () => {
    await request(app.getHttpServer())
      .patch('/exams/EXM-00001/status')
      .send({ status: 'completed' })
      .expect(400)

    expect(received).toEqual([])
  })

  it('emits nothing when the exam is completed and accepts no further transition', async () => {
    await request(app.getHttpServer())
      .patch('/exams/EXM-00004/status')
      .send({ status: 'collected' })
      .expect(400)

    expect(received).toEqual([])
  })

  it('emits nothing when the requested status is not a status at all', async () => {
    await request(app.getHttpServer())
      .patch('/exams/EXM-00001/status')
      .send({ status: 'bogus' })
      .expect(400)

    expect(received).toEqual([])
  })

  it('emits nothing when the exam does not exist', async () => {
    await request(app.getHttpServer())
      .patch('/exams/EXM-99999/status')
      .send({ status: 'collected' })
      .expect(404)

    expect(received).toEqual([])
  })

  it('emits nothing when an exam is merely read', async () => {
    await request(app.getHttpServer()).get('/exams/EXM-00001').expect(200)
    await request(app.getHttpServer()).get('/exams').expect(200)

    expect(received).toEqual([])
  })

  it('keeps the event out of the HTTP response body', async () => {
    const response = await request(app.getHttpServer())
      .patch('/exams/EXM-00001/status')
      .send({ status: 'collected' })
      .expect(200)

    // O corpo continua sendo o recurso HATEOAS e nada além dele. O conjunto
    // de chaves é a asserção, e não `not.toHaveProperty('sequence')`: qualquer
    // campo do evento que vazasse para a resposta fica vermelho aqui, não só
    // os três que alguém lembrou de listar.
    expect(Object.keys(response.body).sort()).toEqual([
      '_links',
      'completedAt',
      'id',
      'patientId',
      'requestedAt',
      'requesterCrm',
      'result',
      'status',
      'type',
    ])
    expect(response.body.status).toBe('collected')
    expect(received).toHaveLength(1)
  })

  it('still returns 200 when a subscriber throws, and does not swallow the failure', async () => {
    const reported = vi.spyOn(console, 'error').mockImplementation(() => {})

    try {
      // O quebrado vem ANTES do próximo inscrito: se viesse depois, o outro já
      // teria recebido e o teste passaria mesmo com a exceção interrompendo a
      // entrega.
      events.subscribe(() => {
        throw new Error('subscriber is broken')
      })
      const afterTheBrokenOne: ExamEvent[] = []
      events.subscribe((event) => afterTheBrokenOne.push(event))

      const response = await request(app.getHttpServer())
        .patch('/exams/EXM-00001/status')
        .send({ status: 'collected' })
        .expect(200)

      // A transição foi aceita, gravada e respondida: um assinante quebrado
      // não pode transformar uma operação bem-sucedida em erro para o cliente.
      expect(response.body.status).toBe('collected')
      expect(afterTheBrokenOne).toHaveLength(1)

      // E a falha não some. O módulo registra o emissor sem tratador próprio,
      // então o default (`console.error`) é quem a reporta — se alguém
      // registrasse `new ExamEventEmitter(() => {})` para calar o log de
      // teste, este assert fica vermelho.
      expect(reported).toHaveBeenCalledTimes(1)
      expect((reported.mock.calls[0][1] as Error).message).toBe('subscriber is broken')
    } finally {
      reported.mockRestore()
    }
  })
})
