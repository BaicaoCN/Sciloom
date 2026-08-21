import matter from 'gray-matter'
import type { VaultRepository } from './index'
import { V1WorkspaceService } from './v1'

const today = (): string => new Date().toISOString().slice(0, 10)

export class WorkbenchV1Service {
  constructor(private readonly workspace: V1WorkspaceService, private readonly vault: VaultRepository) {}

  async completeTask(taskId: string): Promise<{ task: Record<string, unknown>; event: Record<string, unknown> }> {
    const taskRow = (await this.workspace.listRecords('待办')).find((row) => row.id === taskId)
    if (!taskRow) throw new Error(`找不到待办：${taskId}`)
    const current = await this.workspace.getRecord(taskRow.path)
    if (String(current.record.状态 ?? '') === '已完成') return { task: current.record, event: {} }
    const task = await this.workspace.saveSection({ recordType: '待办', recordId: taskId, section: 'record', value: { record: { ...current.record, 状态: '已完成', 完成时间: today() }, body: current.body }, expectedHash: current.hash })
    const event = await this.workspace.createRecord('任务完成事件', { title: String(current.record.title ?? current.record.标题 ?? taskId), fields: { 任务编号: [taskId], 完成时间: today(), 状态: '已完成' } })
    return { task: task.record, event: event.record }
  }

  async createImportantEvent(input: { title: string; date: string; note?: string }) {
    if (!input.title.trim() || !input.date.trim()) throw new Error('重要事件需要标题和日期')
    return this.workspace.createRecord('重要事件', { title: input.title, fields: { 日期: input.date, 备注: input.note ?? '' } })
  }
}
