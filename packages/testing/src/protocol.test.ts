import { describe, expect, it } from 'vitest'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { VaultRepository } from '@sciloom/core'
import { ProtocolService } from '@sciloom/protocol'

const service = async (): Promise<ProtocolService> => new ProtocolService(new VaultRepository(await mkdtemp(join(tmpdir(), 'sciloom-protocol-'))))

describe('Protocol-v2', () => {
  it('creates one draft model with free tags', async () => { const protocols = await service(); const detail = await protocols.create({ title: 'PCR', tags: ['克隆', 'PCR'] }); expect(detail.id).toMatch(/^PROT-/); expect(detail.标签).toEqual(['克隆', 'PCR']); expect(detail.正式状态).toBe('未发布') })
  it('keeps component keys and saves an atomic step set', async () => { const protocols = await service(); let detail = await protocols.create({ title: '编辑' }); detail = await protocols.insertStep(detail.id); const step = detail.steps[0]; const next = await protocols.saveDraft(detail.id, { root: { 标题: detail.标题, 标签: [], 总体备注: '备注', introduction: '', guidelines: '', materials: '' }, steps: [{ ...step, 章节: '混匀', 步骤备注: '记录批次', 组件: [{ 组件GUID: crypto.randomUUID(), 类型: '时间', 标签: '孵育', 数值: '10', 单位: 'min' }] }] }); expect(next.steps[0].组件[0].组件GUID).toBeTruthy(); expect(next.steps[0].步骤备注).toBe('记录批次') })
  it('persists reordered filenames and restores a deleted step in place', async () => {
    const protocols = await service()
    let detail = await protocols.create({ title: '步骤' })
    detail = await protocols.insertStep(detail.id)
    detail = await protocols.insertStep(detail.id)
    detail = await protocols.insertStep(detail.id)
    const [first, second, third] = detail.steps
    detail = await protocols.saveDraft(detail.id, { root: { 标题: detail.标题, 标签: [], 总体备注: '', introduction: '', guidelines: '', materials: '' }, steps: [{ ...first, 跳转到: second.步骤GUID }, second, third] })
    detail = await protocols.reorderSteps(detail.id, [third.步骤GUID, first.步骤GUID, second.步骤GUID])
    expect(detail.steps.map((step) => step.步骤GUID)).toEqual([third.步骤GUID, first.步骤GUID, second.步骤GUID])
    expect(detail.steps.map((step) => step.path.match(/steps[\\/](\d{3})_/)?.[1])).toEqual(['001', '002', '003'])
    const trashed = await protocols.trash({ scope: 'step', id: detail.id, stepGuid: second.步骤GUID })
    let active = await protocols.get(detail.id)
    expect(active.steps).toHaveLength(2)
    expect(active.steps.find((step) => step.步骤GUID === first.步骤GUID)?.跳转到).toBeUndefined()
    await protocols.restoreTrashItem(trashed.trashId)
    active = await protocols.get(detail.id)
    expect(active.steps.map((step) => step.步骤GUID)).toEqual([third.步骤GUID, first.步骤GUID, second.步骤GUID])
    expect(active.steps.find((step) => step.步骤GUID === first.步骤GUID)?.跳转到).toBe(second.步骤GUID)
  })
  it('updates first and subsequent official versions with a snapshot', async () => { const protocols = await service(); let detail = await protocols.create({ title: '发布' }); detail = await protocols.insertStep(detail.id); const first = await protocols.updateOfficial(detail.id); expect(first.方案编号).toMatch(/^BIO-/); expect(first.版本).toBe('1.0.0'); detail = await protocols.get(detail.id); const second = await protocols.updateOfficial(detail.id); expect(second.版本).toBe('1.0.1'); expect(await protocols.getConfirmed(first.id)).toMatchObject({ id: first.id, 版本: '1.0.1' }) })
  it('moves and restores a draft bundle', async () => { const protocols = await service(); const detail = await protocols.create({ title: '回收' }); const item = await protocols.trash({ scope: 'draft', id: detail.id }); await expect(protocols.get(detail.id)).rejects.toThrow(); await protocols.restoreTrashItem(item.trashId); expect((await protocols.get(detail.id)).标题).toBe('回收') })
  it('round-trips JSON branches with remapped stable GUIDs', async () => {
    const protocols = await service()
    let detail = await protocols.create({ title: '分支导入' })
    detail = await protocols.insertStep(detail.id)
    detail = await protocols.insertStep(detail.id)
    const [first, second] = detail.steps
    detail = await protocols.saveDraft(detail.id, { root: { 标题: detail.标题, 标签: ['分支'], 总体备注: '', introduction: '', guidelines: '', materials: '' }, steps: [{ ...first, Case: 'A法', 跳转到: second.步骤GUID }, second] })
    const imported = await protocols.importJson(await protocols.exportJson(detail.id))
    expect(imported.steps[0].步骤GUID).not.toBe(first.步骤GUID)
    expect(imported.steps[0].跳转到).toBe(imported.steps[1].步骤GUID)
  })
})
