import matter from 'gray-matter'
import type { VaultChange, VaultRepository } from './index'
import { V1WorkspaceService } from './v1'

const planRoot = '60_SciLoom数据/02_实验/01_实验计划'
const experimentRoot = '60_SciLoom数据/02_实验/02_实验记录'
const todayLocal = (): string => { const now = new Date(); return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}` }
const safe = (value: string): string => value.trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 80) || '未命名'

export interface ExperimentPlanInput { title: string; protocolId?: string; objective?: string; fields?: Record<string, unknown> }
export interface ExperimentPlan { 记录类型: '实验计划'; 模式版本: 1; 计划编号: string; 标题: string; 状态: '草稿' | '进行中' | '已完成' | '已冻结'; 来源方案?: string; 来源版本?: string; 来源哈希?: string; 方案快照?: Record<string, unknown>; 创建日期: string; 最后更新: string; 目标: string; path: string }
export interface ExperimentInput { title: string; planId?: string; sampleIds?: string[]; productIds?: string[]; fields?: Record<string, unknown>; body?: string }

export class ExperimentV1Service {
  constructor(private readonly vault: VaultRepository, private readonly workspace: V1WorkspaceService) {}

  async createPlan(input: ExperimentPlanInput): Promise<ExperimentPlan> {
    const title = input.title.trim() || '未命名实验计划'
    const existing = await this.workspace.listRecords('实验计划')
    let snapshot: Record<string, unknown> | undefined
    let sourceVersion: string | undefined
    let sourceHash: string | undefined
    if (input.protocolId) {
      const source = (await this.workspace.listRecords('实验方案')).find((row) => row.id === input.protocolId)
      if (source) {
        const detail = await this.workspace.getRecord(source.path)
        snapshot = { record: detail.record, body: detail.body }
        sourceVersion = String(detail.record.版本 ?? '')
        sourceHash = detail.hash
      }
    }
    const fields = { 来源方案: input.protocolId ? [input.protocolId] : [], 来源版本: sourceVersion, 来源哈希: sourceHash, 方案快照: snapshot, 目标: input.objective ?? '', ...input.fields }
    const created = await this.workspace.createRecord('实验计划', { title, fields })
    const record = created.record as Record<string, unknown>
    const id = String(record.计划编号)
    const path = created.path
    const current = await this.vault.read(created.path)
    if (!current) throw new Error('实验计划写入后无法读取')
    const content = matter.stringify(created.body, { ...record, 计划编号: id, 状态: '草稿', 创建日期: todayLocal(), 最后更新: todayLocal() })
    const changes: VaultChange[] = [{ path, content, expectedHash: current.hash }]
    await this.vault.transaction(changes)
    return this.getPlan(id)
  }

  async getPlan(id: string): Promise<ExperimentPlan> {
    const rows = await this.workspace.listRecords('实验计划')
    const row = rows.find((item) => item.id === id)
    if (!row) throw new Error(`找不到实验计划：${id}`)
    const file = await this.vault.read(row.path); if (!file) throw new Error(`找不到实验计划文件：${id}`)
    return { ...(matter(file.content).data as ExperimentPlan), path: row.path }
  }

  async createExperiment(input: ExperimentInput) {
    const title = input.title.trim() || '未命名实验记录'
    let inherited: Record<string, unknown> = {}
    if (input.planId) {
      const plan = await this.getPlan(input.planId)
      inherited = { 计划快照: plan.方案快照, 默认资源: (plan as unknown as Record<string, unknown>).默认资源 }
    }
    const fields = { 对应计划: input.planId ? [input.planId] : [], 关联样品: input.sampleIds ?? [], 关联商品: input.productIds ?? [], 日期: todayLocal(), ...inherited, ...input.fields }
    return this.workspace.createRecord('实验记录', { title, fields, body: input.body })
  }

  async freezePlan(id: string): Promise<ExperimentPlan> {
    const plan = await this.getPlan(id)
    const file = await this.vault.read(plan.path); if (!file) throw new Error('实验计划文件不存在')
    const data = matter(file.content).data as Record<string, unknown>
    const next = matter.stringify(matter(file.content).content, { ...data, 状态: '已冻结', 最后更新: todayLocal() })
    await this.vault.transaction([{ path: plan.path, content: next, expectedHash: file.hash }])
    return this.getPlan(id)
  }
}
