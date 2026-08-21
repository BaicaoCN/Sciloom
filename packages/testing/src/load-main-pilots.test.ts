import { describe, expect, it } from 'vitest'
import { resolve } from 'node:path'
import { hashText, VaultRepository } from '@sciloom/core'
import { ProtocolService, pilotMigrationSpecs } from '@sciloom/protocol'

const enabled = process.env.RESEARCH_WORKBENCH_LOAD_MAIN_PILOTS === '1'

describe.skipIf(!enabled)('主库 PCR 与 Gibson 试点装载', () => {
  it('保留来源文件并装载两个草稿 Bundle', async () => {
    const vault = new VaultRepository(resolve(process.cwd(), '..'))
    const selected = pilotMigrationSpecs.filter((spec) => spec.id === 'PCR' || spec.id === 'GIBSON')
    const sourcePaths = selected.flatMap((spec) => [spec.sourceProtocol, ...spec.sourceModulePaths])
    const before = new Map(await Promise.all(sourcePaths.map(async (path) => {
      const file = await vault.read(path)
      if (!file) throw new Error(`来源缺失：${path}`)
      return [path, hashText(file.content)] as const
    })))
    const service = new ProtocolService(vault)
    const results = await Promise.all([service.loadPilot('PCR'), service.loadPilot('GIBSON')])
    expect(results).toEqual(expect.arrayContaining([
      expect.objectContaining({ bundleId: 'COLL-PILOT-PCR-001', stepCount: 18 }),
      expect.objectContaining({ bundleId: 'COLL-PILOT-GIBSON-001', stepCount: 19 })
    ]))
    for (const [path, hash] of before) {
      const after = await vault.read(path)
      expect(after && hashText(after.content)).toBe(hash)
    }
  })
})
