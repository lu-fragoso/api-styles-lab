import { resolve } from 'node:path'
import swc from 'unplugin-swc'
import { defineConfig } from 'vitest/config'
// fonte única das opções de parser/transform do swc, compartilhada com
// tools/swc-register.cjs — ver aquele arquivo para o porquê.
import jsc from './tools/swc-options.cjs'

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['**/*.spec.ts'],
  },
  resolve: {
    alias: {
      '@shared': resolve(__dirname, 'shared'),
    },
  },
  plugins: [
    swc.vite({
      module: { type: 'es6' },
      jsc,
    }),
  ],
})
