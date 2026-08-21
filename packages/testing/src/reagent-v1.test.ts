import { describe, expect, it } from 'vitest'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ReagentService, V1WorkspaceService, VaultRepository } from '@sciloom/core'

const setup = async (): Promise<{ service: ReagentService; workspace: V1WorkspaceService }> => {
  const root = await mkdtemp(join(tmpdir(), 'sciloom-reagent-v1-'))
  const vault = new VaultRepository(root)
  const workspace = new V1WorkspaceService(vault)
  await workspace.ensureStructure()
  return { service: new ReagentService(workspace, vault), workspace }
}

describe('reagent V1 domain', () => {
  it('creates a REA category without a status and enforces normalized names', async () => {
    const { service } = await setup()
    const created = await service.create({ name: '  Tris  ', use: '缓冲液', formula: '| 组分 | 用量 |\n|---|---|\n| Tris | 1 M |' })
    expect(created.record.试剂编号).toBe('REA-001')
    expect(created.record.名称).toBe('Tris')
    expect(created.record.状态).toBeUndefined()
    expect((await service.checkName('tris')).available).toBe(false)
    await expect(service.create({ name: 'TRIS' })).rejects.toThrow('试剂名称已存在')
  })

  it('requires a parent and protects commercial inventory uniqueness', async () => {
    const { service } = await setup()
    const reagent = await service.create({ name: 'PBS' })
    const product = await service.createCommercial({ reagentId: 'REA-001', name: 'PBS 10x', manufacturer: 'Acme', catalogNumber: 'PBS-10', batch: 'B01' })
    expect(product.record.产品编号).toBe('PRD-001')
    expect(product.record.对应试剂).toEqual(['[[REA-001]]'])
    await expect(service.createCommercial({ reagentId: 'REA-999', name: 'bad', manufacturer: 'A', catalogNumber: 'B', batch: 'C' })).rejects.toThrow('找不到试剂品类')
    await expect(service.createCommercial({ reagentId: String(reagent.record.试剂编号), name: 'duplicate', manufacturer: 'Acme', catalogNumber: 'PBS-10', batch: 'B01' })).rejects.toThrow('唯一键已存在')
  })

  it('creates PREP with a local-date id and an immutable formula snapshot', async () => {
    const { service, workspace } = await setup()
    const reagent = await service.create({ name: '培养基', formula: '原始配方' })
    const prepared = await service.createPrepared({ reagentId: 'REA-001', name: '培养基批次', date: '2026-08-14', volume: 25, volumeUnit: 'mL' })
    expect(prepared.record.配制编号).toBe('PREP-260814-01')
    expect(prepared.record.配方快照).toBe('原始配方')
    await service.saveSections({ reagentId: 'REA-001', sections: ['formula'], values: { formula: '新配方' }, expectedHash: reagent.hash })
    const reloaded = await workspace.getRecord('PREP-260814-01')
    expect(reloaded.record.配方快照).toBe('原始配方')
    expect(reloaded.record.配方快照哈希).toMatch(/^[a-f0-9]{64}$/)
  })

  it('imports all three CSV levels, handles multiline formula and is idempotent for PREP', async () => {
    const { service } = await setup()
    const csv = '记录层级,试剂编号,试剂名称,用途,标签,配方与组分,正文,库存名称,厂家,货号,批号,配制日期,体积,体积单位,位置,有效期,状态,备注\n' +
      '试剂品类,,缓冲液,洗涤,"常用,缓冲","第一行\n第二行",,,,,,,,,,,,\n' +
      '商业库存,REA-001,缓冲液,,,,,PBS 10x,Acme,PBS-10,B01,,,,冷藏,2027-01-01,可用,\n' +
      '自配库存,REA-001,缓冲液,,,,,自配批次,,, ,2026-08-14,25,mL,冷藏,2026-09-01,可用,首次'
    const first = await service.importCsv(csv)
    expect(first.created).toBe(3)
    expect(first.rows.some((row) => row.id === 'PREP-260814-01')).toBe(true)
    const second = await service.importCsv(csv)
    expect(second.created).toBe(0)
    expect(second.matched).toBeGreaterThanOrEqual(2)
  })

  it('rejects malformed row width before creating a child inventory', async () => {
    const { service } = await setup()
    const header = '\uFEFF记录层级,试剂编号,试剂名称,用途,标签,配方与组分,正文,库存名称,厂家,货号,批号,配制日期,体积,体积单位,位置,有效期,状态,备注'
    const cells = Array.from({ length: 19 }, () => '')
    cells[0] = '试剂品类'; cells[2] = '缓冲液'; cells[18] = '多余列'
    const report = await service.importCsv(`${header}\n${cells.join(',')}`)
    expect(report.created).toBe(0)
    expect(report.rows.some((row) => row.reason?.includes('列数超出表头'))).toBe(true)
  })

  it('reports missing template columns before processing rows', async () => {
    const { service } = await setup()
    const report = await service.importCsv('记录层级,试剂名称\n试剂品类,缓冲液')
    expect(report.created).toBe(0)
    expect(report.rows[0]?.field).toBe('表头')
    expect(report.rows[0]?.reason).toContain('缺少试剂编号')
  })
})
