import { describe, expect, it } from 'vitest'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import matter from 'gray-matter'
import { VaultRepository } from '@sciloom/core'
import { ExperimentDesignService, ProtocolService } from '@sciloom/protocol'

describe('Experiment design', () => {
  it('inserts a Protocol snapshot, schedules it and generates a valid arrangement', async () => {
    const vault = new VaultRepository(await mkdtemp(join(tmpdir(), 'sciloom-design-')))
    const protocols = new ProtocolService(vault)
    const design = new ExperimentDesignService(vault, protocols)
    let protocol = await protocols.create({ title: 'PCR 扩增', tags: ['PCR'] })
    protocol = await protocols.insertStep(protocol.id)
    protocol = await protocols.saveDraft(protocol.id, {
      root: { 标题: protocol.标题, 标签: protocol.标签, 总体备注: '', introduction: '', guidelines: '', materials: '' },
      steps: [{ ...protocol.steps[0], 章节: 'PCR 扩增', 组件: [{ 组件GUID: crypto.randomUUID(), 类型: '时间', 标签: '扩增', 数值: '30', 单位: 'min' }] }]
    })

    const plan = await design.createPlan({ title: 'PCR 条件优化' })
    const inserted = await design.insertSource(plan.计划编号, { kind: 'bundle', sourceId: protocol.id })
    expect(inserted).toHaveLength(1)
    expect(inserted[0].来源快照.来源编号).toBe(protocol.id)
    expect(inserted[0].操作分钟).toBe(30)

    const calculated = await design.calculateSchedule(plan.计划编号)
    expect(calculated.tasks[0].计划开始).toBeTruthy()
    await design.saveSchedule(plan.计划编号, calculated)
    expect((await design.getPlan(plan.计划编号)).排程状态).toBe('需确认')
    const generated = await design.generateArrangements(plan.计划编号)
    expect(generated.arrangementPaths).toHaveLength(1)
    expect(generated.arrangementPaths[0]).toContain(join('02_待处理区', '02_实验安排'))
    const file = await vault.read(generated.arrangementPaths[0])
    const data = matter(file!.content).data
    expect(data['记录类型']).toBe('实验安排')
    expect(data['状态']).toBe('计划中')
    expect(data['编号']).toMatch(/^EXP-/)
  })
})

