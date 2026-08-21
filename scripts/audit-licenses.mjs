import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const root = fileURLToPath(new URL('..', import.meta.url))
const registry = join(root, 'docs', 'upstream-reuse.yaml')
const notices = join(root, 'THIRD_PARTY_NOTICES.md')
const errors = []
if (!existsSync(registry)) errors.push('缺少 docs/upstream-reuse.yaml')
if (!existsSync(notices)) errors.push('缺少 THIRD_PARTY_NOTICES.md')
if (existsSync(registry)) {
  const content = readFileSync(registry, 'utf8')
  for (const required of ['PASTA-ELN', 'SampleDB', 'LaminDB', 'MIT', 'Apache-2.0']) {
    if (!content.includes(required)) errors.push(`复用登记缺少：${required}`)
  }
}
if (errors.length) {
  console.error(errors.join('\n'))
  process.exit(1)
}
console.log('许可证登记通过')
