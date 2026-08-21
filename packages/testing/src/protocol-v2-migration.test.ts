import { describe, expect, it } from 'vitest'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import matter from 'gray-matter'
import { VaultRepository } from '@sciloom/core'
import { migrateProtocolV2, ProtocolService } from '@sciloom/protocol'

describe('Protocol-v2 migration', () => {
  it('migrates a legacy collection atomically and preserves unrelated candidates', async () => {
    const vault = new VaultRepository(await mkdtemp(join(tmpdir(), 'sciloom-v2-migration-')))
    const oldRoot = join('02_待处理区', '06_Protocol工作区', 'COLL-PILOT-PCR-001', 'protocol_COLL-PILOT-PCR-001.md')
    const stepGuid = '11111111-1111-4111-8111-111111111111'
    const oldStep = join('02_待处理区', '06_Protocol工作区', 'COLL-PILOT-PCR-001', 'steps', `001_${stepGuid}.md`)
    const formal = join('01_正式知识库', '01_实验方案库', '01_已确认方案', '方案_聚合酶链式反应_001.md')
    const relevantCandidate = join('02_待处理区', '01_待审核更新', '更新候选_旧PCR.md')
    const unrelatedCandidate = join('02_待处理区', '01_待审核更新', '更新候选_蛋白纯化.md')
    const run = join('02_待处理区', '06_Protocol工作区', '运行记录', 'RUN-OLD.md')
    const unboundGuid = '22222222-2222-4222-8222-222222222222'
    const unboundRoot = join('02_待处理区', '06_Protocol工作区', 'COLL-2026-56EEF6', 'protocol_COLL-2026-56EEF6.md')
    const unboundStep = join('02_待处理区', '06_Protocol工作区', 'COLL-2026-56EEF6', 'steps', `001_${unboundGuid}.md`)
    await vault.transaction([
      { path: formal, content: matter.stringify('# PCR\n', { 记录类型: '实验方案', 方案编号: 'BIO-001', 标题: 'PCR', 版本: '1.0' }), expectedHash: null },
      { path: oldRoot, content: matter.stringify('# PCR\n\n## 说明\n旧说明\n\n## 执行前准备\n准备\n\n## 材料\n材料\n', { 记录类型: 'Protocol集合', 模式版本: 1, 集合编号: 'COLL-PILOT-PCR-001', 标题: 'PCR', 版本: '0.1.0', 状态: '草稿', 创建日期: '2026-08-11', 最后更新: '2026-08-11', 来源列表: [] }), expectedHash: null },
      { path: oldStep, content: matter.stringify('## 操作\n\n扩增。\n', { 记录类型: 'Protocol步骤', 模式版本: 1, 步骤GUID: stepGuid, 前序步骤GUID: null, 顺序: 1, 状态: '草稿', 章节: '扩增', 组件: [{ 类型: '时间', 标签: '扩增', 数值: '30', 单位: 'min' }] }), expectedHash: null },
      { path: relevantCandidate, content: matter.stringify('# 旧发布候选\nCOLL-PILOT-PCR-001\n', { 记录类型: '更新候选', 候选编号: 'UPD-OLD-PCR', 状态: '待审核' }), expectedHash: null },
      { path: unrelatedCandidate, content: matter.stringify('# 蛋白纯化\n', { 记录类型: '更新候选', 候选编号: 'UPD-PROTEIN', 状态: '待审核' }), expectedHash: null },
      { path: run, content: '# 历史运行\n', expectedHash: null },
      { path: unboundRoot, content: matter.stringify('# 新方案\n\n## 执行前准备\n\n## 材料\n', { 记录类型: 'Protocol集合', 模式版本: 1, 集合编号: 'COLL-2026-56EEF6', 标题: 'RNA collection', 版本: '0.1.0', 状态: '草稿', 创建日期: '2026-08-11', 最后更新: '2026-08-11', 来源列表: [] }), expectedHash: null },
      { path: unboundStep, content: matter.stringify('## 操作\n', { 记录类型: 'Protocol步骤', 模式版本: 1, 步骤GUID: unboundGuid, 前序步骤GUID: null, 顺序: 1, 状态: '草稿', 章节: '步骤', 组件: [] }), expectedHash: null }
    ])

    await expect(migrateProtocolV2(vault)).resolves.toBe(2)
    const protocols = new ProtocolService(vault)
    const migrated = await protocols.get('PROT-PILOT-PCR-001')
    expect(migrated.steps).toHaveLength(1)
    expect(migrated.steps[0].步骤GUID).toBe(stepGuid)
    expect(migrated.steps[0].组件[0].组件GUID).toBeTruthy()
    expect((await vault.read(oldRoot))?.content).toContain('重定向目标')
    expect(await vault.read(join('99_归档', '旧目录兼容区', 'Protocol集合', 'COLL-PILOT-PCR-001', 'protocol_COLL-PILOT-PCR-001.md'))).not.toBeNull()
    expect(await vault.read(unrelatedCandidate)).not.toBeNull()
    expect(await vault.read(relevantCandidate)).toBeNull()
    expect(await vault.read(join('99_归档', '旧目录兼容区', 'Protocol旧发布候选', '更新候选_旧PCR.md'))).not.toBeNull()
    expect(await vault.read(join('99_归档', '旧目录兼容区', 'Protocol运行记录', 'RUN-OLD.md'))).not.toBeNull()
    expect((await protocols.get('PROT-2026-56EEF6')).正式状态).toBe('未发布')
    await expect(migrateProtocolV2(vault)).resolves.toBe(0)
  })
})
