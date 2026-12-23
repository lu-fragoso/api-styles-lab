import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { measurePayloads } from './measure'

const report = measurePayloads()
writeFileSync(join(__dirname, 'results.json'), `${JSON.stringify(report, null, 2)}\n`)
console.log(JSON.stringify(report, null, 2))
