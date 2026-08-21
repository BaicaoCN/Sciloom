import { describe, expect, it } from 'vitest'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import crypto from 'node:crypto'
import { V1WorkspaceService, VaultRepository, VaultConflictError } from '@sciloom/core'
import { TrashService } from '@sciloom/core'
import { v1RecordDefinitions, v1RecordSchemas, v1RecordTypes } from '@sciloom/schemas'

const service = async (): Promise<V1WorkspaceService> => {
  const root = await mkdtemp(join(tmpdir(), 'sciloom-v1-'))
  const repository = new VaultRepository(root)
  const result = new V1WorkspaceService(repository)
  await result.ensureStructure()
  return result
}

describe('SciLoom V1 workspace records', () => {
  it('creates a typed record under the V1 data root and lists it', async () => {
    const workspace = await service()
    const created = await workspace.createRecord('实验方案', { title: 'PCR 扩增', fields: { 标签: ['PCR'] }, body: '# 步骤' })
    expect(created.path.replace(/\\/g, '/')).toContain('60_SciLoom数据/01_实验方案/02_草稿')
    expect(created.record.方案编号).toBe('PROT-001')
    expect((await workspace.listRecords('实验方案'))).toEqual([expect.objectContaining({ id: 'PROT-001', title: 'PCR 扩增' })])
    expect((await workspace.getRecord('PROT-001')).body).toContain('# 步骤')
  })

  it('saves fields and body with a single expected-hash guarded transaction', async () => {
    const workspace = await service()
    const created = await workspace.createRecord('便笺', { title: '记录', body: '原始正文' })
    const saved = await workspace.saveSection({ recordType: '便笺', recordId: String(created.record.便笺编号), section: 'record', value: { record: { ...created.record, 标签: ['重点'] }, body: '更新正文' }, expectedHash: created.hash })
    expect(saved.record.标签).toEqual(['重点'])
    expect(saved.body).toContain('更新正文')
    expect(saved.hash).not.toBe(created.hash)
    const second = await workspace.saveSection({ recordType: '便笺', recordId: String(created.record.便笺编号), section: 'record', value: { record: saved.record, body: '再次更新' }, expectedHash: saved.hash })
    expect(second.body).toContain('再次更新')
    await expect(workspace.saveSection({ recordType: '便笺', recordId: String(created.record.便笺编号), section: 'record', value: { record: created.record, body: '冲突' }, expectedHash: created.hash })).rejects.toBeInstanceOf(VaultConflictError)
  })

  it('keeps an existing protocol step path stable across repeated bundle saves', async () => {
    const root = await mkdtemp(join(tmpdir(), 'sciloom-v1-protocol-save-'))
    const vault = new VaultRepository(root)
    const workspace = new V1WorkspaceService(vault)
    await workspace.ensureStructure()
    const { ProtocolV1Service } = await import('@sciloom/core')
    const protocols = new ProtocolV1Service(vault)
    const draft = await protocols.create('路径稳定方案')
    const step = { 记录类型: '实验方案步骤' as const, 模式版本: 1 as const, 步骤GUID: crypto.randomUUID(), 前序步骤GUID: null, 顺序: 1, 章节: '步骤一', 步骤备注: '', 组件: [], body: '第一次' }
    await protocols.saveDraft(draft.方案编号, { 标题: draft.标题, 标签: [], 摘要: '', body: '', steps: [step] })
    const saved = await protocols.saveDraft(draft.方案编号, { 标题: draft.标题, 标签: [], 摘要: '', body: '', steps: [{ ...step, body: '第二次' }] })
    expect(saved.steps[0]?.body).toContain('第二次')
  })

  it('keeps identity fields protected and reads the YAML number ledger', async () => {
    const workspace = await service()
    const first = await workspace.createRecord('实验记录', { title: '第一条', fields: { 实验编号: 'EXP-999999-99', 记录类型: '系统审计', 标签: ['测试'] } })
    const second = await workspace.createRecord('实验记录', { title: '第二条' })
    expect(first.record.实验编号).toMatch(/^EXP-\d{6}-01$/)
    expect(second.record.实验编号).toMatch(/^EXP-\d{6}-02$/)
    expect(first.record.记录类型).toBe('实验记录')
    const saved = await workspace.saveSection({ recordType: '实验记录', recordId: String(first.record.实验编号), section: 'record', value: { record: { ...first.record, 记录类型: '系统审计', 模式版本: 99, 版本: '99.0.0', 标签: ['已保护'] }, body: first.body }, expectedHash: first.hash })
    expect(saved.record.记录类型).toBe('实验记录')
    expect(saved.record.模式版本).toBe(1)
    expect(saved.record.版本).not.toBe('99.0.0')
  })

  it('derives workbench metrics from persisted records', async () => {
    const workspace = await service()
    await workspace.createRecord('实验计划', { title: '待执行' })
    await workspace.createRecord('文献条目', { title: '待读', fields: { 状态: '未读' } })
    const metrics = await workspace.metrics()
    expect(metrics.unfinishedExperiments).toBe(1)
    expect(metrics.unreadLiterature).toBe(1)
    expect(metrics.totalRecords).toBeGreaterThanOrEqual(3)
  })

  it('validates V1 identity fields and round-trips unknown YAML fields', async () => {
    const workspace = await service()
    const created = await workspace.createRecord('便笺', { title: 'Codec', fields: { 自定义字段: '保留' }, body: '正文' })
    expect(created.record.记录类型).toBe('便笺')
    expect(created.record.模式版本).toBe(1)
    expect(created.record.自定义字段).toBe('保留')
    const saved = await workspace.saveSection({ recordType: '便笺', recordId: String(created.record.便笺编号), section: 'record', value: { record: { ...created.record, 记录类型: '系统审计', 模式版本: 99 }, body: created.body }, expectedHash: created.hash })
    expect(saved.record.记录类型).toBe('便笺')
    expect(saved.record.模式版本).toBe(1)
  })

  it('registers a validating schema and codec for every V1 record type', () => {
    for (const recordType of v1RecordTypes) {
      const definition = v1RecordDefinitions[recordType]
      const prefix = 'prefix' in definition.idPolicy && definition.idPolicy.prefix ? definition.idPolicy.prefix : recordType
      const id = recordType === '配制记录' ? 'PREP-260814-01' : `${prefix}-001`
      const fixture: Record<string, unknown> = { 记录类型: recordType, 模式版本: 1, [v1RecordSchemas[recordType].idField]: id }
      if (recordType === '通用试剂') Object.assign(fixture, { 名称: '测试试剂', 用途: '', 标签: [], 配方与组分: '', 附件: [] })
      if (recordType === '商品试剂') Object.assign(fixture, { 名称: '测试商品', 厂家: '厂家', 货号: '货号', 批号: '批号', 对应试剂: ['[[REA-001]]'], 状态: '可用', 位置: '', 有效期: '', 附件: [] })
      if (recordType === '配制记录') Object.assign(fixture, { 名称: '测试配制', 对应试剂: ['[[REA-001]]'], 日期: '2026-08-14', 体积: 1, 体积单位: 'mL', 位置: '', 有效期: '', 状态: '可用', 配方快照: '', 配方快照哈希: '', 附件: [], 备注: '' })
      const parsed = definition.schema.parse(fixture)
      expect(parsed.记录类型).toBe(recordType)
      expect(definition.codec).toBeDefined()
    }
  })

  it('uses registered ID policies and never reuses a deleted number', async () => {
    const workspace = await service()
    const first = await workspace.createRecord('文献条目', { title: '第一篇' })
    const second = await workspace.createRecord('文献条目', { title: '第二篇' })
    expect(first.record.文献编号).toMatch(/^REF-\d{4}-0001$/)
    expect(second.record.文献编号).toMatch(/^REF-\d{4}-0002$/)

    const vault = (workspace as unknown as { vault: VaultRepository }).vault
    const trash = new TrashService(vault)
    await trash.moveToTrash({ trashId: 'TRASH-REF-0001', originalPath: first.path, recordType: '文献条目', recordId: String(first.record.文献编号), originalHash: first.hash, relations: [] })
    const third = await workspace.createRecord('文献条目', { title: '第三篇' })
    expect(third.record.文献编号).toMatch(/^REF-\d{4}-0003$/)
  })

  it('excludes system and trash markdown from active records', async () => {
    const workspace = await service()
    const created = await workspace.createRecord('便笺', { title: '活动记录' })
    const vault = (workspace as unknown as { vault: VaultRepository }).vault
    await vault.transaction([
      { path: '60_SciLoom数据/09_系统与审计/回收站/TRASH-TEST.md', content: '---\n记录类型: 便笺\n模式版本: 1\n便笺编号: NOTE-999\n标题: 已删除\n---\n', expectedHash: null },
      { path: '60_SciLoom数据/09_系统与审计/数据质量/质量.md', content: '---\n记录类型: 系统审计\n模式版本: 1\n审计编号: AUD-001\n标题: 审计\n---\n', expectedHash: null }
    ])
    expect((await workspace.listRecords('便笺')).map((row) => row.id)).toEqual([String(created.record.便笺编号)])
    await expect(workspace.getRecord('60_SciLoom数据/09_系统与审计/回收站/TRASH-TEST.md')).rejects.toThrow('活动业务目录')
  })

  it('rejects moving an already trashed path into the trash again', async () => {
    const workspace = await service()
    const vault = (workspace as unknown as { vault: VaultRepository }).vault
    await expect(new TrashService(vault).moveToTrash({ trashId: 'TRASH-NESTED', originalPath: '60_SciLoom数据/09_系统与审计/回收站/TRASH-OLD.md', recordType: '便笺', recordId: 'NOTE-001', originalHash: 'a'.repeat(64), relations: [] })).rejects.toThrow('活动业务目录')
  })

  it('rejects protected identity values and enforces the daily experiment limit', async () => {
    const workspace = await service()
    const definition = v1RecordDefinitions.实验记录
    expect(() => definition.schema.parse({ 记录类型: '系统审计', 模式版本: 1, 实验编号: 'EXP-1' })).toThrow()
    expect(() => definition.schema.parse({ 记录类型: '实验记录', 模式版本: 2, 实验编号: 'EXP-1' })).toThrow()
    for (let index = 0; index < 9; index += 1) await workspace.createRecord('实验记录', { title: `实验-${index + 1}` })
    await expect(workspace.createRecord('实验记录', { title: '第十条' })).rejects.toThrow('达到上限')
  })

  it('blocks generic saves for official and historical protocol files', async () => {
    const root = await mkdtemp(join(tmpdir(), 'sciloom-v1-immutable-'))
    const vault = new VaultRepository(root)
    const workspace = new V1WorkspaceService(vault)
    await workspace.ensureStructure()
    const officialPath = '60_SciLoom数据/01_实验方案/01_正式版本/方案_PROT-001-v1.0.0_测试.md'
    const historyPath = '60_SciLoom数据/01_实验方案/03_历史版本/方案_PROT-001-v1.0.0_测试.md'
    const content = '---\n记录类型: 实验方案\n模式版本: 1\n方案编号: PROT-001\n标题: 测试\n状态: 正式\n---\n正文'
    await vault.transaction([
      { path: officialPath, content, expectedHash: null },
      { path: historyPath, content, expectedHash: null }
    ])
    const detail = await workspace.getRecord(officialPath)
    await expect(workspace.saveSection({ recordType: '实验方案', recordId: 'PROT-001', section: 'record', value: { record: detail.record, body: '修改' }, expectedHash: detail.hash })).rejects.toThrow('重复或存在多个版本')

    const officialOnlyPath = '60_SciLoom数据/01_实验方案/01_正式版本/方案_PROT-002-v1.0.0_单一.md'
    const historyOnlyPath = '60_SciLoom数据/01_实验方案/03_历史版本/方案_PROT-003-v1.0.0_单一.md'
    const officialOnlyContent = (id: string) => `---\n记录类型: 实验方案\n模式版本: 1\n方案编号: ${id}\n标题: 单一\n状态: 标准\n---\n正文`
    await vault.transaction([
      { path: officialOnlyPath, content: officialOnlyContent('PROT-002'), expectedHash: null },
      { path: historyOnlyPath, content: officialOnlyContent('PROT-003'), expectedHash: null },
      { path: '60_SciLoom数据/04_试剂/03_配方/配方_REC-001-v1.0.0_单一.md', content: '---\n记录类型: 实验配方\n模式版本: 1\n配方编号: REC-001\n配方版本编号: REC-001-v1.0.0\n名称: 单一\n版本: 1.0.0\n状态: 正式\n---\n正文', expectedHash: null }
    ])
    for (const [recordType, recordId, path] of [['实验方案', 'PROT-002', officialOnlyPath], ['实验方案', 'PROT-003', historyOnlyPath], ['实验配方', 'REC-001-v1.0.0', '60_SciLoom数据/04_试剂/03_配方/配方_REC-001-v1.0.0_单一.md']] as const) {
      const formal = await workspace.getRecord(path)
      await expect(workspace.saveSection({ recordType, recordId, section: 'record', value: { record: formal.record, body: '修改' }, expectedHash: formal.hash })).rejects.toThrow(/只读|版本服务/)
    }

    const draftPath = '60_SciLoom数据/01_实验方案/02_草稿/DRAFT-001.md'
    const draftContent = '---\n记录类型: 实验方案\n模式版本: 1\n方案编号: DRAFT-001\n标题: 草稿\n状态: 草稿\n正式状态: 未发布\n---\n正文'
    await vault.transaction([{ path: draftPath, content: draftContent, expectedHash: null }])
    const draft = await workspace.getRecord(draftPath)
    await expect(workspace.saveSection({ recordType: '实验方案', recordId: 'DRAFT-001', section: 'record', value: { record: { ...draft.record, 状态: '标准' }, body: draft.body }, expectedHash: draft.hash })).rejects.toThrow('仅允许草稿状态')
  })
})
