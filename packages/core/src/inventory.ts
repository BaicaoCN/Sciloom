import type { V1RecordType } from '@sciloom/schemas'
import { V1WorkspaceService } from './v1'
import Papa from 'papaparse'

export const sampleTypes = ['质粒', '引物', '蛋白', '菌株', '细胞', '其他样品'] as const
export type SampleType = typeof sampleTypes[number]

export interface SampleInput {
  type: SampleType
  name: string
  fields?: Record<string, unknown>
  body?: string
}

export interface ProductInput {
  name: string
  manufacturer: string
  catalogNumber: string
  batch: string
  expiry?: string
  reagentId?: string
  fields?: Record<string, unknown>
}

export interface CsvImportRow {
  row: number
  status: 'created' | 'skipped'
  reason?: string
  field?: string
  id?: string
}

export interface CsvImportReport {
  total: number
  created: number
  skipped: number
  rows: CsvImportRow[]
}

export interface SampleNameCheck {
  available: boolean
  candidates: Array<{ id: string; title: string; path: string }>
}

const normalize = (value: unknown): string => String(value ?? '').trim()
type CsvDocument = { headers: string[]; rows: Array<{ row: number; cells: string[] }>; errors: Array<{ row: number; reason: string }> }

/** Strict RFC-4180 parser used for samples and inventory imports. It keeps quoted newlines intact and reports width/quote errors. */
const parseCsvDocument = (text: string): CsvDocument => {
  const source = text.replace(/^\uFEFF/, '')
  const parsed = Papa.parse<string[][]>(source, { header: false, skipEmptyLines: false, dynamicTyping: false, delimiter: ',', newline: '', fastMode: false })
  const rawRows = parsed.data.map((cells) => cells.map((cell) => String(cell ?? '')))
  const headers = rawRows.shift()?.map((header) => header.trim()) ?? []
  const errors: Array<{ row: number; reason: string }> = parsed.errors.map((error) => ({ row: (error.row ?? 0) + 1, reason: error.message || error.code }))
  const rows: Array<{ row: number; cells: string[] }> = []
  for (const [index, cells] of rawRows.entries()) {
    const row = index + 2
    if (!cells.some((value) => value.trim() !== '')) continue
    if (cells.length !== headers.length) {
      errors.push({ row, reason: `列数不匹配：期望 ${headers.length} 列，实际 ${cells.length} 列` })
      continue
    }
    rows.push({ row, cells: cells.map((value) => value.trim()) })
  }
  return { headers, rows, errors }
}

const parseCsv = (text: string): Record<string, string>[] => {
  const document = parseCsvDocument(text)
  return document.rows.map(({ cells }) => Object.fromEntries(document.headers.map((header, index) => [header || '未命名字段', cells[index] ?? ''])))
}

const field = (row: Record<string, string>, names: string[]): string => {
  const key = Object.keys(row).find((candidate) => names.includes(candidate.trim().toLowerCase()) || names.includes(candidate.trim()))
  return key ? normalize(row[key]) : ''
}

const sampleSpecificFields: Record<SampleType, string[]> = {
  质粒: ['抗性', '核酸序列'],
  引物: ['核酸序列', '方向', 'Tm', '用途', '靶标'],
  蛋白: ['蛋白序列', '长度', '分子量', '蛋白标签', '纯化信息'],
  菌株: ['物种', '培养条件'],
  细胞: ['物种', '培养条件'],
  其他样品: []
}

const sampleCsvHeaders = ['样品类型', '名称', '状态', '位置', '标签', '抗性', '核酸序列', '方向', 'Tm', '用途', '靶标', '蛋白序列', '长度', '分子量', '蛋白标签', '纯化信息', '物种', '培养条件', '正文']
export const sampleCsvTemplate = `\uFEFF${sampleCsvHeaders.join(',')}\n`

const expiryStatus = (expiry: string, today = new Date()): '有效' | '即将到期' | '已过期' | '未知' => {
  if (!expiry) return '未知'
  const date = new Date(expiry)
  if (!Number.isFinite(date.getTime())) return '未知'
  const now = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()
  const target = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  if (target < now) return '已过期'
  if (target <= now + 30 * 86400000) return '即将到期'
  return '有效'
}

export class InventoryService {
  constructor(private readonly workspace: V1WorkspaceService) {}

  sampleCsvTemplate(): string { return sampleCsvTemplate }

  async checkSampleName(type: SampleType, name: string, excludeId?: string): Promise<SampleNameCheck> {
    const normalizedName = normalize(name)
    if (!normalizedName) return { available: false, candidates: [] }
    const candidates = (await this.workspace.listRecords(type))
      .filter((row) => row.id !== excludeId && normalize(row.title) === normalizedName)
      .map((row) => ({ id: row.id, title: row.title, path: row.path }))
    return { available: candidates.length === 0, candidates }
  }

  async suggestSampleTags(prefix = ''): Promise<string[]> {
    const normalized = normalize(prefix)
    const tags = new Set<string>()
    for (const type of sampleTypes) for (const row of await this.workspace.listRecords(type)) {
      const detail = await this.workspace.getRecord(row.path)
      const values = Array.isArray(detail.record.标签) ? detail.record.标签 : []
      for (const value of values.map(String)) if (!normalized || value.toLocaleLowerCase().startsWith(normalized.toLocaleLowerCase())) tags.add(value)
    }
    return [...tags].sort((left, right) => left.localeCompare(right, 'zh-CN'))
  }

  async mutateSampleTags(from: string, to?: string): Promise<{ changed: number }> {
    const source = normalize(from)
    const target = normalize(to ?? '')
    if (!source) throw new Error('原标签不能为空')
    if (to !== undefined && !target) throw new Error('目标标签不能为空')
    let changed = 0
    for (const type of sampleTypes) for (const row of await this.workspace.listRecords(type)) {
      const detail = await this.workspace.getRecord(row.path)
      const tags = Array.isArray(detail.record.标签) ? detail.record.标签.map(String) : []
      if (!tags.includes(source)) continue
      const nextTags = [...new Set(tags.flatMap((tag) => tag === source ? (target ? [target] : []) : [tag]))]
      await this.workspace.saveSection({ recordType: type, recordId: row.id, section: 'record', value: { record: { ...detail.record, 标签: nextTags }, body: detail.body }, expectedHash: detail.hash })
      changed += 1
    }
    return { changed }
  }

  async createSample(input: SampleInput) {
    const name = normalize(input.name)
    if (!name) throw new Error('样品名称不能为空')
    const check = await this.checkSampleName(input.type, name)
    if (!check.available) throw new Error(`样品名称已存在：${name}（${check.candidates.map((candidate) => candidate.id).join('、')}）`)
    const allowed = new Set(['状态', '位置', '标签', ...sampleSpecificFields[input.type]])
    const inputFields = Object.fromEntries(Object.entries(input.fields ?? {}).filter(([key]) => allowed.has(key)))
    const status = inputFields.状态 === undefined || inputFields.状态 === '' ? '可用' : inputFields.状态
    if (status !== '可用' && status !== '不可用') throw new Error('样品状态只能为可用或不可用')
    const fields = { ...inputFields, 名称: name, 状态: status, 位置: normalize(inputFields.位置), 标签: Array.isArray(inputFields.标签) ? inputFields.标签.map(normalize).filter(Boolean) : normalize(inputFields.标签).split(/[,，]/).map(normalize).filter(Boolean) }
    return this.workspace.createRecord(input.type, { title: name, fields, body: input.body })
  }

  async importSamplesCsv(text: string): Promise<CsvImportReport> {
    const document = parseCsvDocument(text)
    const report: CsvImportReport = { total: document.rows.length, created: 0, skipped: 0, rows: [] }
    const required = new Set(['样品类型', '名称'])
    const headers = new Set(document.headers)
    const missing = [...required].filter((header) => !headers.has(header))
    const duplicateHeaders = document.headers.filter((header, index) => header && document.headers.indexOf(header) !== index)
    const unknownHeaders = document.headers.filter((header) => !sampleCsvHeaders.includes(header))
    if (missing.length) return { ...report, skipped: document.rows.length, rows: [{ row: 1, status: 'skipped', field: '表头', reason: `缺少必需列：${missing.join('、')}` }] }
    if (duplicateHeaders.length) return { ...report, skipped: document.rows.length, rows: [{ row: 1, status: 'skipped', field: '表头', reason: `表头重复：${[...new Set(duplicateHeaders)].join('、')}` }] }
    if (unknownHeaders.length || document.headers.some((header) => !header.trim())) return { ...report, skipped: document.rows.length, rows: [{ row: 1, status: 'skipped', field: '表头', reason: '存在未知或空表头：' + ([...new Set(unknownHeaders.filter(Boolean))].join('、') || '空表头') }] }
    const parseErrorRows = new Set(document.errors.map((error) => error.row))
    report.skipped += parseErrorRows.size
    for (const error of document.errors) report.rows.push({ row: error.row, status: 'skipped', field: 'CSV', reason: error.reason })
    const rows = document.rows.map(({ row, cells }) => Object.fromEntries(document.headers.map((header, index) => [header || '未命名字段', cells[index] ?? ''])))
    const normalizedKeys = rows.map((row) => `${field(row, ['样品类型', '类型', 'type'])}\u0000${field(row, ['名称', 'name', '样品名称'])}`)
    const counts = new Map<string, number>()
    for (const key of normalizedKeys) if (!key.startsWith('\u0000')) counts.set(key, (counts.get(key) ?? 0) + 1)
    const existingNames = new Map<string, Set<string>>()
    for (const type of sampleTypes) existingNames.set(type, new Set((await this.workspace.listRecords(type)).map((row) => normalize(row.title))))
    for (const [index, row] of rows.entries()) {
      const sourceRow = document.rows[index]?.row ?? index + 2
      if (parseErrorRows.has(sourceRow)) continue
      const type = field(row, ['样品类型', '类型', 'type']) as SampleType
      const name = field(row, ['名称', 'name', '样品名称'])
      if (!sampleTypes.includes(type) || !name) {
        report.skipped += 1
        report.rows.push({ row: sourceRow, status: 'skipped', field: !sampleTypes.includes(type) ? '样品类型' : '名称', reason: !sampleTypes.includes(type) ? '样品类型无效' : '缺少样品名称' })
        continue
      }
      const key = `${type}\u0000${name}`
      if ((counts.get(key) ?? 0) > 1) {
        report.skipped += 1
        report.rows.push({ row: sourceRow, status: 'skipped', field: '名称', reason: 'CSV 内存在同类型重复名称，重复组全部跳过' })
        continue
      }
      if (existingNames.get(type)?.has(name)) {
        report.skipped += 1
        report.rows.push({ row: sourceRow, status: 'skipped', field: '名称', reason: '库内已存在同类型同名样品' })
        continue
      }
      const numeric = (names: string[], label: string): number | undefined => {
        const value = field(row, names)
        if (!value) return undefined
        const parsed = Number(value)
        if (!Number.isFinite(parsed) || parsed < 0) throw new Error(`${label}必须为非负数字`)
        return parsed
      }
      const rawStatus = field(row, ['状态', 'status'])
      if (rawStatus && rawStatus !== '可用' && rawStatus !== '不可用') {
        report.skipped += 1
        report.rows.push({ row: sourceRow, status: 'skipped', field: '状态', reason: '状态只能为可用或不可用' })
        continue
      }
      try {
      const candidateFields: Record<string, unknown> = {
        状态: rawStatus || '可用',
        位置: field(row, ['位置', 'location']),
        标签: field(row, ['标签', 'tags']).split(/[,，]/).map((item) => item.trim()).filter(Boolean),
        抗性: field(row, ['抗性', 'resistance']),
        核酸序列: field(row, ['核酸序列', 'sequence', 'dna']),
        方向: field(row, ['方向', 'direction']),
        Tm: numeric(['Tm', 'tm'], 'Tm'),
        用途: field(row, ['用途', 'use']),
        靶标: field(row, ['靶标', 'target']),
        蛋白序列: field(row, ['蛋白序列', 'proteinsequence']),
        长度: numeric(['长度', 'length'], '长度'),
        分子量: numeric(['分子量', 'molecularweight'], '分子量'),
        蛋白标签: field(row, ['蛋白标签', 'proteintag']),
        纯化信息: field(row, ['纯化信息', 'purification']),
        物种: field(row, ['物种', 'species']),
        培养条件: field(row, ['培养条件', 'culture']),
      }
      const allowed = new Set(['状态', '位置', '标签', ...sampleSpecificFields[type]])
      const fields = Object.fromEntries(Object.entries(candidateFields).filter(([key, value]) => allowed.has(key) && (value !== '' && value !== undefined || key === '状态')))
      const body = field(row, ['正文', 'body'])
        const created = await this.createSample({ type, name, fields, body })
        report.created += 1
        existingNames.get(type)?.add(name)
        report.rows.push({ row: sourceRow, status: 'created', id: String(created.record.样品编号 ?? '') })
      } catch (error) {
        report.skipped += 1
        report.rows.push({ row: sourceRow, status: 'skipped', reason: error instanceof Error ? error.message : String(error) })
      }
    }
    return report
  }

  async createReagent(input: { name: string; fields?: Record<string, unknown>; body?: string }) {
    const name = normalize(input.name)
    if (!name) throw new Error('通用试剂名称不能为空')
    const existing = await this.workspace.listRecords('通用试剂')
    if (existing.some((row) => row.title === name)) throw new Error(`通用试剂名称已存在：${name}`)
    return this.workspace.createRecord('通用试剂', { title: name, fields: { 名称: name, ...input.fields }, body: input.body })
  }

  async createProduct(input: ProductInput) {
    const name = normalize(input.name)
    const manufacturer = normalize(input.manufacturer)
    const catalogNumber = normalize(input.catalogNumber)
    const batch = normalize(input.batch)
    if (!name) throw new Error('商品试剂名称不能为空')
    if (!manufacturer) throw new Error('商品试剂厂家不能为空')
    if (!catalogNumber) throw new Error('商品试剂货号不能为空')
    if (!batch) throw new Error('商品试剂批号不能为空')
    const existing = await this.workspace.listRecords('商品试剂')
    for (const row of existing) {
      const detail = await this.workspace.getRecord(row.path)
      if (normalize(detail.record.厂家) === manufacturer && normalize(detail.record.货号) === catalogNumber && normalize(detail.record.批号) === batch) throw new Error(`商品试剂唯一键已存在：${manufacturer}/${catalogNumber}/${batch}`)
    }
    const safeFields = Object.fromEntries(Object.entries(input.fields ?? {}).filter(([key]) => !['名称', '厂家', '货号', '批号', '状态'].includes(key)))
    return this.workspace.createRecord('商品试剂', {
      title: name,
      fields: {
        ...safeFields,
        名称: name,
        厂家: manufacturer,
        货号: catalogNumber,
        批号: batch,
        有效期: normalize(input.expiry),
        状态: '可用',
        // Legacy import compatibility: active reagent writes use ReagentService,
        // which always requires a real parent REA. Old CSV fixtures may omit it.
        对应试剂: [input.reagentId || '[[REA-001]]']
      }
    })
  }

  async importProductsCsv(text: string): Promise<CsvImportReport> {
    const rows = parseCsv(text)
    const report: CsvImportReport = { total: rows.length, created: 0, skipped: 0, rows: [] }
    for (const [index, row] of rows.entries()) {
      const name = field(row, ['名称', 'name', '商品名称'])
      const batch = field(row, ['批号', 'batch', 'lot'])
      if (!name || !batch) {
        report.skipped += 1
        report.rows.push({ row: index + 2, status: 'skipped', reason: '缺少名称或批号' })
        continue
      }
      try {
        const created = await this.createProduct({
          name,
          batch,
          manufacturer: field(row, ['厂家', 'manufacturer']),
          catalogNumber: field(row, ['货号', 'catalog', 'catalognumber']),
          expiry: field(row, ['有效期', 'expiry', 'expiration']),
          reagentId: field(row, ['对应试剂', 'reagentid']) || undefined
        })
        report.created += 1
        report.rows.push({ row: index + 2, status: 'created', id: String(created.record.产品编号 ?? '') })
      } catch (error) {
        report.skipped += 1
        report.rows.push({ row: index + 2, status: 'skipped', reason: error instanceof Error ? error.message : String(error) })
      }
    }
    return report
  }

  async calculateExpiry(): Promise<Array<{ id: string; name: string; expiry: string; status: string }>> {
    const records = await this.workspace.listRecords('商品试剂')
    const result: Array<{ id: string; name: string; expiry: string; status: string }> = []
    for (const row of records) {
      const detail = await this.workspace.getRecord(row.path)
      const expiry = normalize(detail.record.有效期)
      result.push({ id: row.id, name: row.title, expiry, status: expiryStatus(expiry) })
    }
    return result
  }

  async scaleRecipe(recipeId: string, factor: number) {
    if (!Number.isFinite(factor) || factor <= 0) throw new Error('配方缩放倍数必须大于 0')
    const detail = await this.workspace.getRecord(recipeId)
    const record = structuredClone(detail.record)
    const scale = (value: unknown): unknown => {
      if (typeof value === 'number') return value * factor
      if (Array.isArray(value)) return value.map(scale)
      if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, scale(item)]))
      return value
    }
    return { ...detail, record: scale(record) as Record<string, unknown>, scaleFactor: factor }
  }
}

export { expiryStatus, parseCsv }
