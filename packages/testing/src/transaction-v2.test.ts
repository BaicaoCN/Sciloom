import { describe, expect, it } from 'vitest'
import { mkdtemp, readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { VaultRepository, hashBytes } from '@sciloom/core'

describe('Vault transaction V2 operations', () => {
  it('writes, copies, moves, deletes and creates directories atomically', async () => {
    const root = await mkdtemp(join(tmpdir(), 'sciloom-transaction-v2-'))
    const vault = new VaultRepository(root)
    await vault.transaction([
      { kind: 'mkdir', target: '60_SciLoom数据/附件' },
      { kind: 'writeText', target: '60_SciLoom数据/source.md', content: 'source', expectedHash: null }
    ])
    const source = await vault.readRaw('60_SciLoom数据/source.md')
    expect(source).not.toBeNull()
    await vault.transaction([
      { kind: 'copyFile', sourcePath: '60_SciLoom数据/source.md', target: '60_SciLoom数据/附件/copied.md', expectedSourceHash: source!.hash, expectedHash: null },
      { kind: 'moveFile', sourcePath: '60_SciLoom数据/source.md', targetPath: '60_SciLoom数据/moved.md', expectedHash: source!.hash, targetExpectedHash: null }
    ])
    expect(await vault.read('60_SciLoom数据/source.md')).toBeNull()
    expect((await vault.read('60_SciLoom数据/moved.md'))?.content).toBe('source')
    await vault.transaction([{ kind: 'deleteFile', target: '60_SciLoom数据/附件/copied.md', expectedHash: hashBytes(Buffer.from('source')) }])
    await expect(stat(join(root, '60_SciLoom数据/附件/copied.md'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(root, '60_SciLoom数据/moved.md'), 'utf8')).toBe('source')
  })

  it('supports the V2 operation shape with target/source names', async () => {
    const root = await mkdtemp(join(tmpdir(), 'sciloom-transaction-v2-shape-'))
    const vault = new VaultRepository(root)
    await vault.transaction([{ kind: 'writeText', target: '60_SciLoom数据/a.md', content: 'a', expectedHash: null }])
    const source = await vault.readRaw('60_SciLoom数据/a.md')
    await vault.transaction([{ kind: 'moveFile', source: '60_SciLoom数据/a.md', target: '60_SciLoom数据/b.md', expectedHash: source!.hash, targetExpectedHash: null }])
    expect(await vault.read('60_SciLoom数据/a.md')).toBeNull()
    expect((await vault.read('60_SciLoom数据/b.md'))?.content).toBe('a')
  })
})
