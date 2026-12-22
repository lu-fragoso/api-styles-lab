'use strict'

/** Fonte única das opções de transform. Consumida pelo vitest.config.ts e pelo
 *  tools/swc-register.cjs, para que teste e runtime não possam divergir. */
module.exports = {
  target: 'es2022',
  parser: { syntax: 'typescript', decorators: true },
  transform: { legacyDecorator: true, decoratorMetadata: true },
}
