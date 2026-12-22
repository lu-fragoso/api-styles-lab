'use strict'

/** Fonte única das opções de transform. Consumida pelo vitest.config.ts e pelo
 *  tools/swc-register.cjs, para que teste e runtime não possam divergir.
 *
 *  A anotação `@type` não é decoração: sem ela o TypeScript alarga
 *  `syntax: 'typescript'` para `string` e os dois consumidores rejeitam o
 *  objeto. O tsconfig.json inclui `tools/` com `checkJs` justamente para que
 *  um erro aqui apareça no `yarn build`, e não só no boot do container.
 *
 * @type {import('@swc/core').JscConfig}
 */
module.exports = {
  target: 'es2022',
  parser: { syntax: 'typescript', decorators: true },
  transform: { legacyDecorator: true, decoratorMetadata: true },
}
