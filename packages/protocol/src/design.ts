import { randomUUID } from 'node:crypto'
import { basename, join } from 'node:path'
import matter from 'gray-matter'
import type { VaultRepository } from '@sciloom/core'
import { hashText, today } from '@sciloom/core'
import type { ProtocolService } from './index'

const planDirectory = join('01_正式知识库', '01_实验方案库', '02_草稿方案')
const arrangementDirectory = join('02_待处理区', '02_实验安排')
const moduleDirectories = [join('01_正式知识库', '01_实验方案库', '03_实验模块库', '01_已发布模块'), join('01_正式知识库', '01_实验方案库', '03_实验模块库', '02_草稿模块')]
type SourceKind = 'bundle-step' | 'bundle' | 'confirmed-protocol' | 'module' | 'manual'
export type PlanSourceSnapshot = { 来源类型: SourceKind; 来源路径: string; 来源编号: string; 来源版本: string; 来源步骤GUID?: string; 来源哈希: string; 正文: string; 组件?: unknown[] }
export type ExperimentPlanTask = { 记录类型: '实验计划任务'; 模式版本: 1; 任务GUID: string; 顺序: number; 标题: string; 任务类型: SourceKind; 来源快照: PlanSourceSnapshot; 操作分钟: number; 等待分钟: number; 收尾分钟: number; 前置任务GUID: string[]; 可并行: boolean; 独占资源: string[]; 共享资源: string[]; 需要人工到场: boolean; 选用路线: string; 固定开始: string; 计划开始: string; 计划结束: string; 分段: string; 状态: '需估时' | '待排程' | '已排程'; body: string; path?: string }
export type ExperimentPlanMeta = { 记录类型: '实验方案版本'; 模式版本: 1; 计划编号: string; 标题: string; 版本: string; 状态: '草稿'; 排程状态: '未排程' | '需确认' | '已排程' | '需重排'; 创建日期: string; 最后更新: string; 目标: string; 假设: string; 样品与输入: string; 实验约束: string; 成功判据: string; 安全伦理边界: string; 补充说明: string; 排程设置: ScheduleSettings; 任务图哈希: string; 关联实验安排: string[] }
export type ScheduleSettings = { 时区: string; 开始时间: string; 工作开始: string; 工作结束: string; 工作日: number[] }
export type ScheduleResult = { planId: string; tasks: ExperimentPlanTask[]; warnings: string[] }

const defaultSettings = (): ScheduleSettings => ({ 时区: 'Asia/Hong_Kong', 开始时间: `${today()}T09:00:00+08:00`, 工作开始: '09:00', 工作结束: '18:00', 工作日: [1, 2, 3, 4, 5] })
const assertPlanId = (id: string): string => { const value = id.trim(); if (!/^PLAN-\d{3}-v\d+$/.test(value)) throw new Error(`实验计划编号格式无效：${id}`); return value }
const planRoot = (id: string) => { const value = assertPlanId(id); return join(planDirectory, value, `plan_${value}.md`) }
const taskPath = (id: string, task: ExperimentPlanTask) => join(planDirectory, assertPlanId(id), 'tasks', `${String(task.顺序).padStart(3, '0')}_${task.任务GUID}.md`)
const taskHashInput = (task: ExperimentPlanTask) => JSON.stringify({ ...task, path: undefined, 计划开始: '', 计划结束: '' })
const render = (data: object, body: string) => matter.stringify(body, JSON.parse(JSON.stringify(data)) as object)
const timeFromComponent = (components: Array<{ 类型?: string; 数值?: string; 单位?: string }>): number => {
  const component = components.find((item) => item.类型 === '时间')
  if (!component?.数值) return 0
  const value = Number.parseFloat(component.数值)
  if (!Number.isFinite(value)) return 0
  return /h|小时|hr/i.test(component.单位 ?? '') ? Math.round(value * 60) : Math.round(value)
}

export class ExperimentDesignService {
  constructor(private readonly vault: VaultRepository, private readonly protocols: ProtocolService) {}

  async listPlans(): Promise<ExperimentPlanMeta[]> {
    const paths = await this.vault.listMarkdown(planDirectory)
    const result: ExperimentPlanMeta[] = []
    for (const path of paths.filter((item) => basename(item).startsWith('plan_PLAN-'))) {
      const file = await this.vault.read(path); if (!file) continue
      const data = matter(file.content).data as Partial<ExperimentPlanMeta>
      if (data['记录类型'] === '实验方案版本' && typeof data['计划编号'] === 'string') result.push(data as ExperimentPlanMeta)
    }
    return result.sort((a, b) => b.最后更新.localeCompare(a.最后更新))
  }

  async createPlan(input: { title: string }): Promise<ExperimentPlanMeta> {
    const title = input.title.trim(); if (!title) throw new Error('计划标题不能为空')
    const existing = await this.listPlans()
    const sequence = Math.max(0, ...existing.map((plan) => Number.parseInt(plan.计划编号.match(/PLAN-(\d+)/)?.[1] ?? '0', 10))) + 1
    const 计划编号 = `PLAN-${String(sequence).padStart(3, '0')}-v1`
    const meta: ExperimentPlanMeta = { 记录类型: '实验方案版本', 模式版本: 1, 计划编号, 标题: title, 版本: 'v1', 状态: '草稿', 排程状态: '未排程', 创建日期: today(), 最后更新: today(), 目标: '', 假设: '', 样品与输入: '', 实验约束: '', 成功判据: '', 安全伦理边界: '', 补充说明: '', 排程设置: defaultSettings(), 任务图哈希: hashText('[]'), 关联实验安排: [] }
    await this.vault.transaction([{ path: planRoot(计划编号), content: render(meta, `# ${title}\n\n## 实验目标\n\n## 工作假设\n\n## 任务图\n`), expectedHash: null }])
    await this.vault.appendDailyLog('创建实验计划草稿', [planRoot(计划编号)])
    return meta
  }

  async getPlan(id: string): Promise<ExperimentPlanMeta & { tasks: ExperimentPlanTask[]; path: string }> {
    const root = await this.vault.read(planRoot(id)); if (!root) throw new Error(`找不到实验计划：${id}`)
    const meta = matter(root.content).data as ExperimentPlanMeta
    if (meta.记录类型 !== '实验方案版本' || meta.计划编号 !== id) throw new Error('实验计划主编号与路径不一致')
    const paths = await this.vault.listMarkdown(join(planDirectory, id, 'tasks'))
    const tasks: ExperimentPlanTask[] = []
    for (const path of paths) { const file = await this.vault.read(path); if (!file) continue; const parsed = matter(file.content); if (parsed.data['记录类型'] === '实验计划任务') tasks.push({ ...(parsed.data as ExperimentPlanTask), body: parsed.content, path }) }
    return { ...meta, tasks: tasks.sort((a, b) => a.顺序 - b.顺序), path: planRoot(id) }
  }

  async updateObjectives(id: string, input: Partial<ExperimentPlanMeta>): Promise<ExperimentPlanMeta> {
    const plan = await this.getPlan(id); const { tasks: _tasks, path, ...meta } = plan
    const next: ExperimentPlanMeta = { ...meta, 标题: input.标题?.trim() || meta.标题, 目标: input.目标 ?? meta.目标, 假设: input.假设 ?? meta.假设, 样品与输入: input.样品与输入 ?? meta.样品与输入, 实验约束: input.实验约束 ?? meta.实验约束, 成功判据: input.成功判据 ?? meta.成功判据, 安全伦理边界: input.安全伦理边界 ?? meta.安全伦理边界, 补充说明: input.补充说明 ?? meta.补充说明, 排程设置: input.排程设置 ?? meta.排程设置, 计划编号: assertPlanId(id), 记录类型: '实验方案版本', 状态: '草稿', 最后更新: today(), 排程状态: plan.排程状态 === '已排程' ? '需重排' : plan.排程状态 }
    await this.vault.transaction([{ path, content: render(next, `# ${next.标题}\n\n## 实验目标\n${next.目标}\n\n## 工作假设\n${next.假设}\n\n## 样品与输入\n${next.样品与输入}\n\n## 成功判据\n${next.成功判据}\n`), expectedHash: (await this.vault.read(path))?.hash ?? null }])
    return next
  }

  private async listModules(): Promise<Array<{ id: string; title: string; version: string; status: string; path: string }>> {
    const records: Array<{ id: string; title: string; version: string; status: string; path: string }> = []
    for (const directory of moduleDirectories) {
      for (const path of await this.vault.listMarkdown(directory)) {
        const file = await this.vault.read(path); if (!file) continue
        const data = matter(file.content).data as Record<string, unknown>
        const id = String(data['模块编号'] ?? data['编号'] ?? basename(path, '.md'))
        if (data['记录类型'] === '实验模块' || id.startsWith('MOD-')) records.push({ id, title: String(data['title'] ?? data['标题'] ?? id), version: String(data['版本'] ?? ''), status: String(data['状态'] ?? ''), path })
      }
    }
    return records
  }

  async listSources(): Promise<{ bundles: Awaited<ReturnType<ProtocolService['list']>>; confirmed: Awaited<ReturnType<ProtocolService['listConfirmed']>>; modules: Awaited<ReturnType<ExperimentDesignService['listModules']>> }> { return { bundles: await this.protocols.list(), confirmed: await this.protocols.listConfirmed(), modules: await this.listModules() } }

  async insertSource(id: string, input: { kind: SourceKind; sourceId?: string; stepGuid?: string; title?: string; body?: string }): Promise<ExperimentPlanTask[]> {
    const plan = await this.getPlan(id); let snapshots: Array<{ title: string; snapshot: PlanSourceSnapshot; duration: number }> = []
    if (input.kind === 'bundle' || input.kind === 'bundle-step') {
      const detail = await this.protocols.get(input.sourceId ?? '')
      const steps = input.kind === 'bundle-step' ? detail.steps.filter((step) => step.步骤GUID === input.stepGuid) : detail.steps
      if (!steps.length) throw new Error('未找到可插入的结构化步骤')
      snapshots = steps.map((step) => ({ title: step.章节, duration: timeFromComponent(step.组件), snapshot: { 来源类型: input.kind, 来源路径: step.path, 来源编号: detail.id, 来源版本: detail.版本, 来源步骤GUID: step.步骤GUID, 来源哈希: hashText(JSON.stringify(step)), 正文: step.body, 组件: step.组件 } }))
    } else if (input.kind === 'confirmed-protocol') {
      const detail = await this.protocols.getConfirmed(input.sourceId ?? '')
      snapshots = [{ title: detail.标题, duration: 0, snapshot: { 来源类型: input.kind, 来源路径: detail.path, 来源编号: detail.方案编号, 来源版本: detail.版本, 来源哈希: hashText(detail.body), 正文: detail.body } }]
    } else if (input.kind === 'module') {
      const module = (await this.listModules()).find((item) => item.id === input.sourceId); if (!module) throw new Error('找不到实验模块')
      const file = await this.vault.read(module.path); if (!file) throw new Error('实验模块文件不存在')
      const parsed = matter(file.content)
      snapshots = [{ title: module.title, duration: 0, snapshot: { 来源类型: input.kind, 来源路径: module.path, 来源编号: module.id, 来源版本: module.version, 来源哈希: hashText(file.content), 正文: parsed.content } }]
    } else if (input.kind === 'manual') {
      const body = input.body ?? ''; snapshots = [{ title: input.title?.trim() || '手工步骤', duration: 0, snapshot: { 来源类型: 'manual', 来源路径: '', 来源编号: 'MANUAL', 来源版本: 'v1', 来源哈希: hashText(body), 正文: body } }]
    }
    const baseOrder = plan.tasks.length
    const tasks: ExperimentPlanTask[] = []
    for (const [index, item] of snapshots.entries()) {
      const previousGuid = index > 0 ? tasks[index - 1].任务GUID : plan.tasks.at(-1)?.任务GUID
      tasks.push({ 记录类型: '实验计划任务', 模式版本: 1, 任务GUID: randomUUID(), 顺序: baseOrder + index + 1, 标题: item.title, 任务类型: input.kind, 来源快照: item.snapshot, 操作分钟: item.duration, 等待分钟: 0, 收尾分钟: 0, 前置任务GUID: previousGuid ? [previousGuid] : [], 可并行: false, 独占资源: [], 共享资源: [], 需要人工到场: true, 选用路线: '', 固定开始: '', 计划开始: '', 计划结束: '', 分段: '', 状态: item.duration ? '待排程' : '需估时', body: item.snapshot.正文 })
    }
    const all = [...plan.tasks, ...tasks]
    const rootFile = await this.vault.read(plan.path)
    const nextMeta = { ...plan, tasks: undefined, path: undefined, 排程状态: plan.排程状态 === '已排程' ? '需重排' : '未排程', 任务图哈希: hashText(JSON.stringify(all.map(taskHashInput))), 最后更新: today() }
    await this.vault.transaction([{ path: plan.path, content: render(nextMeta, rootFile ? matter(rootFile.content).content : ''), expectedHash: rootFile?.hash ?? null }, ...tasks.map((task) => ({ path: taskPath(id, task), content: render({ ...task, path: undefined, body: undefined }, task.body), expectedHash: null }))])
    await this.vault.appendDailyLog('插入实验计划来源快照', [plan.path, ...tasks.map((task) => taskPath(id, task))])
    return tasks
  }

  async updateTask(id: string, task: ExperimentPlanTask): Promise<ExperimentPlanTask> {
    const plan = await this.getPlan(id); const original = plan.tasks.find((item) => item.任务GUID === task.任务GUID); if (!original?.path) throw new Error('找不到实验计划任务')
    const next = { ...task, 记录类型: '实验计划任务' as const, 模式版本: 1 as const, 任务GUID: original.任务GUID, 任务类型: original.任务类型, 来源快照: original.来源快照, 顺序: original.顺序, 状态: task.操作分钟 + task.等待分钟 + task.收尾分钟 > 0 ? '待排程' as const : '需估时' as const, 计划开始: '', 计划结束: '' }
    const rootFile = await this.vault.read(plan.path)
    const all = plan.tasks.map((item) => item.任务GUID === next.任务GUID ? next : item)
    const nextMeta = { ...plan, tasks: undefined, path: undefined, 排程状态: '需重排' as const, 任务图哈希: hashText(JSON.stringify(all.map(taskHashInput))), 最后更新: today() }
    await this.vault.transaction([{ path: original.path, content: render({ ...next, path: undefined, body: undefined }, next.body), expectedHash: (await this.vault.read(original.path))?.hash ?? null }, { path: plan.path, content: render(nextMeta, rootFile ? matter(rootFile.content).content : ''), expectedHash: rootFile?.hash ?? null }])
    return next
  }

  async calculateSchedule(id: string): Promise<ScheduleResult> {
    const plan = await this.getPlan(id); const pending = new Map(plan.tasks.map((task) => [task.任务GUID, task])); const ordered: ExperimentPlanTask[] = []; const warnings: string[] = []
    while (pending.size) { const ready = [...pending.values()].filter((task) => task.前置任务GUID.every((dependency) => ordered.some((done) => done.任务GUID === dependency))); if (!ready.length) throw new Error('任务图存在循环依赖或无效前置任务')
      for (const task of ready) { if (task.操作分钟 + task.等待分钟 + task.收尾分钟 <= 0) throw new Error(`任务“${task.标题}”需要估计时长后才能排程`); pending.delete(task.任务GUID); ordered.push(task) }
    }
    const resourceEnds = new Map<string, number>(); const done = new Map<string, ExperimentPlanTask>(); let cursor = new Date(plan.排程设置.开始时间).getTime()
    const snapped = (time: number) => Math.ceil(time / 900000) * 900000
    const [workStartHour, workStartMinute] = plan.排程设置.工作开始.split(':').map(Number)
    const [workEndHour, workEndMinute] = plan.排程设置.工作结束.split(':').map(Number)
    const alignToWorkingTime = (time: number): number => {
      const date = new Date(time)
      const workStart = new Date(date); workStart.setHours(workStartHour, workStartMinute, 0, 0)
      const workEnd = new Date(date); workEnd.setHours(workEndHour, workEndMinute, 0, 0)
      if (!plan.排程设置.工作日.includes(date.getDay()) || date.getTime() >= workEnd.getTime()) {
        do { date.setDate(date.getDate() + 1) } while (!plan.排程设置.工作日.includes(date.getDay()))
        date.setHours(workStartHour, workStartMinute, 0, 0)
        return date.getTime()
      }
      return date.getTime() < workStart.getTime() ? workStart.getTime() : date.getTime()
    }
    for (const task of ordered) { const predecessors = task.前置任务GUID.map((dependency) => new Date(done.get(dependency)?.计划结束 ?? 0).getTime()); let start = Math.max(cursor, ...predecessors, task.固定开始 ? new Date(task.固定开始).getTime() : 0); for (const resource of task.独占资源) start = Math.max(start, resourceEnds.get(resource) ?? 0); if (task.需要人工到场) start = alignToWorkingTime(start); start = snapped(start); const end = start + (task.操作分钟 + task.等待分钟 + task.收尾分钟) * 60000; const next = { ...task, 计划开始: new Date(start).toISOString(), 计划结束: new Date(end).toISOString(), 状态: '已排程' as const }; for (const resource of task.独占资源) resourceEnds.set(resource, end); if (!task.可并行) cursor = end; done.set(task.任务GUID, next); if (task.等待分钟 && task.需要人工到场) warnings.push(`“${task.标题}”包含等待时间，请确认是否允许无人等待。`) }
    return { planId: id, tasks: ordered.map((task) => done.get(task.任务GUID)!), warnings }
  }

  async saveSchedule(id: string, schedule: ScheduleResult): Promise<ScheduleResult> {
    const plan = await this.getPlan(id); if (schedule.planId !== id) throw new Error('排程结果与计划不匹配')
    const changes = await Promise.all(schedule.tasks.map(async (task) => { const original = plan.tasks.find((item) => item.任务GUID === task.任务GUID); if (!original?.path) throw new Error('排程任务不存在'); const scheduled = { ...original, 计划开始: task.计划开始, 计划结束: task.计划结束, 状态: '已排程' as const }; return { path: original.path, content: render({ ...scheduled, path: undefined, body: undefined }, original.body), expectedHash: (await this.vault.read(original.path))?.hash ?? null } }))
    const rootFile = await this.vault.read(plan.path); const meta = { ...plan, tasks: undefined, path: undefined, 排程状态: '需确认' as const, 最后更新: today() }
    await this.vault.transaction([{ path: plan.path, content: render(meta, rootFile ? matter(rootFile.content).content : ''), expectedHash: rootFile?.hash ?? null }, ...changes])
    return schedule
  }

  async generateArrangements(id: string): Promise<{ planId: string; arrangementPaths: string[] }> {
    const plan = await this.getPlan(id)
    if (plan.排程状态 !== '需确认' && plan.排程状态 !== '已排程') throw new Error('请先完成自动排程并确认任务时间')
    if (!plan.tasks.length || plan.tasks.some((task) => !task.计划开始 || !task.计划结束)) throw new Error('所有任务都需要完整排程后才能生成安排')
    const grouped = new Map<string, ExperimentPlanTask[]>()
    for (const task of plan.tasks) { const key = `${task.计划开始.slice(0, 10)}-${task.分段 || 'day'}`; grouped.set(key, [...(grouped.get(key) ?? []), task]) }
    const paths: string[] = []; const changes = [] as Array<{ path: string; content: string; expectedHash: null }>
    for (const [key, tasks] of grouped) { const date = key.slice(0, 10); const short = id.replace(/^PLAN-/, '').replace(/-v\d+$/, '').slice(-6); const serial = String(paths.length + 1).padStart(3, '0'); const 编号 = `EXP-${date}-${short}-${serial}`; const path = join(arrangementDirectory, date, `${编号}.md`); paths.push(path)
      const data = { 记录类型: '实验安排', 模式版本: 1, 编号, 状态: '计划中', 创建日期: today(), 最后更新: today(), 关联实验计划: `[[${id}]]`, 计划内容哈希: plan.任务图哈希, 来源计划状态: '草稿验证阶段', 任务GUID: tasks.map((task) => task.任务GUID), 开始时间: tasks[0].计划开始, 结束时间: tasks.at(-1)!.计划结束, 来源Protocol: [...new Set(tasks.map((task) => task.来源快照.来源编号))] }
      const body = `# ${plan.标题} · ${date}\n\n> [!warning] 本安排来源于草稿验证阶段的实验计划。\n\n## 执行任务\n${tasks.map((task) => `- ${task.标题}（${task.计划开始} → ${task.计划结束}）`).join('\n')}\n\n## 回传\n- 实际参数：\n- 偏差：\n- 结果附件：\n`
      changes.push({ path, content: render(data, body), expectedHash: null })
    }
    const rootFile = await this.vault.read(plan.path); const meta = { ...plan, tasks: undefined, path: undefined, 排程状态: '已排程' as const, 关联实验安排: [...plan.关联实验安排, ...paths.map((path) => `[[${path.replace(/\.md$/, '')}]]`)], 最后更新: today() }
    await this.vault.transaction([{ path: plan.path, content: render(meta, rootFile ? matter(rootFile.content).content : ''), expectedHash: rootFile?.hash ?? null }, ...changes])
    await this.vault.appendDailyLog('生成实验安排', [plan.path, ...paths])
    return { planId: id, arrangementPaths: paths }
  }
}
