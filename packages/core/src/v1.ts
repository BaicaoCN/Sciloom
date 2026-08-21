import { randomUUID } from 'node:crypto'
import { access, mkdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import matter from 'gray-matter'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import { VaultConflictError, type VaultRepository } from './index'
import { isProtectedRecordField, sampleSaveSectionsCommandSchema, v1RecordDefinitions, v1RecordSchemas, type RecordEnvelope, type RecordSummary, type V1RecordType, type SaveSectionCommand, type SampleSaveSectionsCommand } from '@sciloom/schemas'

export const v1DataRoot = '60_SciLoom数据'
const v1SystemRoot = `${v1DataRoot}/09_系统与审计/`
const sampleRecordTypes = new Set<V1RecordType>(['质粒', '引物', '蛋白', '菌株', '细胞', '其他样品'])
const sampleKnownSpecificFields = new Set(['抗性', '核酸序列', '方向', 'Tm', '用途', '靶标', '蛋白序列', '长度', '分子量', '蛋白标签', '纯化信息', '物种', '培养条件'])
const assertSampleAttachmentPaths = (record: Record<string, unknown>, recordId: string): void => {
  const root = `${v1DataRoot}/03_样品/附件/${recordId}/`
  const check = (value: unknown): void => {
    if (!Array.isArray(value)) return
    for (const item of value) {
      const path = typeof item === 'string' ? item : item && typeof item === 'object' ? String((item as Record<string, unknown>).路径 ?? '') : ''
      const normalized = path.replace(/\\/g, '/')
      if (!normalized.startsWith(root) || normalized.includes('..')) throw new Error('样品附件路径必须位于对应样品附件目录')
    }
  }
  check(record.附件)
  if (Array.isArray(record.制备事件)) for (const event of record.制备事件) if (event && typeof event === 'object') check((event as Record<string, unknown>).附件)
}

export const v1Directories = [
  '00_工作台', '01_实验方案/01_正式版本', '01_实验方案/02_草稿', '01_实验方案/03_历史版本', '01_实验方案/附件',
  '02_实验/01_实验计划', '02_实验/02_实验记录', '02_实验/附件',
  '03_样品/01_质粒', '03_样品/02_引物', '03_样品/03_蛋白', '03_样品/04_菌株', '03_样品/05_细胞', '03_样品/06_其他', '03_样品/附件',
  '04_试剂/01_通用试剂', '04_试剂/02_商品试剂', '04_试剂/03_配方', '04_试剂/03_配方历史', '04_试剂/04_配制记录', '04_试剂/附件',
  '05_文献/01_文献条目', '05_文献/02_精读笔记', '05_文献/03_主题汇报', '05_文献/附件',
  '06_总结/01_周报', '06_总结/02_月报', '06_总结/03_年报', '06_总结/附件',
  '09_系统与审计/记录模式', '09_系统与审计/编号账本', '09_系统与审计/迁移记录', '09_系统与审计/操作日志', '09_系统与审计/回收站', '09_系统与审计/数据质量'
] as const

export interface V1WorkspaceMetrics {
  todayTasks: number
  unfinishedExperiments: number
  unreadLiterature: number
  expiringProducts: number
  totalRecords: number
  indexState: 'cached' | 'scanning' | 'ready'
}

export interface V1WorkspaceState extends V1WorkspaceMetrics {
  dataRoot: string
  modules: Array<{ id: string; title: string }>
}

const modules = [
  { id: 'workbench', title: '工作台' }, { id: 'protocols', title: '实验方案' }, { id: 'experiments', title: '实验' },
  { id: 'samples', title: '样品' }, { id: 'reagents', title: '试剂' }, { id: 'data', title: '数据' },
  { id: 'literature', title: '文献' }, { id: 'summary', title: '总结' }, { id: 'settings', title: '设置' }
]

const titleOf = (data: Record<string, unknown>, path: string): string => String(data.title ?? data.标题 ?? data.名称 ?? data.中文短题名 ?? data.主题 ?? basename(path, '.md'))
const idOf = (data: Record<string, unknown>, schema: { idField: string }, path: string): string => String(data[schema.idField] ?? data.id ?? basename(path, '.md'))
const tagsOf = (value: unknown): string[] => Array.isArray(value) ? value.map(String) : typeof value === 'string' ? value.split(/[,，]/).map((item) => item.trim()).filter(Boolean) : []
const safeName = (value: string): string => value.trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').slice(0, 80) || '未命名'
const localDate = (): string => {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

/** Returns true only for Markdown files belonging to an active V1 business directory. */
export const isV1BusinessRecordPath = (value: string, recordType?: V1RecordType): boolean => {
  const path = value.replace(/\\/g, '/').replace(/^\/+/, '')
  if (!path.startsWith(`${v1DataRoot}/`) || path.startsWith(v1SystemRoot) || !path.toLowerCase().endsWith('.md')) return false
  const directories = recordType
    ? [v1RecordSchemas[recordType]?.directory]
    : Object.values(v1RecordSchemas).map((definition) => definition.directory)
  return directories.some((directory) => directory && path.startsWith(`${v1DataRoot}/${directory}/`))
}

/** Returns true for registered V1 records that may be opened read-only, including archived versions. */
export const isV1ReadableRecordPath = (value: string): boolean => {
  const path = value.replace(/\\/g, '/').replace(/^\/+/, '')
  if (!path.startsWith(`${v1DataRoot}/`) || path.startsWith(v1SystemRoot) || !path.toLowerCase().endsWith('.md')) return false
  const readableDirectories = [
    ...Object.values(v1RecordSchemas).map((definition) => definition.directory),
    '01_实验方案/01_正式版本',
    '01_实验方案/03_历史版本',
    '04_试剂/03_配方历史'
  ]
  return readableDirectories.some((directory) => path.startsWith(`${v1DataRoot}/${directory}/`))
}

const compactDate = (value: string): string => value.replaceAll('-', '')
const periodCode = (date = new Date()): string => {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const first = new Date(year, 0, 1)
  const day = Math.floor((date.getTime() - first.getTime()) / 86400000)
  const week = String(Math.floor((day + first.getDay()) / 7) + 1).padStart(2, '0')
  return `W-${year}-W${week}`
}

const allocateRecordId = (recordType: V1RecordType, policy: (typeof v1RecordDefinitions)[V1RecordType]['idPolicy'], ledger: Record<string, unknown>, date = new Date(), periodOverride?: '周' | '月' | '年'): { id: string; ledgerKey: string; next: number } => {
  if (policy.kind === 'date-daily') {
    const dateKey = compactDate(`${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`)
    const ledgerKey = `${policy.prefix}-${dateKey}`
    const next = Number(ledger[ledgerKey] ?? 0) + 1
    if (next > policy.maxPerDay) throw new Error(`当天${recordType}编号已达到上限：${policy.prefix}-${dateKey.slice(2)}-${String(policy.maxPerDay).padStart(policy.width, '0')}`)
    return { id: `${policy.prefix}-${dateKey.slice(2)}-${String(next).padStart(policy.width, '0')}`, ledgerKey, next }
  }
  if (policy.kind === 'year-sequential') {
    const year = String(date.getFullYear())
    const ledgerKey = `${policy.prefix}-${year}`
    const next = Number(ledger[ledgerKey] ?? 0) + 1
    return { id: `${policy.prefix}-${year}-${String(next).padStart(policy.width, '0')}`, ledgerKey, next }
  }
  if (policy.kind === 'period') {
    const period = periodOverride === '月' ? 'month' : periodOverride === '年' ? 'year' : periodOverride === '周' ? 'week' : policy.period
    const code = period === 'week' ? periodCode(date) : period === 'month' ? `M-${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}` : `Y-${date.getFullYear()}`
    const id = `${policy.prefix}-${code}`
    if (ledger[id] !== undefined) throw new Error(`该周期已存在科研总结：${id}`)
    return { id, ledgerKey: id, next: 1 }
  }
  const prefix = policy.prefix ?? recordType
  const ledgerKey = prefix
  const next = Number(ledger[ledgerKey] ?? 0) + 1
  return { id: `${prefix}-${String(next).padStart(3, '0')}`, ledgerKey, next }
}

async function exists(path: string): Promise<boolean> { try { await access(path); return true } catch { return false } }

export class V1WorkspaceService {
  constructor(private readonly vault: VaultRepository) {}

  private path(relativePath: string): string { return join(v1DataRoot, relativePath) }

  async ensureStructure(): Promise<void> {
    await Promise.all(v1Directories.map((directory) => mkdir(this.vault.resolvePath(this.path(directory)), { recursive: true })))
    const workbench = this.path('00_工作台/待办.md')
    if (!await exists(this.vault.resolvePath(workbench))) {
      const content = matter.stringify('# 待办\n\n', { 记录类型: '待办', 模式版本: 1, 任务编号: 'TASK-001', 标题: '欢迎使用 SciLoom', 状态: '未完成', 创建日期: localDate(), 日期: '' })
      await this.vault.transaction([{ path: workbench, content, expectedHash: null }])
    }
    const ledger = this.path('09_系统与审计/编号账本/编号账本.yaml')
    if (!await exists(this.vault.resolvePath(ledger))) {
      await this.vault.transaction([{ path: ledger, content: stringifyYaml({ TASK: 1 }), expectedHash: null }])
    } else {
      const item = await this.vault.read(ledger)
      if (item) {
        const current = (parseYaml(item.content) as Record<string, unknown>) ?? {}
        if (current.TASK === undefined) await this.vault.transaction([{ path: ledger, content: stringifyYaml({ ...current, TASK: 1 }), expectedHash: item.hash }])
      }
    }
  }

  async listRecords(recordType?: V1RecordType): Promise<RecordSummary[]> {
    const paths = await this.vault.listMarkdown(v1DataRoot)
    const result: RecordSummary[] = []
    for (const path of paths) {
      if (!isV1BusinessRecordPath(path, recordType)) continue
      const item = await this.vault.read(path)
      if (!item) continue
      let parsed: matter.GrayMatterFile<string>
      try { parsed = matter(item.content) } catch { continue }
      const data = parsed.data as Record<string, unknown>
      const type = String(data.记录类型 ?? '')
      if (!type || (recordType && type !== recordType)) continue
      if (type === '实验配方') continue
      const schema = v1RecordSchemas[type as V1RecordType]
      const id = schema ? idOf(data, schema, path) : String(data.id ?? basename(path, '.md'))
      result.push({ path, title: titleOf(data, path), recordType: type, id, status: data.状态 ? String(data.状态) : undefined, location: data.位置 ? String(data.位置) : undefined, updatedAt: data.最后更新 ? String(data.最后更新) : undefined, date: data.日期 ? String(data.日期) : undefined, tags: tagsOf(data.标签) })
    }
    return result.sort((a, b) => `${a.recordType}${a.title}`.localeCompare(`${b.recordType}${b.title}`, 'zh-CN'))
  }

  async getRecord(pathOrId: string): Promise<RecordEnvelope<Record<string, unknown>> & { body: string }> {
    const normalizedInput = pathOrId.replace(/\\/g, '/')
    const candidates = normalizedInput.includes('/') || normalizedInput.toLowerCase().endsWith('.md')
      ? [pathOrId]
      : await this.listRecords().then((rows) => rows.filter((row) => row.id === pathOrId).map((row) => row.path))
    const path = candidates[0]
    if (!path) throw new Error(`找不到记录：${pathOrId}`)
    const safePath = path.replace(/\\/g, '/')
    if (safePath.split('/').includes('..') || !isV1ReadableRecordPath(safePath)) throw new Error('记录读取路径必须位于 V1 活动业务目录')
    const item = await this.vault.read(path)
    if (!item) throw new Error(`找不到记录：${pathOrId}`)
    const parsed = matter(item.content)
    const record = parsed.data as Record<string, unknown>
    const recordType = String(record.记录类型 ?? '')
    if (!v1RecordSchemas[recordType as V1RecordType]) throw new Error(`未注册的 V1 记录类型：${recordType}`)
    const recordId = recordType && v1RecordSchemas[recordType as V1RecordType] ? idOf(record, v1RecordSchemas[recordType as V1RecordType], item.path) : basename(item.path, '.md')
    return { record, body: parsed.content, path: item.path, recordKey: `${recordType}:${recordId}`, displayPath: item.path, hash: item.hash, modifiedAt: item.modifiedAt, schemaVersion: Number(parsed.data.模式版本 ?? 1) }
  }

  async saveSection(command: SaveSectionCommand): Promise<RecordEnvelope<Record<string, unknown>> & { body: string; changedPaths: string[] }> {
    const schema = v1RecordSchemas[command.recordType as V1RecordType]
    if (!schema) throw new Error(`不支持的记录类型：${command.recordType}`)
    const readablePaths = await this.vault.listMarkdown(v1DataRoot)
    const rows: Array<{ path: string; id: string; recordType: string; title: string }> = []
    for (const readablePath of readablePaths) {
      if (!isV1ReadableRecordPath(readablePath)) continue
      const detail = await this.getRecord(readablePath)
      if (String(detail.record.记录类型 ?? '') !== command.recordType) continue
      rows.push({ path: readablePath, id: String(detail.record[schema.idField] ?? basename(readablePath, '.md')), recordType: command.recordType, title: titleOf(detail.record, readablePath) })
    }
    const matches = rows.filter((row) => row.id === command.recordId)
    if (matches.length === 0) throw new Error(`找不到记录：${command.recordType}/${command.recordId}`)
    if (matches.length > 1) throw new Error(`记录编号重复或存在多个版本，保存被阻断：${command.recordType}/${command.recordId}`)
    const matching = matches[0]
    const current = await this.getRecord(matching.path)
    if (current.hash !== command.expectedHash) throw new VaultConflictError(current.path, command.expectedHash, current.hash)
    const definition = v1RecordDefinitions[command.recordType as V1RecordType]
    if (definition.writePolicy === 'immutable') throw new Error('正式记录和历史版本保持只读，请通过版本服务更新')
    if (definition.writePolicy === 'draft-only') {
      const normalized = current.path.replace(/\\/g, '/')
      const draftPrefixes = [
        `${v1DataRoot}/01_实验方案/02_草稿/`,
        `${v1DataRoot}/04_试剂/03_配方/草稿_`
      ]
      if (!draftPrefixes.some((prefix) => normalized.startsWith(prefix))) throw new Error('正式方案、正式配方和历史版本只读，请编辑草稿并通过版本服务发布')
    }
    if (command.recordType === '实验计划' && current.record.状态 === '已冻结') throw new Error('已冻结实验计划不可编辑，请先重新启用')
    const payload = command.section === 'record' && typeof command.value === 'object' && command.value !== null
      ? command.value as { record?: Record<string, unknown>; body?: string }
      : undefined
    const rawCandidate = { ...current.record, ...(payload?.record ?? {}), ...(command.section !== 'record' ? { [command.section]: command.value } : {}) }
    const candidate = sampleRecordTypes.has(command.recordType as V1RecordType)
      ? Object.fromEntries(Object.entries(rawCandidate).filter(([key]) => !sampleKnownSpecificFields.has(key) || v1RecordDefinitions[command.recordType as V1RecordType].form.fields.some((field) => String(field.key) === key)))
      : rawCandidate
    if (sampleRecordTypes.has(command.recordType as V1RecordType)) {
      const name = String(candidate.名称 ?? candidate.title ?? '').trim()
      if (!name) throw new Error('样品名称不能为空')
      const duplicate = rows.find((row) => row.recordType === command.recordType && row.id !== command.recordId && row.title.trim() === name)
      if (duplicate) throw new Error(`样品名称已存在：${name}`)
      assertSampleAttachmentPaths(candidate, command.recordId)
    }
    if (definition.writePolicy === 'draft-only' && candidate.状态 !== undefined && candidate.状态 !== '草稿') throw new Error('正式状态只能通过版本服务发布，通用保存仅允许草稿状态')
    const next = Object.fromEntries(Object.entries(candidate).filter(([key]) => !isProtectedRecordField(key) && key !== schema.idField)) as Record<string, unknown>
    for (const key of ['记录类型', '模式版本', '创建日期', schema.idField]) if (key in current.record) next[key] = current.record[key]
    next.最后更新 = localDate()
    const validated = definition.schema.parse(next)
    const content = definition.codec?.serialize(validated, payload?.body ?? current.body) ?? matter.stringify(payload?.body ?? current.body, validated)
    const nextPath = `${v1DataRoot}/${definition.pathPolicy(validated, command.recordId)}`.replace(/\\/g, '/')
    const pathChanged = nextPath !== current.path.replace(/\\/g, '/')
    if (pathChanged && await this.vault.read(nextPath)) throw new Error(`目标记录路径已存在，拒绝覆盖：${nextPath}`)
    const changes = pathChanged
      ? [{ kind: 'writeText' as const, target: nextPath, content, expectedHash: null }, { kind: 'deleteFile' as const, target: current.path, expectedHash: current.hash }]
      : [{ kind: 'writeText' as const, target: current.path, content, expectedHash: current.hash }]
    await this.vault.transaction(changes)
    const saved = await this.getRecord(nextPath)
    return { ...saved, changedPaths: pathChanged ? [current.path, nextPath] : [current.path] }
  }

  async saveSampleSections(input: SampleSaveSectionsCommand): Promise<RecordEnvelope<Record<string, unknown>> & { body: string; changedPaths: string[] }> {
    const command = sampleSaveSectionsCommandSchema.parse(input)
    const candidates = (await this.listRecords()).filter((row) => sampleRecordTypes.has(row.recordType as V1RecordType) && row.id === command.sampleId)
    if (candidates.length !== 1) throw new Error(`样品编号不存在或重复：${command.sampleId}`)
    const current = await this.getRecord(candidates[0].path)
    if (current.hash !== command.expectedHash) throw new VaultConflictError(current.path, command.expectedHash, current.hash)
    const next = structuredClone(current.record)
    if (command.sections.includes('basic') && command.values.basic) Object.assign(next, command.values.basic)
    if (command.sections.includes('preparationEvents') && command.values.preparationEvents) next.制备事件 = command.values.preparationEvents
    const body = command.sections.includes('body') && command.values.body !== undefined ? command.values.body : current.body
    return this.saveSection({ recordType: String(current.record.记录类型) as V1RecordType, recordId: command.sampleId, section: 'record', value: { record: next, body }, expectedHash: command.expectedHash })
  }

  async createRecord(recordType: V1RecordType, input: { title: string; fields?: Record<string, unknown>; body?: string }): Promise<RecordEnvelope<Record<string, unknown>> & { body: string; changedPaths: string[] }> {
    const schema = v1RecordSchemas[recordType]
    if (!schema) throw new Error(`不支持的记录类型：${recordType}`)
    const ledgerPath = this.path('09_系统与审计/编号账本/编号账本.yaml')
    const ledgerItem = await this.vault.read(ledgerPath)
    let ledger: Record<string, unknown> = {}
    if (ledgerItem) {
      try { ledger = (parseYaml(ledgerItem.content) as Record<string, unknown>) ?? {} }
      catch { throw new Error('编号账本格式无效，请在设置中修复后再新建记录') }
    }
    const allocation = allocateRecordId(recordType, v1RecordDefinitions[recordType].idPolicy, ledger, new Date(), recordType === '科研总结' ? (input.fields?.周期类型 as '周' | '月' | '年' | undefined) : undefined)
    const { id, ledgerKey, next } = allocation
    const existingId = (await this.listRecords(recordType)).find((row) => row.id === id)
    if (existingId) throw new Error(`记录编号已存在，拒绝覆盖：${recordType}/${id}`)
    const title = input.title.trim() || '未命名记录'
    const filename = `${safeName(title)}_${id}.md`
    const path = this.path(`${schema.directory}/${filename}`)
    if (await this.vault.read(path)) throw new Error(`目标记录路径已存在，拒绝覆盖：${path}`)
    const idField = schema.idField
    const safeInputFields = Object.fromEntries(Object.entries(input.fields ?? {}).filter(([key]) => !isProtectedRecordField(key) && key !== idField && key !== 'title' && key !== '标题' && !(recordType === '通用试剂' && key === '状态')))
    const fields: Record<string, unknown> = {
      记录类型: recordType,
      模式版本: 1,
      [idField]: id,
      title,
      标题: title,
      ...(sampleRecordTypes.has(recordType)
        ? { 名称: title, 状态: '可用', 位置: '', 标签: [] }
        : recordType === '通用试剂'
          ? { 名称: title, 用途: '', 标签: [], 配方与组分: '', 附件: [] }
          : { 状态: recordType === '待办' ? '未完成' : '草稿' }),
      创建日期: localDate(),
      最后更新: localDate(),
      ...safeInputFields
    }
    const definition = v1RecordDefinitions[recordType]
    const validated = definition.schema.parse(fields)
    const content = definition.codec?.serialize(validated, input.body ?? `# ${title}\n\n`) ?? matter.stringify(input.body ?? `# ${title}\n\n`, validated)
    await this.vault.transaction([
      { path, content, expectedHash: null },
      { path: ledgerPath, content: stringifyYaml({ ...ledger, [ledgerKey]: next }), expectedHash: ledgerItem?.hash ?? null }
    ])
    const saved = await this.getRecord(path)
    return { ...saved, changedPaths: [path] }
  }

  async metrics(): Promise<V1WorkspaceMetrics> {
    const rows = await this.listRecords()
    const today = localDate()
    const parseDate = (value: unknown): number | null => { const time = Date.parse(String(value ?? '')); return Number.isFinite(time) ? time : null }
    const now = Date.now(); const horizon = now + 7 * 86400000
    const products = await Promise.all((await this.listRecords('商品试剂')).map(async (row) => this.getRecord(row.path)))
    return {
      todayTasks: rows.filter((row) => row.recordType === '待办' && row.status !== '已完成' && row.date === today).length,
      unfinishedExperiments: rows.filter((row) => row.recordType === '实验计划' && row.status !== '已完成').length,
      unreadLiterature: rows.filter((row) => row.recordType === '文献条目' && ['未读', '待读'].includes(row.status ?? '')).length,
      expiringProducts: products.filter((item) => { const date = parseDate(item.record.有效期); return item.record.状态 === '可用' && date !== null && date >= now && date <= horizon }).length,
      totalRecords: rows.length,
      indexState: 'ready'
    }
  }

  state(): V1WorkspaceState { return { dataRoot: this.vault.resolvePath(v1DataRoot), ...({ todayTasks: 0, unfinishedExperiments: 0, unreadLiterature: 0, expiringProducts: 0, totalRecords: 0, indexState: 'cached' } as V1WorkspaceMetrics), modules } }
}
