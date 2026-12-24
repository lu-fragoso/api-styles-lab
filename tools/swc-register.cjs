'use strict'

// Require hook que transpila .ts via @swc/core diretamente — mesma biblioteca
// que o vitest.config.ts usa por trás do unplugin-swc. As opções de
// parser/transform vêm de ./swc-options.cjs, fonte única compartilhada com o
// vitest.config.ts, para que teste e runtime não possam divergir por alguém
// editar um lado e esquecer o outro.
//
// `require.extensions` e oficialmente deprecado no Node, e fica. Nao e
// ferramenta de desenvolvimento: ESTE e o runtime do repositorio. Os SETE
// servicos do docker-compose sobem por aqui (CMD do Dockerfile e todos os
// scripts start:*), e os TRES benchmarks do CI tambem (payload, roundtrips,
// notification). O repo roda
// TypeScript sem passo de build de proposito — quem clona le o mesmo arquivo
// que executa — e a contrapartida e depender de uma API deprecada, mitigada
// por fixar o Node 24 (onde ela funciona) no CI, no Dockerfile e no README.
//
// @swc-node/register foi tentado primeiro e descartado: sua versão publicada
// trava com `TypeError: Cannot read properties of undefined (reading 'Js')`
// porque lê tsconfig.json através do objeto `ts` do pacote `typescript`
// instalado neste projeto (7.1.2), e seu peerDependencies declara suporte
// apenas a `typescript >= 4.3 < 7` — a forma dos enums (`ts.Extension`,
// `ts.ModuleKind`, etc.) mudou e a API que ele espera não existe mais. Este
// hook evita o problema por não depender do pacote `typescript` em nenhum
// momento: ele passa as opções do swc diretamente, do jeito que o
// vitest.config.ts já faz.
const { readFileSync } = require('node:fs')
const swc = require('@swc/core')
const jsc = require('./swc-options.cjs')

/** @type {import('@swc/core').Options} */
const SWC_OPTIONS = {
  jsc,
  // commonjs (não es6 como no vitest.config.ts) porque aqui o consumidor é o
  // require() nativo do Node, não um bundler — essa é a única diferença em
  // relação às opções do vitest, e não afeta a emissão de decorator metadata.
  module: { type: 'commonjs' },
  // consumido via `--enable-source-maps` nos scripts start:rest:* (node
  // registra o source-map support nativo quando essa flag está ligada).
  sourceMaps: 'inline',
}

require.extensions['.ts'] = function compileTypescript(module, filename) {
  const source = readFileSync(filename, 'utf8')
  const { code } = swc.transformSync(source, { ...SWC_OPTIONS, filename })
  // `_compile` é API interna do Node e não existe no tipo `Module` do
  // @types/node, mas é o que todo require hook usa para entregar o código já
  // transpilado ao require() nativo. O cast declara isso em vez de escondê-lo.
  const internal = /** @type {{ _compile(code: string, filename: string): unknown }} */ (
    /** @type {unknown} */ (module)
  )
  internal._compile(code, filename)
}
