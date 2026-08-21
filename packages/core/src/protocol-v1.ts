import { randomUUID } from 'node:crypto'
import { basename, join } from 'node:path'
import matter from 'gray-matter'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import type { VaultRepository, VaultChange } from './index'
import { diffStructured } from './versioning/structured-diff'
import { nextPatchVersion } from './versioning/version-family'
import { hashText } from './index'

const root = '60_SciLoom数据/01_实验方案'
const draftRoot = `${root}/02_草稿`
const officialRoot = `${root}/01_正式版本`
const historyRoot = `${root}/03_历史版本`
const safe = (value: string): string => value.trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 80) || '未命名方案'
const todayLocal = (): string => { const now = new Date(); return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}` }

export interface ProtocolStepV1 {
  记录类型: '实验方案步骤'
  模式版本: 1
  步骤GUID: string
  前序步骤GUID: string | null
  顺序: number
  章节: string
  步骤备注: string
  组件: Array<Record<string, unknown>>
  body: string
  path?: string
}

export interface ProtocolDraftV1 {
  记录类型: '实验方案'
  模式版本: 1
  方案编号: string
  标题: string
  标签: string[]
  摘要: string
  版本: string
  状态: '草稿'
  正式方案编号?: string
  正式文件名?: string
  正式状态: '未发布' | '当前'
  创建日期: string
  最后更新: string
  body: string
  steps: ProtocolStepV1[]
  path: string
}

export interface OfficialUpdatePreparation {
  token: string
  draftId: string
  officialId: string
  nextVersion: string
  baselineHash: string | null
  baselinePath: string | null
  ledgerHash: string | null
  ledgerValue: number
  draftHash: string
  changes: ReturnType<typeof diffStructured>
  expiresAt: number
}

export interface MaterialSummary { key: string; label: string; unit: string; total: number; occurrences: number }

const rootFilename = (id: string): string => `${safe(id)}.md`
const stepFilename = (step: ProtocolStepV1): string => `${String(step.顺序).padStart(3, '0')}_${step.步骤GUID}.md`
const ledgerPath = '60_SciLoom数据/09_系统与审计/编号账本/编号账本.yaml'
const canonicalPath = (path: string): string => path.replace(/[\\/]+/g, '/')
const draftHash = (draft: ProtocolDraftV1): string => hashText(JSON.stringify({
  标题: draft.标题,
  标签: draft.标签,
  摘要: draft.摘要,
  版本: draft.版本,
  正式方案编号: draft.正式方案编号 ?? null,
  正式文件名: draft.正式文件名 ?? null,
  body: draft.body,
  steps: draft.steps.map(({ path: _path, ...step }) => step)
}))

const protocolId = (id: string): string => id.trim().replace(/[^A-Za-z0-9_-]/g, '_')

const validateStableSteps = (steps: ProtocolStepV1[]): void => {
  const guids = new Set<string>()
  const componentGuids = new Set<string>()
  for (const step of steps) {
    if (!step.步骤GUID || guids.has(step.步骤GUID)) throw new Error(`步骤 GUID 重复：${step.步骤GUID}`)
    guids.add(step.步骤GUID)
    for (const component of step.组件) {
      const guid = String(component.组件GUID ?? '')
      if (!guid || componentGuids.has(guid)) throw new Error(`组件 GUID 重复：${guid}`)
      componentGuids.add(guid)
    }
  }
}

export class ProtocolV1Service {
  private readonly preparations = new Map<string, OfficialUpdatePreparation>()
  constructor(private readonly vault: VaultRepository) {}

  private rootPath(id: string): string { return `${draftRoot}/${safe(id)}/${rootFilename(id)}` }
  private stepPath(id: string, step: ProtocolStepV1): string { return `${draftRoot}/${safe(id)}/steps/${stepFilename(step)}` }

  async list(): Promise<Array<Pick<ProtocolDraftV1, '方案编号' | '标题' | '版本' | '状态' | '最后更新'> & { path: string; stepCount: number }>> {
    const paths = (await this.vault.listMarkdown(draftRoot)).map(canonicalPath)
    const roots = paths.filter((path) => path.split(/[\\/]/).length === draftRoot.split('/').length + 2)
    const rows = await Promise.all(roots.map(async (path) => {
      const file = await this.vault.read(path); if (!file) return null
      try {
        const data = matter(file.content).data as ProtocolDraftV1
        const steps = paths.filter((candidate) => candidate.startsWith(`${path.slice(0, path.lastIndexOf('/'))}/steps/`))
        return { 方案编号: String(data.方案编号), 标题: String(data.标题), 版本: String(data.版本 ?? '0.1.0'), 状态: '草稿' as const, 最后更新: String(data.最后更新 ?? ''), path, stepCount: steps.length }
      } catch { return null }
    }))
    return rows.filter((row): row is NonNullable<typeof row> => Boolean(row)).sort((a, b) => b.最后更新.localeCompare(a.最后更新))
  }

  async create(title: string, tags: string[] = []): Promise<ProtocolDraftV1> {
    const id = `DRAFT-${randomUUID().slice(0, 8).toUpperCase()}`
    const path = this.rootPath(id)
    const meta = { 记录类型: '实验方案', 模式版本: 1, 方案编号: id, 标题: title.trim() || '未命名方案', 标签: [...new Set(tags.map((tag) => tag.trim()).filter(Boolean))], 摘要: '', 版本: '0.1.0', 状态: '草稿', 正式状态: '未发布', 创建日期: todayLocal(), 最后更新: todayLocal() }
    await this.vault.transaction([{ path, content: matter.stringify('# 实验方案\n\n', meta), expectedHash: null }])
    return this.get(id)
  }

  async createRevision(officialId: string): Promise<ProtocolDraftV1> {
    const official = (await this.listOfficial()).find((item) => item.id === officialId)
    if (!official) throw new Error(`找不到正式方案：${officialId}`)
    const file = await this.vault.read(official.path); if (!file) throw new Error(`找不到正式方案文件：${officialId}`)
    const parsed = matter(file.content)
    const data = parsed.data as Record<string, unknown>
    const id = `${officialId}-DRAFT`
    const path = this.rootPath(id)
    const meta = { 记录类型: '实验方案', 模式版本: 1, 方案编号: id, 标题: String(data.标题 ?? officialId), 标签: Array.isArray(data.标签) ? data.标签 : [], 摘要: String(data.摘要 ?? ''), 版本: String(data.版本 ?? '1.0.0'), 状态: '草稿', 正式方案编号: officialId, 正式文件名: basename(official.path), 正式状态: '当前', 创建日期: todayLocal(), 最后更新: todayLocal() }
    const steps = Array.isArray(data.步骤快照) ? data.步骤快照 as Array<Record<string, unknown>> : []
    const changes: VaultChange[] = [{ path, content: matter.stringify(parsed.content, meta), expectedHash: null }]
    for (const [index, step] of steps.entries()) {
      const guid = String(step.步骤GUID ?? randomUUID())
      changes.push({ path: this.stepPath(id, { ...(step as unknown as ProtocolStepV1), 步骤GUID: guid, 顺序: index + 1, 前序步骤GUID: index ? String(steps[index - 1].步骤GUID ?? '') : null, body: String(step.body ?? '') }), content: matter.stringify(String(step.body ?? ''), { ...step, 步骤GUID: guid, 顺序: index + 1, 前序步骤GUID: index ? String(steps[index - 1].步骤GUID ?? '') : null }), expectedHash: null })
    }
    await this.vault.transaction(changes)
    return this.get(id)
  }

  async get(id: string): Promise<ProtocolDraftV1> {
    const path = this.rootPath(protocolId(id))
    const rootFile = await this.vault.read(path); if (!rootFile) throw new Error(`找不到实验方案草稿：${id}`)
    const parsed = matter(rootFile.content)
    const steps = (await Promise.all((await this.vault.listMarkdown(`${draftRoot}/${safe(id)}/steps`)).map(canonicalPath).map(async (stepPath): Promise<(ProtocolStepV1 & { path: string }) | null> => {
      const file = await this.vault.read(stepPath); if (!file) return null
      const data = matter(file.content).data as ProtocolStepV1
      return { ...data, body: matter(file.content).content, path: stepPath }
    }))).filter((step): step is ProtocolStepV1 & { path: string } => Boolean(step)).sort((a, b) => a.顺序 - b.顺序)
    return { ...(parsed.data as ProtocolDraftV1), body: parsed.content, steps, path }
  }

  async saveDraft(id: string, input: Pick<ProtocolDraftV1, '标题' | '标签' | '摘要' | 'body'> & { steps: ProtocolStepV1[] }): Promise<ProtocolDraftV1> {
    const current = await this.get(id)
    validateStableSteps(input.steps)
    const normalized = input.steps.map((step, index) => ({ ...step, 顺序: index + 1, 前序步骤GUID: index ? input.steps[index - 1].步骤GUID : null }))
    const { body: _currentBody, steps: _currentSteps, path: _currentPath, ...currentMeta } = current
    const nextRoot = { ...currentMeta, 标题: input.标题.trim() || current.标题, 标签: input.标签, 摘要: input.摘要, 最后更新: todayLocal() }
    const changes: VaultChange[] = [{ path: current.path, content: matter.stringify(input.body, nextRoot), expectedHash: (await this.vault.read(current.path))?.hash ?? null }]
    const oldPaths = (await this.vault.listMarkdown(`${draftRoot}/${safe(id)}/steps`)).map(canonicalPath)
    const nextPaths = new Set(normalized.map((step) => canonicalPath(this.stepPath(id, step))))
    for (const oldPath of oldPaths) if (!nextPaths.has(canonicalPath(oldPath))) changes.push({ path: oldPath, content: null, expectedHash: (await this.vault.read(oldPath))?.hash ?? null })
    for (const step of normalized) {
      const path = this.stepPath(id, step)
      const existing = await this.vault.read(path)
      const { body: _body, path: _path, ...stepMeta } = step
      changes.push({ path, content: matter.stringify(step.body, stepMeta), expectedHash: existing?.hash ?? null })
    }
    await this.vault.transaction(changes)
    return this.get(id)
  }

  async aggregateMaterials(id: string): Promise<MaterialSummary[]> {
    const draft = await this.get(id)
    const grouped = new Map<string, MaterialSummary>()
    for (const step of draft.steps) for (const component of step.组件) {
      const type = String(component.类型 ?? '')
      if (!['试剂', '用量', '浓度'].includes(type)) continue
      const label = String(component.标签 ?? component.引用 ?? '').trim()
      if (!label) continue
      const unit = String(component.单位 ?? '').trim()
      const key = `${label}\u0000${unit}`
      const raw = Number(String(component.数值 ?? '').replace(',', '.'))
      const amount = Number.isFinite(raw) ? raw : 0
      const current = grouped.get(key) ?? { key, label, unit, total: 0, occurrences: 0 }
      current.total += amount
      current.occurrences += 1
      grouped.set(key, current)
    }
    return [...grouped.values()].sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'))
  }

  async scaleSteps(id: string, factor: number): Promise<ProtocolDraftV1> {
    if (!Number.isFinite(factor) || factor <= 0) throw new Error('方案批量缩放倍数必须大于 0')
    const draft = await this.get(id)
    const steps = draft.steps.map((step) => ({ ...step, 组件: step.组件.map((component) => {
      const raw = Number(String(component.数值 ?? '').replace(',', '.'))
      return Number.isFinite(raw) && String(component.数值 ?? '').trim() ? { ...component, 数值: String(raw * factor) } : component
    }) }))
    return this.saveDraft(id, { 标题: draft.标题, 标签: draft.标签, 摘要: draft.摘要, body: draft.body, steps })
  }

  async copySteps(sourceId: string, targetId: string, stepGuids?: string[]): Promise<ProtocolDraftV1> {
    const source = await this.get(sourceId)
    const target = await this.get(targetId)
    const selected = stepGuids?.length ? source.steps.filter((step) => stepGuids.includes(step.步骤GUID)) : source.steps
    const idMap = new Map(selected.map((step) => [step.步骤GUID, randomUUID()]))
    const offset = target.steps.length
    const copied = selected.map((step, index) => {
      const jump = (step as ProtocolStepV1 & { 跳转到?: string }).跳转到
      const copiedStep = { ...step, 步骤GUID: idMap.get(step.步骤GUID)!, 前序步骤GUID: index ? idMap.get(selected[index - 1].步骤GUID) ?? null : target.steps.at(-1)?.步骤GUID ?? null, 顺序: offset + index + 1, 组件: step.组件.map((component) => ({ ...component, 组件GUID: randomUUID() })) }
      return jump ? { ...copiedStep, 跳转到: idMap.get(jump) } : copiedStep
    })
    return this.saveDraft(targetId, { 标题: target.标题, 标签: target.标签, 摘要: target.摘要, body: target.body, steps: [...target.steps, ...copied] })
  }

  async prepareOfficialUpdate(id: string): Promise<OfficialUpdatePreparation> {
    const draft = await this.get(id)
    const ledger = await this.vault.read(ledgerPath)
    let ledgerData: Record<string, unknown> = {}
    if (ledger) ledgerData = (parseYaml(ledger.content) as Record<string, unknown>) ?? {}
    const ledgerValue = Number(ledgerData.PROT ?? 0)
    const officialId = draft.正式方案编号 ?? `PROT-${String(ledgerValue + 1).padStart(3, '0')}`
    const officialRow = (await this.listOfficial()).find((item) => item.id === officialId)
    const official = officialRow ? await this.vault.read(officialRow.path) : null
    const history = (await this.vault.listMarkdown(historyRoot)).map(canonicalPath)
    const historyRows = await Promise.all(history.map(async (path) => { const file = await this.vault.read(path); if (!file) return null; const data = matter(file.content).data as Record<string, unknown>; return String(data.方案编号 ?? '') === officialId ? { familyId: officialId, version: String(data.版本 ?? '1.0.0'), path, hash: file.hash, isLatest: false } : null }))
    const currentRows = officialRow && official ? [{ familyId: officialId, version: String(matter(official.content).data.版本 ?? '1.0.0'), path: officialRow.path, hash: official.hash, isLatest: true }] : []
    const versions = [...currentRows, ...historyRows.filter((row): row is NonNullable<typeof row> => Boolean(row))]
    const currentBody = official ? matter(official.content).content : ''
    const nextVersion = official || versions.length ? nextPatchVersion(versions, officialId) : '1.0.0'
    const preparation: OfficialUpdatePreparation = { token: randomUUID(), draftId: id, officialId, nextVersion, baselineHash: official?.hash ?? null, baselinePath: officialRow?.path ?? null, ledgerHash: ledger?.hash ?? null, ledgerValue, draftHash: draftHash(draft), changes: diffStructured({ body: currentBody }, { body: draft.body, steps: draft.steps }), expiresAt: Date.now() + 10 * 60 * 1000 }
    this.preparations.set(preparation.token, preparation)
    return preparation
  }

  async confirmOfficialUpdate(token: string): Promise<{ path: string; version: string; hash: string }> {
    const preparation = this.preparations.get(token)
    if (!preparation || preparation.expiresAt < Date.now()) throw new Error('正式更新确认令牌已失效')
    this.preparations.delete(token)
    const draft = await this.get(preparation.draftId)
    if (draftHash(draft) !== preparation.draftHash) throw new Error('草稿内容已变化，请重新准备正式更新')
    const current = preparation.baselinePath ? await this.vault.read(preparation.baselinePath) : null
    if ((current?.hash ?? null) !== preparation.baselineHash) throw new Error('正式方案基线已变化，请重新准备更新')
    const ledger = await this.vault.read(ledgerPath)
    const ledgerData = ledger ? ((parseYaml(ledger.content) as Record<string, unknown>) ?? {}) : {}
    if (!draft.正式方案编号 && (ledger?.hash ?? null) !== preparation.ledgerHash) throw new Error('正式方案编号账本已变化，请重新准备更新')
    if (!draft.正式方案编号 && Number(ledgerData.PROT ?? 0) !== preparation.ledgerValue) throw new Error('正式方案编号已被占用，请重新准备更新')
    const body = `# ${draft.标题}\n\n${draft.body.trim()}\n\n## 步骤\n\n${draft.steps.map((step) => `### ${step.顺序}. ${step.章节}\n\n${step.body.trim()}`).join('\n\n')}`
    const officialFilename = `方案_${preparation.officialId}-v${preparation.nextVersion}_${safe(draft.标题)}.md`
    const target = `${officialRoot}/${officialFilename}`
    const content = matter.stringify(body, { 记录类型: '实验方案', 模式版本: 1, 方案编号: preparation.officialId, 标题: draft.标题, 标签: draft.标签, 版本: preparation.nextVersion, 状态: '标准', 最后更新: todayLocal(), 来源草稿: draft.方案编号, 步骤快照: draft.steps.map(({ path: _path, ...step }) => step) })
    const changes: VaultChange[] = []
    if (current && preparation.baselinePath) changes.push({ path: `${historyRoot}/${basename(preparation.baselinePath)}`, content: current.content, expectedHash: null })
    if (current && preparation.baselinePath && preparation.baselinePath !== target) changes.push({ path: preparation.baselinePath, content: null, expectedHash: current.hash })
    changes.push({ path: target, content, expectedHash: current && preparation.baselinePath === target ? preparation.baselineHash : null })
    if (!draft.正式方案编号) changes.push({ path: ledgerPath, content: stringifyYaml({ ...ledgerData, PROT: preparation.ledgerValue + 1 }), expectedHash: preparation.ledgerHash })
    const rootFile = await this.vault.read(draft.path)
    if (rootFile) changes.push({ path: draft.path, content: null, expectedHash: rootFile.hash })
    for (const step of draft.steps) if (step.path) {
      const stepFile = await this.vault.read(step.path)
      if (stepFile) changes.push({ path: step.path, content: null, expectedHash: stepFile.hash })
    }
    await this.vault.transaction(changes)
    const saved = await this.vault.read(target); if (!saved) throw new Error('正式方案写入失败')
    return { path: target, version: preparation.nextVersion, hash: hashText(saved.content) }
  }

  async listOfficial(): Promise<Array<{ id: string; path: string; version: string }>> {
    const paths = await this.vault.listMarkdown(officialRoot)
    const rows = await Promise.all(paths.map(async (path) => { const file = await this.vault.read(path); if (!file) return null; const data = matter(file.content).data as Record<string, unknown>; return { id: String(data.方案编号 ?? ''), path, version: String(data.版本 ?? '') } }))
    return rows.filter((row): row is NonNullable<typeof row> => Boolean(row?.id))
  }

  async getOfficial(familyId: string, version: string): Promise<{ record: Record<string, unknown>; body: string; path: string; hash: string; modifiedAt: number; schemaVersion: number }> {
    const paths = [...await this.vault.listMarkdown(officialRoot), ...await this.vault.listMarkdown(historyRoot)].map(canonicalPath)
    for (const path of paths) {
      const file = await this.vault.read(path); if (!file) continue
      const parsed = matter(file.content)
      const record = parsed.data as Record<string, unknown>
      if (String(record.方案编号 ?? '') !== familyId || String(record.版本 ?? '') !== version) continue
      return { record, body: parsed.content, path, hash: file.hash, modifiedAt: file.modifiedAt, schemaVersion: Number(record.模式版本 ?? 1) }
    }
    throw new Error(`找不到正式方案快照：${familyId} v${version}`)
  }

  async exportOfficialMarkdown(familyId: string, version: string): Promise<string> {
    const snapshot = await this.getOfficial(familyId, version)
    return `# ${String(snapshot.record.标题 ?? snapshot.record.title ?? familyId)}\n\n${snapshot.body.trim()}\n`
  }

  async exportJson(id: string): Promise<string> { return JSON.stringify(await this.get(id), null, 2) }

  async exportMarkdown(id: string): Promise<string> {
    const draft = await this.get(id)
    return `# ${draft.标题}\n\n${draft.body.trim()}\n\n## 材料与步骤\n\n${draft.steps.map((step) => `### ${step.顺序}. ${step.章节}\n\n${step.body.trim()}\n\n${step.组件.map((component) => `- ${String(component.标签 ?? '')}: ${String(component.数值 ?? '')} ${String(component.单位 ?? '')}`.trim()).join('\n')}`).join('\n\n')}`
  }
}
