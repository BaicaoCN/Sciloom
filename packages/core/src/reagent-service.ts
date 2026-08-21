import matter from 'gray-matter'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import { createHash } from 'node:crypto'
import type { RecordEnvelope, RecordSummary, ReagentRecord, CommercialInventory, PreparedInventory, ReagentSection } from '@sciloom/schemas'
import { commercialInventorySchema, preparedInventoryCreateSchema, preparedInventorySchema, reagentCsvImportSchema, reagentNameCheckSchema, reagentRecordSchema, reagentSaveSectionsCommandSchema, reagentStatusSchema, reagentVolumeUnitSchema } from '@sciloom/schemas'
import { VaultConflictError, type VaultRepository } from './index'
import { hashText } from './index'
import { v1DataRoot, V1WorkspaceService } from './v1'
import Papa from 'papaparse'

const reagentRoot = `${v1DataRoot}/04_试剂`
const ledgerPath = `${v1DataRoot}/09_系统与审计/编号账本/编号账本.yaml`
const localDate = (): string => {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}
const normalize = (value: unknown): string => String(value ?? '').normalize('NFC').trim()
const normalizeKey = (value: unknown): string => normalize(value).toLocaleLowerCase()
const safeName = (value: string): string => value.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80) || '未命名'
const relation = (id: string): string => `[[${id}]]`
const relationId = (value: unknown): string => {
  const first = Array.isArray(value) ? value[0] : value
  const text = String(first ?? '')
  const match = text.match(/(?:\[\[)?(REA-\d{3})(?:\|[^\]]+)?(?:\]\])?/)
  return match?.[1] ?? ''
}
const parseDate = (value: string): Date | null => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(year, month - 1, day)
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date : null
}
const mapConcurrent = async <T, U>(items: T[], limit: number, mapper: (item: T, index: number) => Promise<U>): Promise<U[]> => {
  const result = new Array<U>(items.length)
  let cursor = 0
  const worker = async (): Promise<void> => {
    while (true) {
      const index = cursor++
      if (index >= items.length) return
      result[index] = await mapper(items[index], index)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()))
  return result
}

export type ReagentSummary = RecordSummary & {
  commercialCount: number
  preparedCount: number
  availableCount: number
  expiringCount: number
  tags: string[]
  use: string
}

export type InventorySummary = RecordSummary & {
  parentId: string
  inventoryType: 'commercial' | 'prepared'
  expiryState: '未知' | '有效' | '即将到期' | '已过期'
  配方快照?: string
}

export type ReagentCsvRow = { row: number; status: 'created' | 'matched' | 'skipped'; id?: string; field?: string; reason?: string }
export type ReagentCsvReport = { total: number; created: number; matched: number; skipped: number; rows: ReagentCsvRow[] }

const reagentCsvHeaders = ['记录层级', '试剂编号', '试剂名称', '用途', '标签', '配方与组分', '正文', '库存名称', '厂家', '货号', '批号', '配制日期', '体积', '体积单位', '位置', '有效期', '状态', '备注']
export const reagentCsvTemplate = `\uFEFF${reagentCsvHeaders.join(',')}\n`

export class ReagentService {
  constructor(private readonly workspace: V1WorkspaceService, private readonly vault: VaultRepository) {}

  csvTemplate(): string { return reagentCsvTemplate }

  async list(): Promise<ReagentSummary[]> {
    const rows = await this.workspace.listRecords('通用试剂')
    const products = await this.workspace.listRecords('商品试剂')
    const prepared = await this.workspace.listRecords('配制记录')
    const inventories = await this.loadInventorySummaries(products, prepared)
    const inventoryByParent = new Map<string, InventorySummary[]>()
    for (const item of inventories) {
      const group = inventoryByParent.get(item.parentId) ?? []
      group.push(item)
      inventoryByParent.set(item.parentId, group)
    }
    const details = await Promise.all(rows.map(async (row) => {
      const detail = await this.workspace.getRecord(row.path)
      const parentId = String(detail.record.试剂编号 ?? row.id)
      const children = inventoryByParent.get(parentId) ?? []
      const tags = Array.isArray(detail.record.标签) ? detail.record.标签.map(String) : []
      return {
        ...row,
        title: normalize(detail.record.名称 ?? row.title),
        status: undefined,
        location: undefined,
        use: normalize(detail.record.用途),
        tags,
        commercialCount: children.filter((item) => item.inventoryType === 'commercial').length,
        preparedCount: children.filter((item) => item.inventoryType === 'prepared').length,
        availableCount: children.filter((item) => item.status === '可用').length,
        expiringCount: children.filter((item) => item.expiryState === '即将到期').length
      }
    }))
    return details.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'))
  }

  async get(reagentId: string): Promise<RecordEnvelope<Record<string, unknown>> & { body: string }> {
    const rows = await this.workspace.listRecords('通用试剂')
    const row = rows.find((item) => item.id === reagentId)
    if (!row) throw new Error(`找不到试剂品类：${reagentId}`)
    return this.workspace.getRecord(row.path)
  }

  async checkName(name: string, excludeId?: string): Promise<{ available: boolean; candidates: Array<{ id: string; title: string; path: string }> }> {
    const parsed = reagentNameCheckSchema.parse({ name, excludeId })
    const key = normalizeKey(parsed.name)
    const candidates = (await this.workspace.listRecords('通用试剂'))
      .filter((row) => row.id !== parsed.excludeId && normalizeKey(row.title) === key)
      .map((row) => ({ id: row.id, title: row.title, path: row.path }))
    return { available: candidates.length === 0, candidates }
  }

  async create(input: { name: string; use?: string; tags?: string[]; formula?: string; body?: string }): Promise<RecordEnvelope<Record<string, unknown>> & { body: string; changedPaths: string[] }> {
    const name = normalize(input.name)
    const check = await this.checkName(name)
    if (!check.available) throw new Error(`试剂名称已存在：${name}（${check.candidates.map((item) => item.id).join('、')}）`)
    return this.workspace.createRecord('通用试剂', {
      title: name,
      fields: { 名称: name, 用途: normalize(input.use), 标签: [...new Set((input.tags ?? []).map(normalize).filter(Boolean))], 配方与组分: input.formula ?? '', 附件: [] },
      body: input.body ?? `# ${name}\n\n`
    })
  }

  async saveSections(input: unknown): Promise<RecordEnvelope<Record<string, unknown>> & { body: string; changedPaths: string[] }> {
    const command = reagentSaveSectionsCommandSchema.parse(input)
    const current = await this.get(command.reagentId)
    if (current.hash !== command.expectedHash) throw new VaultConflictError(current.path, command.expectedHash, current.hash)
    const next = structuredClone(current.record)
    if (command.sections.includes('basic') && command.values.basic) Object.assign(next, command.values.basic)
    if (command.sections.includes('formula')) next.配方与组分 = command.values.formula ?? ''
    next.名称 = normalize(next.名称)
    next.用途 = normalize(next.用途)
    next.标签 = [...new Set((Array.isArray(next.标签) ? next.标签 : []).map(normalize).filter(Boolean))]
    next.title = next.名称
    next.标题 = next.名称
    const nameCheck = await this.checkName(String(next.名称), command.reagentId)
    if (!nameCheck.available) throw new Error(`试剂名称已存在：${String(next.名称)}（${nameCheck.candidates.map((item) => item.id).join('、')}）`)
    delete next.状态
    const body = command.sections.includes('body') ? command.values.body ?? current.body : current.body
    const candidate = reagentRecordSchema.parse({ ...next, 记录类型: '通用试剂', 模式版本: 1, 试剂编号: command.reagentId })
    return this.workspace.saveSection({ recordType: '通用试剂', recordId: command.reagentId, section: 'record', value: { record: candidate, body }, expectedHash: current.hash })
  }

  async createCommercial(input: { reagentId: string; name: string; manufacturer: string; catalogNumber: string; batch: string; status?: '可用' | '废弃'; location?: string; expiry?: string; body?: string }): Promise<RecordEnvelope<Record<string, unknown>> & { body: string; changedPaths: string[] }> {
    await this.get(input.reagentId)
    const manufacturer = normalize(input.manufacturer)
    const catalogNumber = normalize(input.catalogNumber)
    const batch = normalize(input.batch)
    await this.assertCommercialUnique(manufacturer, catalogNumber, batch)
    const expiry = normalize(input.expiry)
    if (expiry && !parseDate(expiry)) throw new Error('有效期必须为有效日期')
    return this.workspace.createRecord('商品试剂', {
      title: normalize(input.name),
      fields: { 名称: normalize(input.name), 厂家: manufacturer, 货号: catalogNumber, 批号: batch, 对应试剂: [relation(input.reagentId)], 状态: input.status ?? '可用', 位置: normalize(input.location), 有效期: expiry, 附件: [] },
      body: input.body ?? `# ${normalize(input.name)}\n\n`
    })
  }

  async createPrepared(input: { reagentId: string; name: string; date: string; volume: number; volumeUnit: 'µL' | 'mL' | 'L'; location?: string; expiry?: string; status?: '可用' | '废弃'; note?: string; importFingerprint?: string; body?: string }): Promise<RecordEnvelope<Record<string, unknown>> & { body: string; changedPaths: string[] }> {
    const parent = await this.get(input.reagentId)
    const date = parseDate(input.date)
    if (!date) throw new Error('配制日期必须为有效日期')
    if (!Number.isFinite(input.volume) || input.volume <= 0) throw new Error('体积必须为正数')
    const expiry = normalize(input.expiry)
    if (expiry && !parseDate(expiry)) throw new Error('有效期必须为有效日期')
    const allocation = await this.allocatePrepId(input.date)
    const record = preparedInventorySchema.parse({
      记录类型: '配制记录', 模式版本: 1, 配制编号: allocation.id, 名称: normalize(input.name), 对应试剂: [relation(input.reagentId)], 日期: input.date,
      体积: input.volume, 体积单位: input.volumeUnit, 位置: normalize(input.location), 有效期: expiry, 状态: input.status ?? '可用', 配方快照: String(parent.record.配方与组分 ?? ''), 配方快照哈希: hashText(String(parent.record.配方与组分 ?? '')), 附件: [], 备注: input.note ?? '', ...(input.importFingerprint ? { 导入指纹: input.importFingerprint } : {}), 创建日期: localDate(), 最后更新: localDate()
    })
    const path = `${reagentRoot}/04_配制记录/${safeName(String(record.名称))}_${allocation.id}.md`
    const ledger = await this.vault.read(ledgerPath)
    const ledgerData = ledger ? ((parseYaml(ledger.content) as Record<string, unknown>) ?? {}) : {}
    await this.vault.transaction([
      { path, content: matter.stringify(input.body ?? `# ${record.名称}\n\n`, record), expectedHash: null },
      { path: ledgerPath, content: stringifyYaml({ ...ledgerData, [allocation.ledgerKey]: allocation.next }), expectedHash: ledger?.hash ?? null }
    ])
    const saved = await this.workspace.getRecord(path)
    return { ...saved, changedPaths: [path, ledgerPath] }
  }

  async inventoryFor(reagentId: string, products?: RecordSummary[], prepared?: RecordSummary[]): Promise<InventorySummary[]> {
    const productRows = products ?? await this.workspace.listRecords('商品试剂')
    const preparedRows = prepared ?? await this.workspace.listRecords('配制记录')
    return (await this.loadInventorySummaries(productRows, preparedRows)).filter((item) => item.parentId === reagentId)
  }

  private async loadInventorySummaries(products: RecordSummary[], prepared: RecordSummary[]): Promise<InventorySummary[]> {
    const rows = [...products.map((row) => ({ row, type: 'commercial' as const })), ...prepared.map((row) => ({ row, type: 'prepared' as const }))]
    const result = await mapConcurrent(rows, 32, async (item): Promise<InventorySummary | null> => {
      const detail = await this.workspace.getRecord(item.row.path)
      const parentId = relationId(detail.record.对应试剂)
      if (!parentId) return null
      const expiry = normalize(detail.record.有效期)
      return { ...item.row, title: normalize(detail.record.名称 ?? item.row.title), parentId, inventoryType: item.type, status: normalize(detail.record.状态) || '可用', expiryState: this.expiryState(expiry), 配方快照: item.type === 'prepared' ? String(detail.record.配方快照 ?? '') : undefined }
    })
    return result.filter((item): item is InventorySummary => item !== null).sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'))
  }

  async listInventory(reagentId?: string): Promise<InventorySummary[]> {
    const products = await this.workspace.listRecords('商品试剂')
    const prepared = await this.workspace.listRecords('配制记录')
    const result = await this.loadInventorySummaries(products, prepared)
    return reagentId ? result.filter((item) => item.parentId === reagentId) : result
  }

  async getInventory(recordType: '商品试剂' | '配制记录', recordId: string): Promise<RecordEnvelope<Record<string, unknown>> & { body: string }> {
    const rows = await this.workspace.listRecords(recordType)
    const row = rows.find((item) => item.id === recordId)
    if (!row) throw new Error(`找不到库存记录：${recordType}/${recordId}`)
    return this.workspace.getRecord(row.path)
  }

  async saveInventory(recordType: '商品试剂' | '配制记录', recordId: string, values: Record<string, unknown>, expectedHash: string): Promise<RecordEnvelope<Record<string, unknown>> & { body: string; changedPaths: string[] }> {
    const current = await this.getInventory(recordType, recordId)
    if (current.hash !== expectedHash) throw new VaultConflictError(current.path, expectedHash, current.hash)
    const { 正文, ...recordValues } = values
    const next: Record<string, unknown> = { ...current.record, ...recordValues, 记录类型: recordType, 模式版本: 1 }
    next.名称 = normalize(next.名称)
    next.title = next.名称
    next.标题 = next.名称
    const currentParent = relationId(current.record.对应试剂)
    const nextParent = relationId(next.对应试剂)
    if (!currentParent || nextParent !== currentParent) throw new Error('库存所属试剂不可修改，请从目标试剂详情创建或移动库存')
    if (recordType === '商品试剂') {
      await this.assertCommercialUnique(String(next.厂家 ?? ''), String(next.货号 ?? ''), String(next.批号 ?? ''), recordId)
      commercialInventorySchema.parse(next)
    } else {
      if (next.配方快照 !== current.record.配方快照 || next.配方快照哈希 !== current.record.配方快照哈希) throw new Error('自配库存的配方快照创建后不可修改')
      preparedInventorySchema.parse(next)
    }
    const body = typeof 正文 === 'string' ? 正文 : current.body
    return this.workspace.saveSection({ recordType, recordId, section: 'record', value: { record: next, body }, expectedHash })
  }

  async assertCommercialUnique(manufacturer: string, catalogNumber: string, batch: string, excludeId?: string): Promise<void> {
    const key = [manufacturer, catalogNumber, batch].map(normalizeKey).join('\u0000')
    for (const row of await this.workspace.listRecords('商品试剂')) {
      if (row.id === excludeId) continue
      const detail = await this.workspace.getRecord(row.path)
      const current = [detail.record.厂家, detail.record.货号, detail.record.批号].map(normalizeKey).join('\u0000')
      if (current === key) throw new Error(`商业库存唯一键已存在：${manufacturer}/${catalogNumber}/${batch}`)
    }
  }

  expiryState(expiry: string, now = new Date()): '未知' | '有效' | '即将到期' | '已过期' {
    if (!expiry) return '未知'
    const date = parseDate(expiry)
    if (!date) return '未知'
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
    const target = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
    if (target < start) return '已过期'
    if (target <= start + 7 * 86400000) return '即将到期'
    return '有效'
  }

  async importCsv(text: string): Promise<ReagentCsvReport> {
    const source = reagentCsvImportSchema.parse(text).replace(/^\uFEFF/, '')
    const parsed = Papa.parse<string[][]>(source, { header: false, skipEmptyLines: false, dynamicTyping: false, fastMode: false })
    const raw = parsed.data.map((cells) => cells.map((cell) => String(cell ?? '')))
    const headers = raw.shift()?.map((item) => item.trim()) ?? []
    const report: ReagentCsvReport = { total: 0, created: 0, matched: 0, skipped: 0, rows: [] }
    const missing = reagentCsvHeaders.filter((item) => !headers.includes(item))
    const unknown = headers.filter((item) => !reagentCsvHeaders.includes(item))
    const duplicate = headers.filter((item, index) => item && headers.indexOf(item) !== index)
    const wrongOrder = headers.length === reagentCsvHeaders.length && headers.some((item, index) => item !== reagentCsvHeaders[index])
    if (missing.length || unknown.length || duplicate.length || headers.some((item) => !item) || wrongOrder) {
      report.skipped = Math.max(0, raw.length)
      report.total = raw.length
      report.rows.push({ row: 1, status: 'skipped', field: '表头', reason: `表头错误：${[...missing.map((item) => `缺少${item}`), ...unknown.map((item) => `未知${item}`), ...duplicate.map((item) => `重复${item}`), ...(wrongOrder ? ['列顺序必须与模板一致'] : [])].join('、') || '存在空表头'}` })
      return report
    }
    const invalidRows = new Set<number>()
    const rows = raw.map((cells, index) => ({ row: index + 2, cells, values: Object.fromEntries(headers.map((header, column) => [header, String(cells[column] ?? '').trim()])) }))
    report.total = rows.filter((item) => Object.values(item.values).some((value) => value !== '')).length
    const parsedErrors = parsed.errors.map((error) => (error.row ?? 0) + 1)
    for (const error of parsed.errors) { const row = (error.row ?? 0) + 1; invalidRows.add(row); report.skipped += 1; report.rows.push({ row, status: 'skipped', field: 'CSV', reason: error.message || error.code }) }
    for (const item of rows) {
      if (!Object.values(item.values).some((value) => value !== '')) continue
      if (item.cells.length !== headers.length) {
        invalidRows.add(item.row)
        report.skipped += 1
        report.rows.push({ row: item.row, status: 'skipped', field: 'CSV', reason: item.cells.length > headers.length ? `列数超出表头：期望${headers.length}列，实际${item.cells.length}列` : `列数不足：期望${headers.length}列，实际${item.cells.length}列` })
      }
    }
    const usable = rows.filter((item) => !invalidRows.has(item.row) && !parsedErrors.includes(item.row) && Object.values(item.values).some((value) => value !== ''))
    const counts = new Map<string, number>()
    for (const item of usable) {
      const type = normalize(item.values.记录层级)
      const key = type === '试剂品类' ? `rea\u0000${normalizeKey(item.values.试剂名称)}` : type === '商业库存' ? `prd\u0000${[item.values.厂家, item.values.货号, item.values.批号].map(normalizeKey).join('\u0000')}` : `prep\u0000${hashText(JSON.stringify(item.values))}`
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    const parents = new Map<string, string>()
    for (const row of await this.workspace.listRecords('通用试剂')) {
      const detail = await this.workspace.getRecord(row.path)
      const name = normalize(detail.record.名称 ?? row.title)
      if (name) parents.set(normalizeKey(name), String(detail.record.试剂编号 ?? row.id))
    }
    const existingPrepFingerprints = new Map<string, string>()
    for (const row of await this.workspace.listRecords('配制记录')) {
      const detail = await this.workspace.getRecord(row.path)
      const fingerprint = normalize(detail.record.导入指纹)
      if (fingerprint) existingPrepFingerprints.set(fingerprint, String(detail.record.配制编号 ?? row.id))
    }
    for (const item of usable) {
      const values = item.values
      const level = normalize(values.记录层级)
      if (level !== '试剂品类') continue
      const name = normalize(values.试剂名称)
      const key = `rea\u0000${normalizeKey(name)}`
      if ((counts.get(key) ?? 0) > 1) { report.skipped += 1; report.rows.push({ row: item.row, status: 'skipped', field: '试剂名称', reason: 'CSV 内同名试剂品类重复，重复组全部跳过' }); continue }
      const existing = await this.checkName(name)
      if (existing.available) {
        try {
          const created = await this.create({ name, use: values.用途, tags: normalize(values.标签).split(/[,，]/).filter(Boolean), formula: values.配方与组分, body: values.正文 })
          const id = String(created.record.试剂编号)
          parents.set(normalizeKey(name), id); report.created += 1; report.rows.push({ row: item.row, status: 'created', id })
        } catch (error) { report.skipped += 1; report.rows.push({ row: item.row, status: 'skipped', reason: error instanceof Error ? error.message : String(error) }) }
      } else {
        const id = existing.candidates[0]?.id
        if (id) parents.set(normalizeKey(name), id)
        report.matched += 1; report.rows.push({ row: item.row, status: 'matched', id, reason: '库内已存在，作为父级匹配' })
      }
    }
    for (const item of usable) {
      const values = item.values
      const level = normalize(values.记录层级)
      if (level === '试剂品类') continue
      const parentId = normalize(values.试剂编号) || parents.get(normalizeKey(values.试剂名称))
      if (!parentId) { report.skipped += 1; report.rows.push({ row: item.row, status: 'skipped', field: '试剂编号', reason: '子记录必须引用同文件或库内已存在的试剂品类' }); continue }
      if (level === '商业库存') {
        const key = `prd\u0000${[values.厂家, values.货号, values.批号].map(normalizeKey).join('\u0000')}`
        if ((counts.get(key) ?? 0) > 1) { report.skipped += 1; report.rows.push({ row: item.row, status: 'skipped', field: '批号', reason: 'CSV 内商业库存唯一键重复，重复组全部跳过' }); continue }
        try {
          const created = await this.createCommercial({ reagentId: parentId, name: values.库存名称 || values.试剂名称, manufacturer: values.厂家, catalogNumber: values.货号, batch: values.批号, location: values.位置, expiry: values.有效期, status: (values.状态 || '可用') as '可用' | '废弃' })
          report.created += 1; report.rows.push({ row: item.row, status: 'created', id: String(created.record.产品编号) })
        } catch (error) { report.skipped += 1; report.rows.push({ row: item.row, status: 'skipped', reason: error instanceof Error ? error.message : String(error) }) }
      } else if (level === '自配库存') {
        const key = `prep\u0000${hashText(JSON.stringify(values))}`
        if ((counts.get(key) ?? 0) > 1) { report.skipped += 1; report.rows.push({ row: item.row, status: 'skipped', field: '配制日期', reason: 'CSV 内自配库存重复，重复组全部跳过' }); continue }
        const fingerprint = hashText(JSON.stringify({ parentId, ...values }))
        const existingFingerprint = existingPrepFingerprints.get(fingerprint)
        if (existingFingerprint) { report.matched += 1; report.rows.push({ row: item.row, status: 'matched', id: existingFingerprint, reason: '相同导入指纹已存在，跳过重复创建' }); continue }
        const volume = Number(values.体积)
        if (!Number.isFinite(volume) || volume <= 0) { report.skipped += 1; report.rows.push({ row: item.row, status: 'skipped', field: '体积', reason: '体积必须为正数' }); continue }
        try {
          const created = await this.createPrepared({ reagentId: parentId, name: values.库存名称 || values.试剂名称, date: values.配制日期, volume, volumeUnit: values.体积单位 as 'µL' | 'mL' | 'L', location: values.位置, expiry: values.有效期, status: (values.状态 || '可用') as '可用' | '废弃', note: values.备注, body: values.正文, importFingerprint: fingerprint })
          const createdId = String(created.record.配制编号)
          existingPrepFingerprints.set(fingerprint, createdId)
          report.created += 1; report.rows.push({ row: item.row, status: 'created', id: createdId })
        } catch (error) { report.skipped += 1; report.rows.push({ row: item.row, status: 'skipped', reason: error instanceof Error ? error.message : String(error) }) }
      } else {
        report.skipped += 1; report.rows.push({ row: item.row, status: 'skipped', field: '记录层级', reason: '记录层级只能为试剂品类、商业库存或自配库存' })
      }
    }
    return report
  }

  async suggestTags(prefix = ''): Promise<string[]> {
    const key = normalizeKey(prefix)
    const values = new Set<string>()
    for (const row of await this.workspace.listRecords('通用试剂')) {
      const detail = await this.workspace.getRecord(row.path)
      for (const tag of Array.isArray(detail.record.标签) ? detail.record.标签.map(String) : []) if (!key || normalizeKey(tag).startsWith(key)) values.add(tag)
    }
    return [...values].sort((a, b) => a.localeCompare(b, 'zh-CN'))
  }

  async mutateTags(from: string, to?: string): Promise<{ changed: number }> {
    const source = normalize(from)
    const target = normalize(to ?? '')
    if (!source || (to !== undefined && !target)) throw new Error('标签不能为空')
    let changed = 0
    for (const row of await this.workspace.listRecords('通用试剂')) {
      const detail = await this.workspace.getRecord(row.path)
      const tags = Array.isArray(detail.record.标签) ? detail.record.标签.map(String) : []
      if (!tags.includes(source)) continue
      const next = [...new Set(tags.flatMap((tag) => tag === source ? (target ? [target] : []) : [tag]))]
      await this.saveSections({ reagentId: row.id, sections: ['basic'], values: { basic: { 标签: next } }, expectedHash: detail.hash })
      changed += 1
    }
    return { changed }
  }

  private async assertParentExists(reagentId: string): Promise<void> { await this.get(reagentId) }

  private async allocatePrepId(dateValue: string): Promise<{ id: string; ledgerKey: string; next: number }> {
    const date = parseDate(dateValue)
    if (!date) throw new Error('配制日期必须为有效日期')
    const dateKey = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}`
    const ledger = await this.vault.read(ledgerPath)
    const data = ledger ? ((parseYaml(ledger.content) as Record<string, unknown>) ?? {}) : {}
    const ledgerKey = `PREP-${dateKey}`
    const next = Number(data[ledgerKey] ?? 0) + 1
    if (next > 99) throw new Error(`当天配制记录编号已达到上限：PREP-${dateKey.slice(2)}-99`)
    return { id: `PREP-${dateKey.slice(2)}-${String(next).padStart(2, '0')}`, ledgerKey, next }
  }

}
