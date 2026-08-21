import { randomUUID } from 'node:crypto'
import { basename, join, normalize } from 'node:path'
import matter from 'gray-matter'
import type { VaultChange, VaultRepository } from '@sciloom/core'
import { hashText, today } from '@sciloom/core'
import { bundleId, protocolBundleSchema, protocolStepSchema, protocolTrashSchema, type ProtocolBundleMeta, type ProtocolStep, type StepComponent } from '@sciloom/schemas'
import { listPilots as listPilotLoadStates, loadPilot as loadPilotBundle, type PilotId, type PilotLoadResult, type PilotLoadState } from './migration'

const workspace = join('02_待处理区', '06_Protocol工作区')
const confirmedDirectory = join('01_正式知识库', '01_实验方案库', '01_已确认方案')
const historyDirectory = join('90_后台档案与日志', '04_历史版本', 'SciLoom发布')
const trashDirectory = join('90_后台档案与日志', '04_历史版本', 'SciLoom回收站')
const identifierPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const protocolFilename = (id: string) => `protocol_${id}.md`
const stamp = () => new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14)
const assertIdentifier = (value: string) => {
  const id = value.trim()
  if (!identifierPattern.test(id) || id.includes('..')) throw new Error(`编号格式无效：${value}`)
  return id
}
const safeFilenamePart = (title: string) => {
  const value = title.trim().replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').slice(0, 80)
  if (!value || value === '.' || value === '..') throw new Error('标题无法生成安全正式文件名')
  return value
}
const section = (body: string, name: string, next?: string) => body.match(new RegExp(`## ${name}\\n([\\s\\S]*?)(?=## ${next ?? '[^\\n]+'}|$)`))?.[1].trim() ?? ''
const normalizeTags = (tags: string[] = []) => [...new Set(tags.map((tag) => tag.trim()).filter(Boolean))]
const nextPatch = (version: string) => {
  const parts = version.split('.')
  if (!parts.every((part) => /^\d+$/.test(part)) || parts.length < 2 || parts.length > 3) throw new Error(`正式版本格式无效：${version}`)
  if (parts.length === 2) return `${parts[0]}.${parts[1]}.1`
  return `${parts[0]}.${parts[1]}.${Number(parts[2]) + 1}`
}

export type ProtocolSummary = ProtocolBundleMeta & { id: string; path: string; stepCount: number }
export type ProtocolDetail = ProtocolSummary & { introduction: string; guidelines: string; materials: string; steps: Array<ProtocolStep & { body: string; path: string }> }
export type ConfirmedProtocolSummary = { id: string; path: string; 标题: string; 方案编号: string; 版本: string; 状态: '标准'; 最后更新: string; 标签: string[]; 来源列表: string[] }
export type ConfirmedProtocolDetail = ConfirmedProtocolSummary & { body: string; headings: Array<{ depth: number; title: string; anchor: string }>; meta: Record<string, unknown> }
export type ProtocolTrashItem = z.infer<typeof protocolTrashSchema> & { trashId: string; path: string; files: string[] }
export interface CreateProtocolInput { title: string; tags?: string[]; id?: string }
export interface SaveDraftInput { root: Pick<ProtocolDetail, '标题' | '标签' | '总体备注' | 'introduction' | 'guidelines' | 'materials'>; steps: Array<ProtocolStep & { body: string; path?: string }> }

// z is only needed for the exported inferred type without leaking an app-local schema.
import { z } from 'zod'

export class ProtocolService {
  constructor(private readonly vault: VaultRepository) {}
  private rootPath(id: string) { return join(workspace, assertIdentifier(id), protocolFilename(assertIdentifier(id))) }
  private stepPath(id: string, order: number, guid: string) { return join(workspace, assertIdentifier(id), 'steps', `${String(order).padStart(3, '0')}_${guid}.md`) }
  private trashRoot(trashId: string) { return join(trashDirectory, trashId) }
  async listPilots(): Promise<PilotLoadState[]> { return listPilotLoadStates(this.vault) }
  async loadPilot(id: PilotId): Promise<PilotLoadResult> { return loadPilotBundle(this.vault, id) }

  async list(): Promise<ProtocolSummary[]> {
    const paths = await this.vault.listMarkdown(workspace)
    const roots = paths.filter((path) => basename(path).startsWith('protocol_'))
    const rows = await Promise.all(roots.map(async (path) => {
      const file = await this.vault.read(path); if (!file) return null
      const parsed = protocolBundleSchema.safeParse(matter(file.content).data); if (!parsed.success) return null
      const id = bundleId(parsed.data)
      const prefix = normalize(join(workspace, id, 'steps')).replaceAll('\\', '/') + '/'
      return { ...parsed.data, id, path, stepCount: paths.filter((item) => normalize(item).replaceAll('\\', '/').startsWith(prefix)).length }
    }))
    return rows.filter((row): row is ProtocolSummary => Boolean(row)).sort((a, b) => b.最后更新.localeCompare(a.最后更新))
  }

  async listConfirmed(): Promise<ConfirmedProtocolSummary[]> {
    const seen = new Set<string>()
    const confirmedPrefix = normalize(confirmedDirectory).replaceAll('\\', '/') + '/'
    const rows = await Promise.all((await this.vault.listMarkdown()).filter((path) => normalize(path).replaceAll('\\', '/').startsWith(confirmedPrefix)).map(async (path) => {
      const file = await this.vault.read(path); if (!file) return null
      const meta = matter(file.content).data as Record<string, unknown>
      const numeric = basename(path).match(/_(\d{3,})\.md$/)?.[1]
      const rawId = typeof meta['方案编号'] === 'string' ? meta['方案编号'] : typeof meta['Protocol编号'] === 'string' ? meta['Protocol编号'] : numeric ? `BIO-${numeric}` : null
      const rawTitle = typeof meta['标题'] === 'string' ? meta['标题'] : typeof meta['title'] === 'string' ? meta['title'] : null
      if (!rawId || !rawTitle) return null
      const id = assertIdentifier(rawId); if (seen.has(id)) throw new Error(`已确认方案编号重复：${id}`); seen.add(id)
      return { id, path, 标题: rawTitle, 方案编号: id, 版本: typeof meta['版本'] === 'string' ? meta['版本'] : '未标注', 状态: '标准' as const, 最后更新: typeof meta['最后更新'] === 'string' ? meta['最后更新'] : '', 标签: Array.isArray(meta['标签']) ? meta['标签'].filter((x): x is string => typeof x === 'string') : [], 来源列表: Array.isArray(meta['来源列表']) ? meta['来源列表'].filter((x): x is string => typeof x === 'string') : [] }
    }))
    return rows.filter((row): row is ConfirmedProtocolSummary => Boolean(row)).sort((a, b) => a.方案编号.localeCompare(b.方案编号, 'zh-CN'))
  }
  async getConfirmed(id: string): Promise<ConfirmedProtocolDetail> {
    const record = (await this.listConfirmed()).find((item) => item.id === assertIdentifier(id)); if (!record) throw new Error(`找不到正式实验方案：${id}`)
    const file = await this.vault.read(record.path); if (!file) throw new Error(`找不到正式文件：${record.path}`)
    const parsed = matter(file.content)
    const headings = parsed.content.split(/\r?\n/).flatMap((line, index) => { const match = line.match(/^(#{1,6})\s+(.+?)\s*$/); return match ? [{ depth: match[1].length, title: match[2], anchor: `section-${index + 1}` }] : [] })
    return { ...record, body: parsed.content, headings, meta: parsed.data as Record<string, unknown> }
  }

  async create(input: CreateProtocolInput): Promise<ProtocolDetail> {
    if (!input.title.trim()) throw new Error('标题不能为空')
    const id = assertIdentifier(input.id?.trim() || `PROT-${new Date().getFullYear()}-${randomUUID().slice(0, 6).toUpperCase()}`)
    const path = this.rootPath(id); if (await this.vault.read(path)) throw new Error(`记录编号已存在：${id}`)
    const meta: ProtocolBundleMeta = { 记录类型: 'Protocol', 模式版本: 2, Protocol编号: id, 标题: input.title.trim(), 标签: normalizeTags(input.tags), 总体备注: '', 版本: '0.1.0', 状态: '草稿', 正式状态: '未发布', 创建日期: today(), 最后更新: today(), 来源列表: [] }
    await this.vault.transaction([{ path, content: this.renderRoot(meta, '', '', ''), expectedHash: null }]); await this.vault.appendDailyLog('创建 Protocol 草稿', [path]); return this.get(id)
  }
  async get(id: string): Promise<ProtocolDetail> {
    const path = this.rootPath(id); const root = await this.vault.read(path); if (!root) throw new Error(`找不到 Protocol：${id}`)
    const parsed = matter(root.content); const meta = protocolBundleSchema.parse(parsed.data); if (bundleId(meta) !== id) throw new Error('Protocol 编号与路径不一致')
    const steps = (await Promise.all((await this.vault.listMarkdown(join(workspace, id, 'steps'))).map(async (stepPath) => {
      const file = await this.vault.read(stepPath); if (!file) return null; const parsedStep = matter(file.content); const item = protocolStepSchema.safeParse(parsedStep.data)
      return item.success ? { ...item.data, body: parsedStep.content.trim(), path: stepPath } : null
    }))).filter((item): item is ProtocolDetail['steps'][number] => Boolean(item)).sort((a, b) => a.顺序 - b.顺序)
    this.validateStepGraph(steps)
    return { ...meta, id, path, stepCount: steps.length, introduction: section(parsed.content, '说明', '执行前准备'), guidelines: section(parsed.content, '执行前准备', '材料'), materials: section(parsed.content, '材料'), steps }
  }
  async saveDraft(id: string, input: SaveDraftInput): Promise<ProtocolDetail> {
    const current = await this.get(id)
    const { changes, normalized } = await this.buildDraftChanges(current, input)
    await this.vault.transaction(changes); await this.vault.appendDailyLog('保存 Protocol 草稿', [current.path, ...normalized.map((step) => this.stepPath(id, step.顺序, step.步骤GUID))]); return this.get(id)
  }
  async updateRoot(id: string, root: SaveDraftInput['root']): Promise<ProtocolDetail> { const detail = await this.get(id); return this.saveDraft(id, { root, steps: detail.steps }) }
  async insertStep(id: string, input: { beforeGuid?: string; afterGuid?: string } = {}): Promise<ProtocolDetail> {
    const detail = await this.get(id); if (input.beforeGuid && !detail.steps.some((step) => step.步骤GUID === input.beforeGuid)) throw new Error('插入目标步骤不存在'); if (input.afterGuid && !detail.steps.some((step) => step.步骤GUID === input.afterGuid)) throw new Error('插入目标步骤不存在')
    const at = input.beforeGuid ? detail.steps.findIndex((step) => step.步骤GUID === input.beforeGuid) : input.afterGuid ? detail.steps.findIndex((step) => step.步骤GUID === input.afterGuid) + 1 : detail.steps.length
    const step: ProtocolStep & { body: string; path: string } = { 记录类型: 'Protocol步骤', 模式版本: 2, 步骤GUID: randomUUID(), 前序步骤GUID: null, 顺序: at + 1, 状态: '草稿', 章节: '新步骤', 步骤备注: '', 组件: [], body: '## 操作\n\n填写此步骤的操作说明。', path: '' }
    const steps = [...detail.steps]; steps.splice(at, 0, step); return this.saveDraft(id, { root: this.rootInput(detail), steps })
  }
  async addStep(id: string): Promise<ProtocolDetail> { return this.insertStep(id) }
  async reorderSteps(id: string, orderedGuids: string[]): Promise<ProtocolDetail> {
    const detail = await this.get(id); if (orderedGuids.length !== detail.steps.length || new Set(orderedGuids).size !== orderedGuids.length) throw new Error('步骤排序不完整')
    const byGuid = new Map(detail.steps.map((step) => [step.步骤GUID, step])); const steps = orderedGuids.map((guid, index) => { const step = byGuid.get(guid); if (!step) throw new Error('步骤排序包含无效 GUID'); return { ...step, 顺序: index + 1, 前序步骤GUID: index ? orderedGuids[index - 1] : null } }); return this.saveDraft(id, { root: this.rootInput(detail), steps })
  }
  async updateStep(id: string, step: ProtocolStep & { body: string; path?: string }): Promise<ProtocolDetail> { const detail = await this.get(id); if (!detail.steps.some((item) => item.步骤GUID === step.步骤GUID)) throw new Error('步骤不属于当前 Protocol'); return this.saveDraft(id, { root: this.rootInput(detail), steps: detail.steps.map((item) => item.步骤GUID === step.步骤GUID ? { ...step, path: item.path } : item) }) }

  async updateOfficial(id: string): Promise<ConfirmedProtocolSummary> {
    const detail = await this.get(id); if (detail.正式状态 === '已移入回收站') throw new Error('正式方案位于回收站，请先恢复后更新')
    const records = await this.listConfirmed(); let officialId = detail.正式方案编号; let filename = detail.正式文件名; let version: string
    if (!officialId || !filename) { const values = records.map((record) => Number(record.id.match(/^BIO-(\d+)$/)?.[1] ?? 0)); officialId = `BIO-${String(Math.max(0, ...values) + 1).padStart(3, '0')}`; filename = `方案_${safeFilenamePart(detail.标题)}_${officialId.slice(-3)}.md`; version = '1.0.0' } else { officialId = assertIdentifier(officialId); filename = basename(filename); const bound = await this.vault.read(join(confirmedDirectory, filename)); if (!bound) throw new Error(`绑定的正式方案不存在：${officialId}`); const boundMeta = matter(bound.content).data as Record<string, unknown>; if (boundMeta['方案编号'] !== officialId) throw new Error('正式方案编号与正式文件名冲突'); version = nextPatch(String(boundMeta['版本'] ?? '')) }
    const target = join(confirmedDirectory, filename); const current = await this.vault.read(target); if (current && !current.content.includes(`方案编号: ${officialId}`)) throw new Error(`正式文件冲突：${filename}`)
    const meta = protocolBundleSchema.parse({ ...detail, 版本: version, 正式方案编号: officialId, 正式文件名: filename, 正式状态: '当前', 最后更新: today() }); const root = this.renderRoot(meta, detail.introduction, detail.guidelines, detail.materials); const body = this.compileDetail({ ...detail, ...meta }, officialId, version)
    const changes: VaultChange[] = []; if (current) changes.push({ path: join(historyDirectory, `${filename.replace(/\.md$/i, '')}_升级前_${stamp()}_${randomUUID().slice(0, 4)}.md`), content: current.content, expectedHash: null }); changes.push({ path: target, content: body, expectedHash: current?.hash ?? null }, { path: detail.path, content: root, expectedHash: (await this.vault.read(detail.path))?.hash ?? null })
    await this.vault.transaction(changes); await this.vault.appendDailyLog('APP 更新 Protocol 正式版本', [target, detail.path]); return { id: officialId, path: target, 标题: detail.标题, 方案编号: officialId, 版本: version, 状态: '标准', 最后更新: today(), 标签: detail.标签, 来源列表: detail.来源列表 }
  }
  async exportJson(id: string): Promise<string> { return JSON.stringify(await this.get(id), null, 2) }
  async importJson(serialized: string): Promise<ProtocolDetail> {
    const source = JSON.parse(serialized) as ProtocolDetail
    if (!source.标题?.trim() || !Array.isArray(source.steps)) throw new Error('JSON 中缺少有效的 Protocol 标题或步骤')
    const guidMap = new Map(source.steps.map((step) => [step.步骤GUID, randomUUID()]))
    const importedSteps = source.steps.map((step, index) => {
      const mappedJump = step.跳转到 ? guidMap.get(step.跳转到) : undefined
      if (step.跳转到 && !mappedJump) throw new Error(`JSON 中的步骤跳转目标无效：${step.跳转到}`)
      return {
        ...step,
        步骤GUID: guidMap.get(step.步骤GUID)!,
        顺序: index + 1,
        前序步骤GUID: null,
        ...(mappedJump ? { 跳转到: mappedJump } : { 跳转到: undefined }),
        组件: step.组件.map((component) => ({ ...component, 组件GUID: randomUUID() }))
      }
    })
    const id = `${source.id || 'PROT'}-IMPORT-${randomUUID().slice(0, 6).toUpperCase()}`
    const detail = await this.create({ title: source.标题, tags: source.标签, id })
    return this.saveDraft(id, { root: { ...this.rootInput(detail), 标题: source.标题, 标签: source.标签, 总体备注: source.总体备注, introduction: source.introduction, guidelines: source.guidelines, materials: source.materials }, steps: importedSteps })
  }
  async compile(id: string, _targetFilename?: string): Promise<string> { const detail = await this.get(id); return this.compileDetail(detail, detail.正式方案编号 ?? detail.id, detail.版本) }
  async exportPdf(id: string): Promise<string> { return this.compile(id) }

  async trash(input: { scope: 'draft' | 'confirmed' | 'step'; id: string; stepGuid?: string }): Promise<ProtocolTrashItem> {
    const trashId = `TRASH-${stamp()}-${randomUUID().slice(0, 6).toUpperCase()}`
    const targetRoot = this.trashRoot(trashId)
    const manifest = join(targetRoot, '回收项.md')
    let sourceFiles: string[] = []
    let originalPath = ''
    let rootMeta: Record<string, unknown> = {}
    let relationship: Record<string, unknown> = {}
    let rawFiles: Array<{ path: string; raw: NonNullable<Awaited<ReturnType<VaultRepository['readRaw']>>> }> = []
    let changes: VaultChange[] = []

    if (input.scope === 'step') {
      const detail = await this.get(input.id)
      const step = detail.steps.find((item) => item.步骤GUID === input.stepGuid)
      if (!step) throw new Error('待删除步骤不存在')
      const raw = await this.vault.readRaw(step.path)
      if (!raw) throw new Error('待删除步骤读取失败')
      sourceFiles = [step.path]
      rawFiles = [{ path: step.path, raw }]
      originalPath = step.path
      rootMeta = { Protocol编号: detail.id, 步骤GUID: step.步骤GUID }
      relationship = {
        原顺序: step.顺序,
        前序步骤GUID: step.前序步骤GUID,
        跳转到: step.跳转到 ?? '',
        被指向步骤: detail.steps.filter((item) => item.跳转到 === step.步骤GUID).map((item) => item.步骤GUID)
      }
      const next = detail.steps[step.顺序]
      const remaining = detail.steps
        .filter((item) => item.步骤GUID !== step.步骤GUID)
        .map((item) => ({ ...item, 跳转到: item.跳转到 === step.步骤GUID ? next?.步骤GUID : item.跳转到 }))
      changes = (await this.buildDraftChanges(detail, { root: this.rootInput(detail), steps: remaining })).changes
    } else if (input.scope === 'draft') {
      const detail = await this.get(input.id)
      sourceFiles = await this.vault.listFiles(join(workspace, detail.id))
      originalPath = join(workspace, detail.id)
      rootMeta = { Protocol编号: detail.id }
      relationship = { 正式方案编号: detail.正式方案编号 ?? '', 正式文件名: detail.正式文件名 ?? '' }
      rawFiles = (await Promise.all(sourceFiles.map(async (path) => ({ path, raw: await this.vault.readRaw(path) })))).filter((item): item is { path: string; raw: NonNullable<typeof item.raw> } => Boolean(item.raw))
      if (rawFiles.length !== sourceFiles.length) throw new Error('回收文件读取失败')
      changes = rawFiles.map((item) => ({ path: item.path, content: null, expectedHash: item.raw.hash }))
    } else {
      const record = (await this.listConfirmed()).find((item) => item.id === assertIdentifier(input.id))
      if (!record) throw new Error('待删除正式方案不存在')
      const raw = await this.vault.readRaw(record.path)
      if (!raw) throw new Error('待删除正式文件不存在')
      sourceFiles = [record.path]
      rawFiles = [{ path: record.path, raw }]
      originalPath = record.path
      rootMeta = { Protocol编号: record.id }
      relationship = { 方案编号: record.id, 版本: record.版本 }
      changes = [
        { path: join(historyDirectory, `${basename(record.path).replace(/\.md$/i, '')}_删除前_${stamp()}_${randomUUID().slice(0, 4)}.md`), content: raw.content, expectedHash: null },
        { path: record.path, content: null, expectedHash: raw.hash }
      ]
      const binding = (await this.list()).find((item) => item.正式方案编号 === record.id)
      if (binding) {
        const detail = await this.get(binding.id)
        const rootFile = await this.vault.read(detail.path)
        if (!rootFile) throw new Error('关联草稿根文件不存在')
        const meta = protocolBundleSchema.parse({ ...matter(rootFile.content).data, 正式状态: '已移入回收站', 最后更新: today() })
        changes.push({ path: detail.path, content: this.renderRoot(meta, detail.introduction, detail.guidelines, detail.materials), expectedHash: rootFile.hash })
      }
    }

    const hash = hashText(rawFiles.map((item) => `${item.path}:${item.raw.hash}`).join('|'))
    const meta = protocolTrashSchema.parse({ 记录类型: 'Protocol回收项', 模式版本: 1, 回收编号: trashId, 范围: input.scope, 原路径: originalPath, 删除日期: today(), 删除哈希: hash, ...rootMeta, 关系快照: relationship, 状态: '已移入回收站' })
    changes.push({ path: manifest, content: matter.stringify(`# Protocol 回收项 ${trashId}\n\n可在 SciLoom 回收站恢复或永久清理。\n`, meta), expectedHash: null })
    for (const item of rawFiles) {
      const relative = normalize(item.path).replaceAll('\\', '/')
      changes.push({ path: join(targetRoot, 'files', relative), content: item.raw.content, expectedHash: null })
    }
    await this.vault.transaction(changes)
    await this.vault.appendDailyLog('移入 Protocol 回收站', [originalPath, manifest])
    return { ...meta, trashId, path: manifest, files: sourceFiles }
  }
  async listTrash(): Promise<ProtocolTrashItem[]> { const paths = await this.vault.listMarkdown(trashDirectory); const rows = await Promise.all(paths.filter((path) => basename(path) === '回收项.md').map(async (path) => { const file = await this.vault.read(path); if (!file) return null; const meta = protocolTrashSchema.safeParse(matter(file.content).data); if (!meta.success) return null; const root = dirnameOf(path); const files = (await this.vault.listFiles(join(root, 'files'))).map((item) => item.slice(join(root, 'files').length + 1)); return { ...meta.data, trashId: meta.data.回收编号, path, files } })); return rows.filter((row): row is ProtocolTrashItem => Boolean(row)).sort((a, b) => b.删除日期.localeCompare(a.删除日期)) }
  async restoreTrashItem(trashId: string): Promise<void> {
    const item = (await this.listTrash()).find((entry) => entry.trashId === trashId)
    if (!item) throw new Error('回收项不存在')
    const root = this.trashRoot(trashId)
    const storedFiles = await this.vault.listFiles(join(root, 'files'))
    const manifest = await this.vault.read(item.path)
    if (!manifest) throw new Error('回收项清单不存在')
    const changes: VaultChange[] = []

    if (item.范围 === 'step') {
      if (!item.Protocol编号 || storedFiles.length !== 1) throw new Error('步骤回收项结构无效')
      const stored = await this.vault.readRaw(storedFiles[0])
      if (!stored) throw new Error('回收步骤读取失败')
      const parsed = matter(stored.content.toString('utf8'))
      const restored = protocolStepSchema.parse(parsed.data)
      const detail = await this.get(item.Protocol编号)
      if (detail.steps.some((step) => step.步骤GUID === restored.步骤GUID)) throw new Error('步骤 GUID 已存在，无法恢复')
      const relationship = item.关系快照 as Record<string, unknown>
      const originalOrder = Number(relationship['原顺序'])
      const insertion = Number.isInteger(originalOrder) ? Math.min(Math.max(originalOrder - 1, 0), detail.steps.length) : detail.steps.length
      const jump = typeof relationship['跳转到'] === 'string' && detail.steps.some((step) => step.步骤GUID === relationship['跳转到']) ? relationship['跳转到'] : undefined
      const pointing = new Set(Array.isArray(relationship['被指向步骤']) ? relationship['被指向步骤'].filter((value): value is string => typeof value === 'string') : [])
      const steps = detail.steps.map((step) => pointing.has(step.步骤GUID) ? { ...step, 跳转到: restored.步骤GUID } : step)
      steps.splice(insertion, 0, { ...restored, ...(jump ? { 跳转到: jump } : { 跳转到: undefined }), body: parsed.content.trim(), path: '' })
      changes.push(...(await this.buildDraftChanges(detail, { root: this.rootInput(detail), steps })).changes)
    } else {
      for (const filePath of storedFiles) {
        const relative = filePath.slice(join(root, 'files').length + 1)
        const raw = await this.vault.readRaw(filePath)
        if (!raw) throw new Error('回收文件读取失败')
        if (await this.vault.readRaw(relative)) throw new Error(`恢复路径已被占用：${relative}`)
        changes.push({ path: relative, content: raw.content, expectedHash: null })
      }
      if (item.范围 === 'confirmed') {
        const draft = (await this.list()).find((entry) => entry.正式方案编号 === item.Protocol编号)
        if (draft) {
          const detail = await this.get(draft.id)
          const rootFile = await this.vault.read(detail.path)
          if (!rootFile) throw new Error('关联草稿根文件不存在')
          const meta = protocolBundleSchema.parse({ ...matter(rootFile.content).data, 正式状态: '当前', 最后更新: today() })
          changes.push({ path: detail.path, content: this.renderRoot(meta, detail.introduction, detail.guidelines, detail.materials), expectedHash: rootFile.hash })
        }
      }
    }

    for (const filePath of storedFiles) {
      const raw = await this.vault.readRaw(filePath)
      if (raw) changes.push({ path: filePath, content: null, expectedHash: raw.hash })
    }
    changes.push({ path: item.path, content: null, expectedHash: manifest.hash })
    await this.vault.transaction(changes)
    await this.vault.appendDailyLog('恢复 Protocol 回收项', [item.原路径])
  }
  async purgeTrashItem(trashId: string): Promise<void> { const item = (await this.listTrash()).find((entry) => entry.trashId === trashId); if (!item) throw new Error('回收项不存在'); const files = await this.vault.listFiles(this.trashRoot(trashId)); const changes: VaultChange[] = []; for (const file of files) { const raw = await this.vault.readRaw(file); if (raw) changes.push({ path: file, content: null, expectedHash: raw.hash }) } await this.vault.transaction(changes); await this.vault.appendDailyLog('永久清理 Protocol 回收项', [item.原路径]) }

  private async buildDraftChanges(current: ProtocolDetail, input: SaveDraftInput): Promise<{ changes: VaultChange[]; normalized: SaveDraftInput['steps'] }> {
    if (!input.root.标题.trim()) throw new Error('标题不能为空')
    const rootMeta = protocolBundleSchema.parse({ ...current, 标题: input.root.标题.trim(), 标签: normalizeTags(input.root.标签), 总体备注: input.root.总体备注 ?? '', 最后更新: today() })
    const ordered = [...input.steps]
      .map((item) => ({ ...item, 组件: item.组件.map((component) => ({ ...component, 组件GUID: component.组件GUID || randomUUID() })) }))
      .sort((a, b) => a.顺序 - b.顺序)
    const normalized = ordered.map((item, index) => ({ ...item, 顺序: index + 1, 前序步骤GUID: index ? ordered[index - 1].步骤GUID : null }))
    this.validateStepGraph(normalized)

    const rootRaw = await this.vault.read(current.path)
    if (!rootRaw) throw new Error('Protocol 根文件不存在')
    const changes: VaultChange[] = [{ path: current.path, content: this.renderRoot(rootMeta, input.root.introduction, input.root.guidelines, input.root.materials), expectedHash: rootRaw.hash }]
    const oldByGuid = new Map(current.steps.map((item) => [item.步骤GUID, item]))
    for (const step of normalized) {
      const old = oldByGuid.get(step.步骤GUID)
      const path = this.stepPath(current.id, step.顺序, step.步骤GUID)
      const content = matter.stringify(step.body.trim() || '## 操作\n\n', protocolStepSchema.parse(JSON.parse(JSON.stringify(step))))
      if (old) {
        const oldRaw = await this.vault.readRaw(old.path)
        if (!oldRaw) throw new Error(`原步骤文件不存在：${old.path}`)
        if (old.path === path) changes.push({ path, content, expectedHash: oldRaw.hash })
        else {
          changes.push({ path, content, expectedHash: null })
          changes.push({ path: old.path, content: null, expectedHash: oldRaw.hash })
        }
        oldByGuid.delete(step.步骤GUID)
      } else {
        changes.push({ path, content, expectedHash: null })
      }
    }
    for (const old of oldByGuid.values()) {
      const raw = await this.vault.readRaw(old.path)
      if (raw) changes.push({ path: old.path, content: null, expectedHash: raw.hash })
    }
    return { changes, normalized }
  }

  private rootInput(detail: ProtocolDetail): SaveDraftInput['root'] { return { 标题: detail.标题, 标签: detail.标签, 总体备注: detail.总体备注, introduction: detail.introduction, guidelines: detail.guidelines, materials: detail.materials } }
  private renderRoot(meta: ProtocolBundleMeta, introduction: string, guidelines: string, materials: string) { return matter.stringify(`# ${meta.标题}\n\n## 说明\n\n${introduction.trim()}\n\n## 总体备注\n\n${meta.总体备注.trim()}\n\n## 执行前准备\n\n${guidelines.trim()}\n\n## 材料\n\n${materials.trim()}\n`, meta) }
  private compileDetail(detail: ProtocolDetail, officialId: string, version: string) { const rows = detail.steps.map((step) => { const target = step.跳转到 ? detail.steps.find((x) => x.步骤GUID === step.跳转到) : undefined; const components = step.组件.map((component) => `- **${component.类型}｜${component.标签}**：${[component.数值, component.单位, component.说明, component.引用].filter(Boolean).join(' ')}`).join('\n'); return `### ${step.顺序}. ${step.章节}${step.Case ? `（${step.Case}）` : ''}\n\n${step.body}\n\n${step.步骤备注 ? `> 步骤备注：${step.步骤备注}\n\n` : ''}${components ? `#### 步骤组件\n${components}\n` : ''}${target ? `\n跳转到步骤：${target.顺序}. ${target.章节}\n` : ''}` }).join('\n\n'); const meta = { title: detail.标题, 记录类型: '实验方案', 模式版本: 1, 架构版本: 'V0.40', 方案编号: officialId, 版本: version, 状态: '标准', 状态说明: `由 SciLoom Protocol ${detail.id} 更新`, 创建日期: detail.创建日期, 最后更新: today(), 作者: 'SciLoom', 审核人: '', 默认路线: detail.标题, 备选路线: [], 模块清单: [], 来源列表: detail.来源列表, 可信度等级: '', 标签: detail.标签, 学科领域: '', 实验类型: '' }; return matter.stringify(`> [!success] 连续 Protocol\n> 本文件由 SciLoom 编译，源 Bundle：\`${detail.path}\`。\n\n# ${detail.标题}\n\n## 1. 说明\n\n${detail.introduction}\n\n## 2. 总体备注\n\n${detail.总体备注}\n\n## 3. 执行前准备\n\n${detail.guidelines}\n\n## 4. 材料与设备\n\n${detail.materials}\n\n## 5. 步骤\n\n${rows}\n\n## 6. 来源与版本\n\n${detail.来源列表.join('\n') || '待人工确认来源。'}\n\n| 版本 | 日期 | 源 Bundle |\n|---|---|---|\n| ${version} | ${today()} | \`${detail.path}\` |\n`, meta) }
  private validateStepGraph(steps: Array<Pick<ProtocolStep, '步骤GUID' | '前序步骤GUID' | '顺序' | '跳转到'>>) { const guids = new Set(steps.map((step) => step.步骤GUID)); if (guids.size !== steps.length) throw new Error('步骤 GUID 必须唯一'); const ordered = [...steps].sort((a, b) => a.顺序 - b.顺序); if (ordered.some((step, index) => step.顺序 !== index + 1)) throw new Error('步骤顺序必须从 1 连续递增'); for (const [index, step] of ordered.entries()) { if (step.前序步骤GUID !== (index ? ordered[index - 1].步骤GUID : null)) throw new Error('步骤前序关系必须与顺序一致'); if (step.跳转到 && (!guids.has(step.跳转到) || step.跳转到 === step.步骤GUID)) throw new Error('步骤跳转目标无效') } }
}
const dirnameOf = (path: string) => normalize(path).replace(/[\\/][^\\/]+$/, '')
export * from './design'
export * from './migration'
export * from './v2-migration'
