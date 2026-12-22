import { describe, expect, it } from 'vitest'
import { ferramentalOk } from '@shared/ferramental'

describe('ferramental', () => {
  it('executa testes com suporte a TypeScript', () => {
    const soma = (a: number, b: number): number => a + b
    expect(soma(2, 3)).toBe(5)
  })

  it('resolve o alias @shared/* no Vitest', () => {
    expect(ferramentalOk()).toBe(true)
  })
})
