import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { measureNotification } from './measure'

// Mesmo contrato dos outros dois benchmarks: escreve o artefato versionado e
// imprime o mesmo conteúdo. O CI roda isto e compara com `git diff
// --exit-code` — por isso nenhum campo do relatório pode vir de relógio.
async function main(): Promise<void> {
  const report = await measureNotification()
  writeFileSync(join(__dirname, 'results.json'), `${JSON.stringify(report, null, 2)}\n`)
  console.log(JSON.stringify(report, null, 2))
}

void main()
