import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { measureRoundtrips } from './measure'

// Mesmo contrato do `benchmark/payload/run.ts`: escreve o artefato versionado
// e imprime o mesmo conteúdo. A única diferença é o `await` — esta medição
// sobe três servidores HTTP em processo e conta requisições de verdade.
async function main(): Promise<void> {
  const report = await measureRoundtrips()
  writeFileSync(join(__dirname, 'results.json'), `${JSON.stringify(report, null, 2)}\n`)
  console.log(JSON.stringify(report, null, 2))
}

void main()
