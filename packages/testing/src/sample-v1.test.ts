import { describe, expect, it } from 'vitest'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AttachmentService, InventoryService, V1WorkspaceService, VaultRepository } from '@sciloom/core'

describe('sample V1 domain', () => {
  it('imports the fixed sample CSV and reports duplicate rows', async () => {
    const root = await mkdtemp(join(tmpdir(), 'sciloom-sample-csv-'))
    const vault = new VaultRepository(root)
    const workspace = new V1WorkspaceService(vault)
    await workspace.ensureStructure()
    const inventory = new InventoryService(workspace)
    const report = await inventory.importSamplesCsv('样品类型,名称,状态,位置,标签\n质粒,pA,可用,A1,"克隆,常用"\n质粒,pA,可用,A2,重复')
    expect(report).toMatchObject({ total: 2, created: 0, skipped: 2 })
    expect(report.rows[1].reason).toContain('重复组全部跳过')
    expect(inventory.sampleCsvTemplate()).toContain('样品类型,名称')
  })

  it('stores preparation event attachments under the sample and keeps the event GUID', async () => {
    const root = await mkdtemp(join(tmpdir(), 'sciloom-sample-event-'))
    const source = join(root, 'prep.txt')
    await writeFile(source, 'prepared', 'utf8')
    const vault = new VaultRepository(root)
    const workspace = new V1WorkspaceService(vault)
    await workspace.ensureStructure()
    const sample = await new InventoryService(workspace).createSample({ type: '菌株', name: 'strain-A' })
    const eventGuid = '11111111-1111-4111-8111-111111111111'
    const withEvent = await workspace.saveSection({ recordType: '菌株', recordId: 'STR-001', section: 'record', value: { record: { ...sample.record, 制备事件: [{ 事件GUID: eventGuid, 日期: '2026-08-14', 方法: '转化', 附件: [] }] }, body: sample.body }, expectedHash: sample.hash })
    const service = new AttachmentService(vault, workspace)
    const imported = await service.importMany({ sourceTokens: [service.issueSourceToken(source)], target: { owner: 'samplePreparationEvent', recordType: '菌株', recordId: 'STR-001', eventGuid }, expectedHash: withEvent.hash })
    expect(imported.attachments[0].path).toContain('03_样品/附件/STR-001')
    expect((imported.envelope.record.制备事件 as Array<Record<string, unknown>>)[0].附件).toEqual(expect.arrayContaining([expect.objectContaining({ 用途: 'preparation', 路径: imported.attachments[0].path })]))
    expect((await service.listForRecord('菌株', 'STR-001'))[0].eventGuid).toBe(eventGuid)
  })

  it('keeps CSV fields specific to the selected sample type', async () => {
    const root = await mkdtemp(join(tmpdir(), 'sciloom-sample-csv-fields-'))
    const vault = new VaultRepository(root)
    const workspace = new V1WorkspaceService(vault)
    await workspace.ensureStructure()
    const report = await new InventoryService(workspace).importSamplesCsv('样品类型,名称,抗性,核酸序列,蛋白序列,物种\n蛋白,albumin,,ATGC,MAAA,哺乳动物')
    expect(report.created).toBe(1)
    const detail = await workspace.getRecord(report.rows[0].id!)
    expect(detail.record.蛋白序列).toBe('MAAA')
    expect(detail.record.物种).toBeUndefined()
    expect(detail.record.核酸序列).toBeUndefined()
    expect(detail.record.抗性).toBeUndefined()
  })

  it('accepts quoted multiline CSV rows and rejects invalid numeric fields without creating a record', async () => {
    const root = await mkdtemp(join(tmpdir(), 'sciloom-sample-csv-validation-'))
    const vault = new VaultRepository(root)
    const workspace = new V1WorkspaceService(vault)
    await workspace.ensureStructure()
    const inventory = new InventoryService(workspace)
    const report = await inventory.importSamplesCsv('样品类型,名称,长度,正文\n蛋白,good,12,"第一行\n第二行"\n蛋白,bad,abc,"保留错误"')
    expect(report.created).toBe(1)
    expect(report.skipped).toBe(1)
    expect(report.rows.find((row) => row.status === 'skipped')?.reason).toContain('长度必须为非负数字')
    const created = await workspace.getRecord(report.rows.find((row) => row.status === 'created')!.id!)
    expect(created.record.长度).toBe(12)
    expect(created.body).toContain('第一行\n第二行')
  })

  it('reports malformed quoting and extra columns before creating rows', async () => {
    const root = await mkdtemp(join(tmpdir(), 'sciloom-sample-csv-parse-errors-'))
    const vault = new VaultRepository(root)
    const workspace = new V1WorkspaceService(vault)
    await workspace.ensureStructure()
    const inventory = new InventoryService(workspace)
    const report = await inventory.importSamplesCsv('样品类型,名称\n质粒,"未闭合\n质粒,多余列,额外')
    expect(report.created).toBe(0)
    expect(report.skipped).toBeGreaterThan(0)
    expect(report.rows.some((row) => row.field === 'CSV' || row.field === '表头')).toBe(true)
  })

  it('promotes event attachments when a preparation event is removed', async () => {
    const root = await mkdtemp(join(tmpdir(), 'sciloom-sample-event-remove-'))
    const source = join(root, 'event.txt')
    await writeFile(source, 'event attachment', 'utf8')
    const vault = new VaultRepository(root)
    const workspace = new V1WorkspaceService(vault)
    await workspace.ensureStructure()
    const sample = await new InventoryService(workspace).createSample({ type: '菌株', name: 'event-strain' })
    const eventGuid = '22222222-2222-4222-8222-222222222222'
    const withEvent = await workspace.saveSection({ recordType: '菌株', recordId: 'STR-001', section: 'record', value: { record: { ...sample.record, 制备事件: [{ 事件GUID: eventGuid, 日期: '2026-08-14', 方法: '培养', 附件: [] }] }, body: sample.body }, expectedHash: sample.hash })
    const service = new AttachmentService(vault, workspace)
    const imported = await service.importMany({ sourceTokens: [service.issueSourceToken(source)], target: { owner: 'samplePreparationEvent', recordType: '菌株', recordId: 'STR-001', eventGuid }, expectedHash: withEvent.hash })
    const removed = await service.removePreparationEvent('菌株', 'STR-001', eventGuid, imported.envelope.hash)
    expect(removed.record.制备事件).toEqual([])
    expect(removed.record.附件).toEqual(expect.arrayContaining([expect.objectContaining({ 路径: imported.attachments[0].path, 用途: 'general' })]))
    expect((await service.listForRecord('菌株', 'STR-001'))[0].eventGuids).toEqual([])
  })

  it('removes known fields from another sample type while preserving extension fields', async () => {
    const root = await mkdtemp(join(tmpdir(), 'sciloom-sample-save-fields-'))
    const vault = new VaultRepository(root)
    const workspace = new V1WorkspaceService(vault)
    await workspace.ensureStructure()
    const sample = await new InventoryService(workspace).createSample({ type: '蛋白', name: 'typed-protein', fields: { 蛋白序列: 'MAAA' } })
    const saved = await workspace.saveSection({ recordType: '蛋白', recordId: 'PRO-001', section: 'record', value: { record: { ...sample.record, 核酸序列: 'ATGC', 自定义扩展: '保留' }, body: sample.body }, expectedHash: sample.hash })
    expect(saved.record.蛋白序列).toBe('MAAA')
    expect(saved.record.核酸序列).toBeUndefined()
    expect(saved.record.自定义扩展).toBe('保留')
  })

  it('rejects sample attachment references outside the sample-owned directory', async () => {
    const root = await mkdtemp(join(tmpdir(), 'sciloom-sample-attachment-path-'))
    const vault = new VaultRepository(root)
    const workspace = new V1WorkspaceService(vault)
    await workspace.ensureStructure()
    const sample = await new InventoryService(workspace).createSample({ type: '质粒', name: 'path-guard' })
    await expect(workspace.saveSection({ recordType: '质粒', recordId: 'PLS-001', section: 'record', value: { record: { ...sample.record, 附件: [{ 路径: '60_SciLoom数据/02_实验/附件/EXP-1/file.bin', 用途: 'general' }] }, body: sample.body }, expectedHash: sample.hash })).rejects.toThrow('样品附件路径')
  })
})
