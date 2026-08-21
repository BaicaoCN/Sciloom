import matter from 'gray-matter'
import type { VaultRepository } from './index'
import { V1WorkspaceService } from './v1'

export type ReadingStage = 'M0' | 'M1' | 'M2' | 'M3'
export interface ReadingGate { stage: ReadingStage; complete: boolean; missing: string[] }
export interface SummarySnapshot { id: string; period: '周' | '月' | '年'; generatedAt: string; sourceHashes: Record<string, string>; facts: Array<{ type: string; id: string; title: string; status?: string }> }

const today = (): string => new Date().toISOString().slice(0, 10)
type ReadingRequirement = { label: string; marker: string; kind: 'text' | 'choice' | 'table' }
const readingRequirements: Record<ReadingStage, ReadingRequirement[]> = {
  M0: [],
  M1: [
    { label: '1.1 标题与摘要', marker: 'TP1:title-abstract', kind: 'text' },
    { label: '1.2 结论速览', marker: 'TP1:conclusion-preview', kind: 'text' },
    { label: '1.3 与你相关吗', marker: 'TP1:relevance', kind: 'choice' },
    { label: '1.4 图表初印象', marker: 'TP1:figure-impression', kind: 'text' },
    { label: '第一遍结论', marker: 'TP1:decision', kind: 'choice' }
  ],
  M2: [
    { label: '2.1 研究动机', marker: 'TP2:motivation', kind: 'text' },
    { label: '2.2 核心创新点', marker: 'TP2:innovation', kind: 'text' },
    { label: '2.3 方法概览', marker: 'TP2:methods', kind: 'text' },
    { label: '2.4 结果主线', marker: 'TP2:results', kind: 'table' },
    { label: '2.5 结论链条', marker: 'TP2:conclusion-chain', kind: 'text' },
    { label: '2.6 自测复述', marker: 'TP2:self-test', kind: 'choice' }
  ],
  M3: [
    { label: '3.1.1 研究动机与替代方法', marker: 'TP3:critical-1', kind: 'text' },
    { label: '3.1.2 实验设计与推断', marker: 'TP3:critical-2', kind: 'text' },
    { label: '3.1.3 负面数据', marker: 'TP3:critical-3', kind: 'text' },
    { label: '3.1.4 复现风险', marker: 'TP3:critical-4', kind: 'text' },
    { label: '3.2.1 方法连接', marker: 'TP3:research-1', kind: 'text' },
    { label: '3.2.2 数据连接', marker: 'TP3:research-2', kind: 'text' },
    { label: '3.2.3 开放问题连接', marker: 'TP3:research-3', kind: 'text' },
    { label: '3.3.1 引言逻辑', marker: 'TP3:reusable-1', kind: 'text' },
    { label: '3.3.2 讨论表达', marker: 'TP3:reusable-2', kind: 'text' },
    { label: '3.3.3 图表设计', marker: 'TP3:reusable-3', kind: 'text' },
    { label: '3.4 灵感闪现', marker: 'TP3:inspiration-1', kind: 'text' }
  ]
}

const markerContent = (body: string, marker: string): string | null => {
  const lines = body.split(/\r?\n/)
  const markerIndex = lines.findIndex((line) => line.includes(`<!-- ${marker} -->`))
  if (markerIndex < 0) return null
  const content: string[] = []
  for (let cursor = markerIndex + 1; cursor < lines.length; cursor += 1) {
    if (lines[cursor].includes('<!-- TP') || /^##\s+使用说明/.test(lines[cursor])) break
    content.push(lines[cursor])
  }
  return content.join('\n')
}

const hasTextAnswer = (content: string): boolean => {
  const cleaned = content.split(/\r?\n/)
    .filter((line) => !/^\s*>/.test(line) && !/^\s*<!--/.test(line) && !/^\s*#{1,6}\s+/.test(line))
    .filter((line) => !/^\s*\|\s*:?-{3,}/.test(line))
    .map((line) => line.replace(/^\s*-\s*(?:阅读笔记|思考笔记)：?\s*/, '').replace(/^\s*\|/, '').replace(/\|\s*$/, '').trim())
    .filter((line) => line.length > 0 && !/^[-|\s]+$/.test(line))
  return cleaned.length > 0
}

const requirementComplete = (body: string, requirement: ReadingRequirement): boolean => {
  const content = markerContent(body, requirement.marker)
  if (content === null) return false
  if (requirement.kind === 'choice') return /-\s*\[[xX]\]/.test(content)
  if (requirement.kind === 'table') {
    const rows = content.split(/\r?\n/).filter((line) => /^\s*\|/.test(line) && !/^\s*\|\s*:?-{3,}/.test(line))
    const dataRows = rows.slice(1)
    return dataRows.length >= 4 && dataRows.every((row) => row.split('|').slice(1, -1).some((cell) => cell.trim().length > 0))
  }
  return hasTextAnswer(content)
}

export class LiteratureV1Service {
  constructor(private readonly workspace: V1WorkspaceService, private readonly vault: VaultRepository) {}

  async readingGate(id: string): Promise<ReadingGate> {
    const row = (await this.workspace.listRecords('文献精读')).find((item) => item.id === id)
    if (!row) throw new Error(`找不到精读笔记：${id}`)
    const file = await this.vault.read(row.path); if (!file) throw new Error(`找不到精读文件：${id}`)
    const body = matter(file.content).content
    const meta = matter(file.content).data as Record<string, unknown>
    const rawStage = String(meta.阅读阶段 ?? 'M0')
    if (!['M0', 'M1', 'M2', 'M3'].includes(rawStage)) throw new Error(`阅读阶段无效：${rawStage}`)
    const stage = rawStage as ReadingStage
    const requirements = stage === 'M1'
      ? readingRequirements.M1
      : stage === 'M2'
        ? [...readingRequirements.M1, ...readingRequirements.M2]
        : stage === 'M3'
          ? [...readingRequirements.M1, ...readingRequirements.M2, ...readingRequirements.M3]
          : []
    const missing = requirements.filter((requirement) => !requirementComplete(body, requirement)).map((requirement) => requirement.label)
    return { stage, complete: missing.length === 0, missing }
  }

  async createWeeklySnapshot(): Promise<SummarySnapshot> { return this.createSnapshot('周') }

  async createMonthlySnapshot(): Promise<SummarySnapshot> { return this.createSnapshot('月') }

  async createYearlySnapshot(): Promise<SummarySnapshot> { return this.createSnapshot('年') }

  private async createSnapshot(period: '周' | '月' | '年'): Promise<SummarySnapshot> {
    const records = await this.workspace.listRecords()
    const relevant = records.filter((row) => ['实验记录', '任务完成事件', '文献精读', '主题汇报'].includes(row.recordType))
    const sourceHashes: Record<string, string> = {}
    const facts = []
    for (const row of relevant) {
      const file = await this.vault.read(row.path); if (!file) continue
      sourceHashes[row.id] = file.hash
      facts.push({ type: row.recordType, id: row.id, title: row.title, status: row.status })
    }
    const title = period === '周' ? `周报-${today()}` : period === '月' ? `月报-${today().slice(0, 7)}` : `年报-${today().slice(0, 4)}`
    const created = await this.workspace.createRecord('科研总结', { title, fields: { 周期类型: period, 状态: '已完成', 来源哈希: sourceHashes }, body: '' })
    const id = String(created.record.总结编号)
    const snapshot: SummarySnapshot = { id, period, generatedAt: new Date().toISOString(), sourceHashes, facts }
    await this.workspace.saveSection({ recordType: '科研总结', recordId: id, section: 'record', value: { record: created.record, body: JSON.stringify(snapshot, null, 2) }, expectedHash: created.hash })
    return snapshot
  }
}
