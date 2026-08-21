import { createHash, randomUUID } from 'node:crypto'
import { readdir, stat, readFile } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { basename, join, relative, resolve, sep } from 'node:path'
import matter from 'gray-matter'
import { v1DataRoot } from './v1'
import type { VaultRepository } from './index'
import { v1RecordSchemas, type V1RecordType } from '@sciloom/schemas'

export type MigrationFileKind = 'markdown' | 'attachment'

export interface MigrationFile {
  sourcePath: string
  relativePath: string
  kind: MigrationFileKind
  hash: string
  recordType?: string
  recordId?: string
  mappedRecordId?: string
  convertedContent?: string
  convertedHash?: string
  targetPath: string
}

export interface MigrationReviewRequirement { recordId: string; recordType: string; sourcePath: string; reason: string }

export interface MigrationPreflight {
  sourceRoot: string
  markdownFiles: number
  attachments: number
  hashes: Record<string, string>
  files: MigrationFile[]
  reviewRequired: MigrationReviewRequirement[]
  recipeCount?: number
  recipeCountDiscrepancy?: string
  recordCounts: Record<string, number>
  protocolMappings: Array<{ oldId: string; newId: string; sourcePath: string }>
  protocolReviewReports: ProtocolMigrationReviewReport[]
  recipeMappings: Array<{ oldId: string; newId: string; sourcePath: string }>
  recipeCountExpected: number
  inventoryMappings: Array<{ recordType: '通用试剂' | '商品试剂'; oldId: string; newId: string; sourcePath: string }>
  inventoryCandidates: MigrationProductCandidate[]
  literatureMappings: LiteratureMigrationMapping[]
  literatureBlockers: string[]
  literatureWarnings: string[]
  literatureMissingAttachments: LiteratureMissingAttachment[]
  inventoryBlockers: string[]
  blockers: string[]
  ready: boolean
}

export interface MigrationReviewResult {
  ready: boolean
  blockers: string[]
  reviewedRecordIds: string[]
  remainingReviewIds: string[]
  recipeCountConfirmed: boolean
  inventoryMappingConfirmed: boolean
  recipeCount?: number
  recipeCountExpected?: number
  recipeCountDiscrepancy?: string
  inventoryMappings?: MigrationPreflight['inventoryMappings']
  inventoryBlockers?: string[]
  literatureMappings?: MigrationPreflight['literatureMappings']
  literatureBlockers?: string[]
  literatureWarnings?: string[]
  literatureMissingAttachments?: MigrationPreflight['literatureMissingAttachments']
  protocolReviewReports?: MigrationPreflight['protocolReviewReports']
  missingAttachmentDecisions?: LiteratureMissingAttachmentDecision[]
}

export interface MigrationProductOverride { manufacturer: string; catalogNumber: string; batch: string; expiry?: string }

export interface MigrationProductCandidate {
  oldId: string
  newId: string
  sourcePath: string
  manufacturerRaw: string
  catalogNumberRaw: string
  batchRaw: string
  expiryRaw: string
}

export interface MigrationProductMappingInput {
  oldId: string
  manufacturer: string
  catalogNumber: string
  batch: string
  expiry?: string
}

export type LiteratureMigrationKind = '文献条目' | '文献精读' | '主题汇报' | '科研总结' | '文献附件'
export interface LiteratureMigrationMapping {
  kind: LiteratureMigrationKind
  oldId: string
  newId: string
  sourcePath: string
  targetPath: string
  hash: string
  relationIds: string[]
  attachmentRefs: string[]
  readingStage?: string
  status?: string
}
export interface LiteratureMissingAttachment {
  recordId: string
  reference: string
  sourcePath: string
  normalizedReference: string
  candidateBasename: string
}
export interface LiteratureMissingAttachmentDecision {
  recordId: string
  reference: string
  action: 'keepText'
  note: string
}
export interface ProtocolMigrationReviewReport {
  oldId: string
  newId: string
  sourcePath: string
  targetPath: string
  sourceHash: string
  convertedHash: string
  title: string
  sections: string[]
  materialCount: number
  stepCount: number
  sourceRelations: string[]
  targetRelations: string[]
  attachmentRefs: string[]
  changes: string[]
}

export interface MigrationReviewArtifactInput {
  productMappings: MigrationProductMappingInput[]
  missingAttachmentDecisions: LiteratureMissingAttachmentDecision[]
}

export interface MigrationExecution {
  executionId: string
  manifestPath: string
  targetPaths: string[]
  copiedFiles: number
  sourceRoot: string
}

const csvCell = (value: unknown): string => {
  const text = String(value ?? '')
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

interface MigrationGrant { root: string; expiresAt: number; preflight?: MigrationPreflight; reviewedRecordIds: Set<string>; recipeCountConfirmed: boolean; inventoryMappingConfirmed: boolean; productOverrides: Record<string, MigrationProductOverride>; missingAttachmentDecisions: Record<string, LiteratureMissingAttachmentDecision> }
interface PersistedExecution extends MigrationExecution { targetHashes: Record<string, string>; createdAt: string }

const migrationManifestRoot = `${v1DataRoot}/09_系统与审计/迁移记录`
const legacyTypeMap: Record<string, string> = { Protocol: '实验方案', protocol: '实验方案', '试剂实体': '通用试剂', '试剂产品': '商品试剂', '配方': '实验配方', '文献条目': '文献条目', '文献精读': '文献精读', '主题汇报': '主题汇报', '科研总结': '科研总结' }
const safeSegment = (value: string): string => value.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\.{2,}/g, '_').trim() || '_'
const stripQuotes = (value: unknown): string => String(value ?? '').replace(/^['"]|['"]$/g, '')
const confirmedMigrationValue = (value: unknown): string => {
  const text = stripQuotes(value).trim()
  return text && !/需确认|按实际|按来源/.test(text) ? text : ''
}
const validateConfirmedMigrationValue = (value: unknown, label: string): string => {
  const text = stripQuotes(value).trim()
  if (!text || /需确认|按实际|按来源/.test(text)) throw new Error(`${label} 仍为空或带有待确认标记`)
  return text
}
const protocolTitle = (data: Record<string, unknown>, fallback: string): string => stripQuotes(data.title ?? data.标题 ?? fallback)
const recordName = (data: Record<string, unknown>, fallback: string): string => stripQuotes(data.名称 ?? data.通用名称 ?? data.title ?? data.标题 ?? fallback)
const compareMigrationFiles = (left: MigrationFile, right: MigrationFile): number => {
  const idOrder = String(left.recordId ?? '').localeCompare(String(right.recordId ?? ''), undefined, { numeric: true, sensitivity: 'base' })
  return idOrder || left.relativePath.localeCompare(right.relativePath, undefined, { numeric: true, sensitivity: 'base' })
}

const extractIds = (value: unknown): string[] => {
  if (typeof value === 'string') return [...value.matchAll(/\b(?:REF|RD)-\d{4}-\d{4}\b|\bTRP-\d{4}-\d{4}\b|\bREPORT-\d{4}-\d{4}\b|\bSUM-(?:W|M|Y)-\d{4}-(?:W\d{2}|M\d{2}|Y\d{2})\b/g)].map((match) => match[0])
  if (Array.isArray(value)) return value.flatMap(extractIds)
  return []
}
const extractAttachmentRefs = (content: string): string[] => [...content.matchAll(/!?\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g)].map((match) => match[1]).filter((value) => /\.(?:pdf|pptx?|docx?|xlsx?|png|jpe?g|svg)$/i.test(value))
const extractLinkedIds = (content: string): string[] => [...content.matchAll(/!?\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g)]
  .filter((match) => !match[1].replace(/\\/g, '/').startsWith('99_归档/'))
  .flatMap((match) => [match[1], match[2] ?? ''])
  .flatMap(extractIds)
const extractRecordRefs = (value: unknown): string[] => {
  if (typeof value === 'string') return [...value.matchAll(/\b(?:BIO|PROT|REA|PRD|FRM|REC|REF|RD|TRP|REPORT|SUM)-[A-Za-z0-9_.-]+\b/g)].map((match) => match[0])
  if (Array.isArray(value)) return value.flatMap(extractRecordRefs)
  if (value && typeof value === 'object') return Object.values(value).flatMap(extractRecordRefs)
  return []
}
const markdownHeadings = (content: string): string[] => [...content.matchAll(/^#{1,6}\s+(.+)$/gm)].map((match) => match[1].trim()).filter(Boolean)
const markdownSectionBody = (content: string, headingPattern: RegExp): string => {
  const lines = content.split(/\r?\n/)
  const start = lines.findIndex((line) => /^#{1,6}\s+/.test(line) && headingPattern.test(line))
  if (start < 0) return ''
  const startLevel = (lines[start].match(/^#+/) ?? [''])[0].length
  const end = lines.slice(start + 1).findIndex((line) => {
    const level = (line.match(/^#+/) ?? [''])[0].length
    return level > 0 && level <= startLevel
  })
  return lines.slice(start + 1, end < 0 ? lines.length : start + 1 + end).join('\n')
}
const markdownMaterialCount = (content: string): number => {
  const section = markdownSectionBody(content, /材料|试剂|设备/)
  const rows = section.split(/\r?\n/).filter((line) => /^\s*\|/.test(line) && !/^\s*\|?\s*:?-{3,}/.test(line))
  return Math.max(0, rows.length - 1)
}
const markdownStepCount = (content: string): number => content.split(/\r?\n/).filter((line) => /^\s*\d+[.)、]\s+/.test(line)).length
const literatureRecordId = (data: Record<string, unknown>, recordType: string, fallback: string): string => {
  const field = recordType === '文献条目' ? '文献编号' : recordType === '文献精读' ? '精读编号' : recordType === '主题汇报' ? '汇报编号' : '总结编号'
  return stripQuotes(data[field] ?? data.id ?? fallback)
}
const literatureTargetDirectory = (recordType: string, data?: Record<string, unknown>): string => {
  if (recordType === '文献条目') return '05_文献/01_文献条目'
  if (recordType === '文献精读') return '05_文献/02_精读笔记'
  if (recordType === '主题汇报') return '05_文献/03_主题汇报'
  if (recordType === '科研总结') {
    const period = stripQuotes(data?.周期类型).replace('报', '')
    return `06_总结/${period === '月' ? '02_月报' : period === '年' ? '03_年报' : '01_周报'}`
  }
  return '05_文献/附件'
}
const literatureAttachmentTargetDirectory = (relativePath: string): string => relativePath.replace(/\\/g, '/').includes('05_科研总结/') ? '06_总结/附件' : '05_文献/附件'
const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const rewriteMissingLiteratureRefs = (content: string, decisions: Record<string, LiteratureMissingAttachmentDecision>): string => {
  let rewritten = content
  for (const decision of Object.values(decisions)) {
    if (decision.action !== 'keepText') continue
    const reference = decision.reference.replace(/\\/g, '/')
    const plainText = basename(reference)
    const pattern = new RegExp(`!?\\[\\[${escapeRegExp(reference)}(?:\\|[^\\]]+)?\\]\\]`, 'g')
    rewritten = rewritten.replace(pattern, plainText)
  }
  return rewritten
}
const rewriteLiteratureLinks = (content: string, idMap: Map<string, string>, pathMap: Map<string, string>, decisions: Record<string, LiteratureMissingAttachmentDecision> = {}): string => {
  let rewritten = rewriteMappedReferences(content, idMap)
  rewritten = rewriteMissingLiteratureRefs(rewritten, decisions)
  return rewritten.replace(/(!?\[\[)([^\]|]+)(\|[^\]]+)?(\]\])/g, (_match, open: string, target: string, alias: string | undefined, close: string) => {
    const normalized = target.replace(/\\/g, '/')
    const mapped = pathMap.get(normalized) ?? pathMap.get(basename(normalized))
    return `${open}${mapped ?? normalized}${alias ?? ''}${close}`
  })
}
const rewriteLiteratureValue = (value: unknown, idMap: Map<string, string>, pathMap: Map<string, string>, decisions: Record<string, LiteratureMissingAttachmentDecision> = {}): unknown => {
  if (typeof value === 'string') {
    let rewritten = rewriteMappedReferences(value, idMap)
    for (const [source, target] of pathMap) rewritten = rewritten.replaceAll(source, target)
    return rewriteMissingLiteratureRefs(rewritten, decisions)
  }
  if (Array.isArray(value)) return value.map((item) => rewriteLiteratureValue(item, idMap, pathMap, decisions))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, rewriteLiteratureValue(item, idMap, pathMap, decisions)]))
  return value
}
const rewriteLiteratureRecord = (content: string, data: Record<string, unknown>, recordType: string, idField: string, newId: string, idMap: Map<string, string>, pathMap: Map<string, string>, decisions: Record<string, LiteratureMissingAttachmentDecision> = {}): string => {
  const parsed = matter(content)
  const converted = rewriteLiteratureValue(parsed.data, idMap, pathMap, decisions) as Record<string, unknown>
  converted.记录类型 = recordType
  converted.模式版本 = 1
  converted[idField] = newId
  converted.迁移来源 = '首次 V1 迁移'
  return matter.stringify(rewriteLiteratureLinks(parsed.content, idMap, pathMap, decisions), converted)
}

function rewriteMappedReferences(content: string, mappings: Map<string, string>): string {
  // Rewrite only known legacy identifier families. This covers wikilink labels,
  // scalar relation fields and body references while leaving unrelated text intact.
  return content.replace(/\b(?:BIO|REA|PRD|FRM|REC)-[A-Za-z0-9_.-]+\b/gi, (id) => {
    const normalized = id.toUpperCase()
    const direct = mappings.get(normalized)
    if (direct) return direct
    const family = normalized.match(/^(?:BIO|REA|PRD|FRM|REC)-\d+/)?.[0]
    return family ? mappings.get(family) ?? id : id
  })
}

function rewriteMappedValue(value: unknown, mappings: Map<string, string>): unknown {
  if (typeof value === 'string') return rewriteMappedReferences(value, mappings)
  if (Array.isArray(value)) return value.map((item) => rewriteMappedValue(item, mappings))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, rewriteMappedValue(item, mappings)]))
  return value
}

function convertProtocolMarkdown(content: string, data: Record<string, unknown>, oldId: string, newId: string, mappings: Map<string, string>): string {
  const parsed = matter(content)
  const converted = { ...rewriteMappedValue(parsed.data, mappings) as Record<string, unknown>, 记录类型: '实验方案', 模式版本: 1, 方案编号: newId, 标题: protocolTitle(data, newId), title: undefined, 版本: String(data.版本 ?? '1.0.0'), 状态: '标准', 旧方案编号: oldId, 迁移来源: '首次 V1 迁移', 最后更新: String(data.最后更新 ?? new Date().toISOString().slice(0, 10)) }
  delete converted.title
  return matter.stringify(rewriteMappedReferences(parsed.content, mappings), converted)
}

function convertInventoryMarkdown(content: string, data: Record<string, unknown>, type: '通用试剂' | '商品试剂', oldId: string, newId: string, referenceMappings: Map<string, string>, override?: MigrationProductOverride): string {
  const parsed = matter(content)
  const name = recordName(data, newId)
  const converted: Record<string, unknown> = {
    ...rewriteMappedValue(parsed.data, referenceMappings) as Record<string, unknown>,
    记录类型: type,
    模式版本: 1,
    [type === '通用试剂' ? '试剂编号' : '产品编号']: newId,
    title: name,
    名称: name,
    旧记录编号: oldId,
    迁移来源: '首次 V1 迁移',
    最后更新: String(data.最后更新 ?? new Date().toISOString().slice(0, 10))
  }
  if (type === '通用试剂') {
    delete converted.状态
    delete converted.状态说明
  } else {
    converted.厂家 = override?.manufacturer ?? stripQuotes(data.厂家)
    converted.货号 = override?.catalogNumber ?? stripQuotes(data.货号)
    converted.批号 = override?.batch ?? stripQuotes(data.批号)
    converted.有效期 = override?.expiry ?? stripQuotes(data.有效期)
    const reagent = stripQuotes(data.对应试剂)
    if (reagent) converted.对应试剂 = rewriteMappedReferences(reagent, referenceMappings)
  }
  if (Array.isArray(converted.关联配方)) converted.关联配方 = converted.关联配方.map((value) => rewriteMappedReferences(String(value), referenceMappings))
  if (Array.isArray(converted.来源列表)) converted.来源列表 = converted.来源列表.map((value) => String(value))
  delete converted.title
  return matter.stringify(rewriteMappedReferences(parsed.content, referenceMappings), converted)
}

function convertRecipeMarkdown(content: string, data: Record<string, unknown>, oldId: string, newId: string, referenceMappings: Map<string, string>): string {
  const parsed = matter(content)
  const name = recordName(data, newId)
  const version = stripQuotes(data.版本 || '0.1.0')
  const converted = {
    ...rewriteMappedValue(parsed.data, referenceMappings) as Record<string, unknown>,
    记录类型: '实验配方',
    模式版本: 1,
    配方编号: newId,
    配方版本编号: `${newId}-v${version}`,
    名称: name,
    title: name,
    版本: version,
    旧配方编号: oldId,
    迁移来源: '首次 V1 迁移',
    最后更新: String(data.最后更新 ?? new Date().toISOString().slice(0, 10))
  }
  delete (converted as Record<string, unknown>).title
  return matter.stringify(rewriteMappedReferences(parsed.content, referenceMappings), converted)
}

export class MigrationV1Service {
  private readonly grants = new Map<string, MigrationGrant>()

  constructor(private readonly vault: VaultRepository) {}

  /** Creates a short-lived read-only grant for a user-selected legacy vault. */
  async grantSource(sourceRoot: string): Promise<{ token: string; sourceRoot: string; expiresAt: number }> {
    const root = resolve(sourceRoot)
    const info = await stat(root)
    if (!info.isDirectory()) throw new Error('迁移源必须是目录')
    const token = randomUUID()
    const expiresAt = Date.now() + 15 * 60 * 1000
    this.grants.set(token, { root, expiresAt, reviewedRecordIds: new Set(), recipeCountConfirmed: false, inventoryMappingConfirmed: false, productOverrides: {}, missingAttachmentDecisions: {} })
    return { token, sourceRoot: root, expiresAt }
  }

  private async resolveSource(sourceOrToken: string): Promise<{ root: string; display: string; grant?: MigrationGrant }> {
    const grant = this.grants.get(sourceOrToken)
    if (grant) {
      if (grant.expiresAt < Date.now()) { this.grants.delete(sourceOrToken); throw new Error('迁移源授权已过期，请重新选择源目录') }
      return { root: grant.root, display: grant.root, grant }
    }
    // Service-level fixtures may inspect a path within the configured vault. Renderer IPC accepts only grant tokens.
    const root = this.vault.resolvePath(sourceOrToken)
    return { root, display: sourceOrToken }
  }

  private async hashFile(path: string): Promise<string> {
    const hash = createHash('sha256')
    const stream = createReadStream(path)
    await new Promise<void>((resolvePromise, reject) => {
      stream.on('data', (chunk: Buffer | string) => hash.update(chunk))
      stream.once('end', () => resolvePromise())
      stream.once('error', reject)
    })
    return hash.digest('hex')
  }

  private targetPath(relativePath: string, data: Record<string, unknown> | undefined, sourceRoot: string): string {
    const normalized = relativePath.split(/[\\/]/).filter(Boolean).map(safeSegment)
    const recordType = typeof data?.记录类型 === 'string' ? legacyTypeMap[String(data.记录类型)] ?? String(data.记录类型) : undefined
    const known = recordType && Object.prototype.hasOwnProperty.call(v1RecordSchemas, recordType)
    const directory = known ? v1RecordSchemas[recordType as V1RecordType].directory : '09_系统与审计/迁移记录'
    const fileName = normalized.pop() ?? safeSegment(basename(sourceRoot))
    return join(v1DataRoot, directory, ...(known ? [safeSegment(fileName)] : normalized.concat(safeSegment(fileName)))).replace(/\\/g, '/')
  }

  private async parseMarkdown(path: string, relativePath: string, sourceRoot: string, hash: string): Promise<MigrationFile> {
    const content = await readFile(path, 'utf8')
    let data: Record<string, unknown> | undefined
    try { data = matter(content).data as Record<string, unknown> } catch { data = undefined }
    const rawType = typeof data?.记录类型 === 'string' ? String(data.记录类型) : undefined
    const recordType = rawType ? legacyTypeMap[rawType] ?? rawType : undefined
    const schema = recordType && Object.prototype.hasOwnProperty.call(v1RecordSchemas, recordType)
      ? v1RecordSchemas[recordType as V1RecordType]
      : undefined
    const recordId = recordType === '实验配方'
      ? String(data?.配方编号 ?? data?.[schema?.idField ?? ''] ?? data?.id ?? '') || undefined
      : schema
        ? String(data?.[schema.idField] ?? data?.Protocol编号 ?? data?.id ?? '') || undefined
        : String(data?.Protocol编号 ?? data?.id ?? '') || undefined
    return { sourcePath: path, relativePath, kind: 'markdown', hash, recordType, recordId, targetPath: this.targetPath(relativePath, data, sourceRoot) }
  }

  private isInsideVault(path: string): boolean {
    const root = resolve(this.vault.root)
    const candidate = resolve(path)
    return candidate === root || candidate.startsWith(`${root}${sep}`)
  }

  private async buildPreflight(source: { root: string; display: string }, grant?: MigrationGrant): Promise<MigrationPreflight> {
    const hashes: Record<string, string> = {}
    const files: MigrationFile[] = []
    let markdownFiles = 0
    let attachments = 0
    const visit = async (directory: string): Promise<void> => {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name)
        if (entry.isDirectory()) await visit(path)
        else if (entry.isFile()) {
          const hash = await this.hashFile(path)
          hashes[path] = hash
          const rel = relative(source.root, path).replace(/\\/g, '/')
          if (entry.name.toLowerCase().endsWith('.md')) { markdownFiles += 1; files.push(await this.parseMarkdown(path, rel, source.root, hash)) }
          else { attachments += 1; files.push({ sourcePath: path, relativePath: rel, kind: 'attachment', hash, targetPath: this.targetPath(rel, undefined, source.root) }) }
        }
      }
    }
    await visit(source.root)
    const officialProtocolFiles = files
      .filter((file) => file.kind === 'markdown' && file.recordType === '实验方案' && file.relativePath.replace(/\\/g, '/').startsWith('01_实验方案库/01_已确认方案/'))
      .sort((left, right) => String(left.recordId).localeCompare(String(right.recordId), undefined, { numeric: true }))
    const protocolMappings = officialProtocolFiles.map((file, index) => ({ oldId: file.recordId ?? '', newId: `PROT-${String(index + 1).padStart(3, '0')}`, sourcePath: file.sourcePath }))
    const protocolMap = new Map(protocolMappings.map((mapping) => [mapping.oldId.replace(/^['"]|['"]$/g, '').toUpperCase(), mapping.newId]))
    const protocolReviewReports: ProtocolMigrationReviewReport[] = []
    for (const mapping of protocolMappings) {
      const file = officialProtocolFiles.find((item) => item.sourcePath === mapping.sourcePath)
      if (file) {
        const sourceContent = await readFile(file.sourcePath, 'utf8')
        const sourceData = matter(sourceContent).data as Record<string, unknown>
        file.mappedRecordId = mapping.newId
        file.convertedContent = convertProtocolMarkdown(sourceContent, sourceData, mapping.oldId, mapping.newId, protocolMap)
        file.convertedHash = createHash('sha256').update(file.convertedContent).digest('hex')
        file.targetPath = `${v1DataRoot}/01_实验方案/01_正式版本/方案_${mapping.newId}-v1.0.0_${safeSegment(protocolTitle(sourceData, mapping.newId))}.md`.replace(/\\/g, '/')
        const sourceRelations = [...new Set(extractRecordRefs(sourceData))]
        const targetRelations = [...new Set(extractRecordRefs(matter(file.convertedContent).data))]
        protocolReviewReports.push({
          oldId: mapping.oldId,
          newId: mapping.newId,
          sourcePath: mapping.sourcePath,
          targetPath: file.targetPath,
          sourceHash: file.hash,
          convertedHash: file.convertedHash,
          title: protocolTitle(sourceData, mapping.newId),
          sections: markdownHeadings(sourceContent),
          materialCount: markdownMaterialCount(sourceContent),
          stepCount: markdownStepCount(sourceContent),
          sourceRelations,
          targetRelations,
          attachmentRefs: extractAttachmentRefs(sourceContent),
          changes: [`方案编号 ${mapping.oldId} → ${mapping.newId}`, '写入 V1 记录类型与模式版本', '生成 V1 正式版本目标路径', ...(sourceRelations.some((id) => id !== mapping.oldId && protocolMap.has(id.toUpperCase())) ? ['重写已识别方案关系'] : [])]
        })
      }
    }
    const mappedSources = new Set(protocolMappings.map((mapping) => mapping.sourcePath))
    const reviewRequired = [
      ...protocolMappings.map((mapping) => ({ recordId: mapping.newId, recordType: '实验方案', sourcePath: mapping.sourcePath, reason: `正式方案迁移：${mapping.oldId} → ${mapping.newId}，需要逐份人工审阅` })),
      // Draft plans are archived as legacy material and do not block the nine
      // official-plan review gate. Standalone legacy Protocol fixtures still
      // receive a review item when they do not live under the draft folder.
      ...files.filter((file) => {
        const relativePath = file.relativePath.replace(/\\/g, '/')
        return file.kind === 'markdown' && file.recordType === '实验方案' && file.recordId && !mappedSources.has(file.sourcePath) && !relativePath.startsWith('01_实验方案库/02_草稿方案/')
      }).map((file) => ({ recordId: file.recordId!, recordType: '实验方案', sourcePath: file.sourcePath, reason: '正式方案迁移需要逐份人工审阅' }))
    ]
    const recipeFiles = files.filter((file) => file.kind === 'markdown' && ['实验配方', '配方'].includes(file.recordType ?? '')).sort(compareMigrationFiles)
    const recipeMappings = recipeFiles.map((file, index) => ({ oldId: file.recordId ?? `LEGACY-RECIPE-${String(index + 1).padStart(3, '0')}`, newId: `REC-${String(index + 1).padStart(3, '0')}`, sourcePath: file.sourcePath }))
    const recipeMap = new Map(recipeMappings.map((item) => [item.oldId.replace(/^['"]|['"]$/g, '').toUpperCase(), item.newId]))
    const referenceMap = new Map([...protocolMap, ...recipeMap])
    for (const mapping of recipeMappings) {
      const file = recipeFiles.find((item) => item.sourcePath === mapping.sourcePath)
      if (file) {
        const sourceContent = await readFile(file.sourcePath, 'utf8')
        file.convertedContent = convertRecipeMarkdown(sourceContent, matter(sourceContent).data as Record<string, unknown>, mapping.oldId, mapping.newId, referenceMap)
        file.convertedHash = createHash('sha256').update(file.convertedContent).digest('hex')
        file.targetPath = `${v1DataRoot}/04_试剂/03_配方/${safeSegment(basename(file.relativePath, '.md'))}_${mapping.newId}.md`.replace(/\\/g, '/')
      }
    }
    const inventoryFiles = files.filter((file) => file.kind === 'markdown' && (file.recordType === '通用试剂' || file.recordType === '商品试剂')).sort(compareMigrationFiles)
    const reagentFiles = inventoryFiles.filter((file) => file.recordType === '通用试剂').sort(compareMigrationFiles)
    const productFiles = inventoryFiles.filter((file) => file.recordType === '商品试剂').sort(compareMigrationFiles)
    const reagentMappings = reagentFiles.map((file, index) => ({ recordType: '通用试剂' as const, oldId: file.recordId ?? `LEGACY-REA-${String(index + 1).padStart(3, '0')}`, newId: `REA-${String(index + 1).padStart(3, '0')}`, sourcePath: file.sourcePath }))
    const productMappings = productFiles.map((file, index) => ({ recordType: '商品试剂' as const, oldId: file.recordId ?? `LEGACY-PRD-${String(index + 1).padStart(3, '0')}`, newId: `PRD-${String(index + 1).padStart(3, '0')}`, sourcePath: file.sourcePath }))
    const inventoryMappings = [...reagentMappings, ...productMappings]
    const inventoryMap = new Map(inventoryMappings.map((item) => [item.oldId.replace(/^['"]|['"]$/g, '').toUpperCase(), item.newId]))
    const allReferenceMap = new Map([...referenceMap, ...inventoryMap])
    // Re-render recipes after inventory mappings are known so reagent/product
    // links in recipe bodies and frontmatter are migrated in the same pass.
    for (const mapping of recipeMappings) {
      const file = recipeFiles.find((item) => item.sourcePath === mapping.sourcePath)
      if (!file) continue
      const sourceContent = await readFile(file.sourcePath, 'utf8')
      file.convertedContent = convertRecipeMarkdown(sourceContent, matter(sourceContent).data as Record<string, unknown>, mapping.oldId, mapping.newId, allReferenceMap)
      file.convertedHash = createHash('sha256').update(file.convertedContent).digest('hex')
    }
    const inventoryCandidates: MigrationProductCandidate[] = []
    const inventoryBlockers: string[] = []
    for (const mapping of inventoryMappings) {
      const file = inventoryFiles.find((item) => item.sourcePath === mapping.sourcePath)
      if (!file) continue
      const sourceContent = await readFile(file.sourcePath, 'utf8')
      const sourceData = matter(sourceContent).data as Record<string, unknown>
      if (mapping.recordType === '商品试剂') {
        inventoryCandidates.push({
          oldId: mapping.oldId,
          newId: mapping.newId,
          sourcePath: mapping.sourcePath,
          manufacturerRaw: stripQuotes(sourceData.厂家),
          catalogNumberRaw: stripQuotes(sourceData.货号),
          batchRaw: stripQuotes(sourceData.批号),
          expiryRaw: stripQuotes(sourceData.有效期)
        })
        const override = grant?.productOverrides[mapping.oldId]
        const missing = ['厂家', '货号', '批号'].filter((field) => {
          const value = field === '厂家' ? override?.manufacturer : field === '货号' ? override?.catalogNumber : override?.batch
          return !stripQuotes(value ?? sourceData[field]).trim() || /需确认|按实际|按来源/.test(stripQuotes(value ?? sourceData[field]))
        })
        if (missing.length) inventoryBlockers.push(`${mapping.oldId} 缺少商品必填字段：${missing.join('、')}`)
      }
      file.convertedContent = convertInventoryMarkdown(sourceContent, sourceData, mapping.recordType, mapping.oldId, mapping.newId, allReferenceMap, grant?.productOverrides[mapping.oldId])
      file.convertedHash = createHash('sha256').update(file.convertedContent).digest('hex')
      const directory = mapping.recordType === '通用试剂' ? '04_试剂/01_通用试剂' : '04_试剂/02_商品试剂'
      file.targetPath = `${v1DataRoot}/${directory}/${safeSegment(recordName(sourceData, mapping.newId))}_${mapping.newId}.md`.replace(/\\/g, '/')
    }
    const literatureMappings: LiteratureMigrationMapping[] = []
    const literatureBlockers: string[] = []
    const literatureWarnings: string[] = []
    const literatureMissingAttachments: LiteratureMissingAttachment[] = []
    const literatureFiles = files.filter((file) => file.kind === 'markdown' && ['文献条目', '文献精读', '主题汇报', '科研总结'].includes(file.recordType ?? '')).sort(compareMigrationFiles)
    const literatureIdMap = new Map<string, string>()
    const literaturePathMap = new Map<string, string>()
    for (const file of literatureFiles) {
      const sourceContent = await readFile(file.sourcePath, 'utf8')
      const data = matter(sourceContent).data as Record<string, unknown>
      const recordType = String(file.recordType)
      const oldId = literatureRecordId(data, recordType, basename(file.relativePath, '.md'))
      const newId = oldId || `${recordType}-${literatureMappings.length + 1}`
      const targetDirectory = literatureTargetDirectory(recordType, data)
      const targetPath = `${v1DataRoot}/${targetDirectory}/${safeSegment(basename(file.relativePath, '.md'))}_${safeSegment(newId)}.md`.replace(/\\/g, '/')
      const relationIds = [...new Set([...Object.values(data).flatMap(extractIds), ...extractLinkedIds(sourceContent)].filter((id) => id !== oldId))]
      const attachmentRefs = extractAttachmentRefs(sourceContent)
      if (recordType === '文献精读') {
        const templateVersion = stripQuotes(data.阅读模板版本)
        const stage = stripQuotes(data.阅读阶段)
        if (!templateVersion) literatureWarnings.push(`${oldId} 使用旧版精读记录，保留原文并按兼容模式迁移`)
        else if (!/^M[0-3]$/.test(stage)) literatureBlockers.push(`${oldId} 阅读阶段无效：${stage || '空'}`)
      }
      literatureMappings.push({ kind: recordType as LiteratureMigrationKind, oldId, newId, sourcePath: file.sourcePath, targetPath, hash: file.hash, relationIds, attachmentRefs, readingStage: stripQuotes(data.阅读阶段) || undefined, status: stripQuotes(data.状态) || undefined })
      literatureIdMap.set(oldId.toUpperCase(), newId)
      const relativePath = file.relativePath.replace(/\\/g, '/')
      literaturePathMap.set(relativePath, targetPath)
      literaturePathMap.set(`01_正式知识库/${relativePath}`, targetPath)
      literaturePathMap.set(basename(file.relativePath), targetPath)
      literaturePathMap.set(basename(file.relativePath, '.md'), targetPath)
    }
    const literatureAttachmentFiles = files.filter((file) => {
      const relativePath = file.relativePath.replace(/\\/g, '/')
      return file.kind === 'attachment' && (relativePath.startsWith('03_文献阅读库/') || relativePath.includes('/03_文献阅读库/') || relativePath.startsWith('05_科研总结/') || relativePath.includes('/05_科研总结/'))
    }).sort(compareMigrationFiles)
    for (const file of literatureAttachmentFiles) {
      const targetPath = `${v1DataRoot}/${literatureAttachmentTargetDirectory(file.relativePath)}/${safeSegment(basename(file.relativePath))}`.replace(/\\/g, '/')
      literatureMappings.push({ kind: '文献附件', oldId: basename(file.relativePath), newId: basename(file.relativePath), sourcePath: file.sourcePath, targetPath, hash: file.hash, relationIds: [], attachmentRefs: [] })
      const relativePath = file.relativePath.replace(/\\/g, '/')
      literaturePathMap.set(relativePath, targetPath)
      literaturePathMap.set(`01_正式知识库/${relativePath}`, targetPath)
      literaturePathMap.set(basename(file.relativePath), targetPath)
    }
    for (const mapping of literatureMappings.filter((item) => item.kind !== '文献附件')) {
      const file = literatureFiles.find((item) => item.sourcePath === mapping.sourcePath)
      if (!file) continue
      const sourceContent = await readFile(file.sourcePath, 'utf8')
      const data = matter(sourceContent).data as Record<string, unknown>
      const idField = mapping.kind === '文献条目' ? '文献编号' : mapping.kind === '文献精读' ? '精读编号' : mapping.kind === '主题汇报' ? '汇报编号' : '总结编号'
      file.mappedRecordId = mapping.newId
      file.convertedContent = rewriteLiteratureRecord(sourceContent, data, mapping.kind, idField, mapping.newId, literatureIdMap, literaturePathMap, grant?.missingAttachmentDecisions)
      file.convertedHash = createHash('sha256').update(file.convertedContent).digest('hex')
      file.targetPath = mapping.targetPath
    }
    for (const mapping of literatureMappings.filter((item) => item.kind === '文献附件')) {
      const file = files.find((item) => item.sourcePath === mapping.sourcePath)
      if (file) file.targetPath = mapping.targetPath
    }
    const literatureIds = new Set(literatureMappings.filter((item) => item.kind !== '文献附件').map((item) => item.oldId.toUpperCase()))
    for (const mapping of literatureMappings.filter((item) => item.kind !== '文献附件')) {
      for (const relationId of mapping.relationIds) {
        if (/^(?:REF|RD|TRP|REPORT|SUM)-/i.test(relationId) && !literatureIds.has(relationId.toUpperCase())) {
          literatureBlockers.push(`${mapping.oldId} 的关系 ${relationId} 无法在迁移源中定位`)
        }
      }
      for (const attachmentRef of mapping.attachmentRefs) {
        const normalized = attachmentRef.replace(/\\/g, '/')
        if (!literaturePathMap.has(normalized) && !literaturePathMap.has(basename(normalized))) {
          literatureMissingAttachments.push({ recordId: mapping.oldId, reference: attachmentRef, sourcePath: mapping.sourcePath, normalizedReference: normalized, candidateBasename: basename(normalized) })
          if (!grant?.missingAttachmentDecisions[`${mapping.oldId}\u0000${attachmentRef}`]) literatureBlockers.push(`${mapping.oldId} 的附件 ${attachmentRef} 无法在迁移源中定位`)
        }
      }
    }
    const recipeCount = recipeMappings.length
    const recipeCountDiscrepancy = recipeCount === 20 ? '旧库识别到 20 份配方，需求清单为 21 份，需人工确认完整清单' : undefined
    const blockers: string[] = []
    if (!markdownFiles) blockers.push('来源目录没有 Markdown 记录')
    blockers.push(...inventoryBlockers)
    if (grant && this.isInsideVault(source.root)) blockers.push('迁移源必须位于 V1 数据根目录之外')
    if (grant && !this.isInsideVault(source.root)) {
      const targets = new Set<string>()
      for (const file of files) {
        if (targets.has(file.targetPath)) blockers.push(`迁移目标路径重复：${file.targetPath}`)
        targets.add(file.targetPath)
        if (await this.vault.read(file.targetPath)) blockers.push(`迁移目标已存在：${file.targetPath}`)
      }
    }
    const recordCounts: Record<string, number> = {}
    for (const file of files) if (file.kind === 'markdown' && file.recordType) recordCounts[file.recordType] = (recordCounts[file.recordType] ?? 0) + 1
    blockers.push(...literatureBlockers)
    return { sourceRoot: source.display, markdownFiles, attachments, hashes, files, reviewRequired, recipeCount, recipeCountDiscrepancy, recipeMappings, recipeCountExpected: 21, inventoryMappings, inventoryCandidates, literatureMappings, literatureBlockers, literatureWarnings, literatureMissingAttachments, inventoryBlockers, recordCounts, protocolMappings, protocolReviewReports, blockers, ready: blockers.length === 0 }
  }

  async preflight(sourceOrToken: string): Promise<MigrationPreflight> {
    const source = await this.resolveSource(sourceOrToken)
    const report = await this.buildPreflight(source, source.grant)
    if (source.grant) source.grant.preflight = report
    return report
  }

  async exportProductMappingTemplate(sourceToken: string): Promise<string> {
    const source = await this.resolveSource(sourceToken)
    if (!source.grant) throw new Error('商品映射模板必须使用只读源授权令牌')
    const report = source.grant.preflight ?? await this.preflight(sourceToken)
    const rows = report.inventoryCandidates.map((candidate) => [candidate.oldId, candidate.newId, candidate.sourcePath, candidate.manufacturerRaw, candidate.catalogNumberRaw, candidate.batchRaw, candidate.expiryRaw, confirmedMigrationValue(candidate.manufacturerRaw), confirmedMigrationValue(candidate.catalogNumberRaw), confirmedMigrationValue(candidate.batchRaw), confirmedMigrationValue(candidate.expiryRaw)])
    return `\uFEFF${['旧编号', 'V1编号', '来源文件', '厂家原值', '货号原值', '批号原值', '有效期原值', '厂家', '货号', '批号', '有效期'].join(',')}\n${rows.map((row) => row.map(csvCell).join(',')).join('\n')}\n`
  }

  async validateReviewArtifacts(sourceToken: string, input: MigrationReviewArtifactInput): Promise<{ productOverrides: Record<string, MigrationProductOverride>; missingAttachmentDecisions: LiteratureMissingAttachmentDecision[] }> {
    const source = await this.resolveSource(sourceToken)
    if (!source.grant) throw new Error('人工核对清单校验必须使用只读源授权令牌')
    const report = source.grant.preflight ?? await this.preflight(sourceToken)
    const products = report.inventoryMappings.filter((item) => item.recordType === '商品试剂')
    const expectedIds = new Set(products.map((item) => item.oldId))
    const seen = new Set<string>()
    const productOverrides: Record<string, MigrationProductOverride> = {}
    for (const row of input.productMappings) {
      if (!expectedIds.has(row.oldId)) throw new Error(`商品人工清单包含未知编号：${row.oldId}`)
      if (seen.has(row.oldId)) throw new Error(`商品人工清单包含重复编号：${row.oldId}`)
      seen.add(row.oldId)
      productOverrides[row.oldId] = { manufacturer: validateConfirmedMigrationValue(row.manufacturer, `${row.oldId} 厂家`), catalogNumber: validateConfirmedMigrationValue(row.catalogNumber, `${row.oldId} 货号`), batch: validateConfirmedMigrationValue(row.batch, `${row.oldId} 批号`), expiry: stripQuotes(row.expiry).trim() }
    }
    const missingProducts = [...expectedIds].filter((id) => !seen.has(id))
    if (missingProducts.length) throw new Error(`商品人工清单缺少编号：${missingProducts.join('、')}`)
    const expectedAttachments = new Map(report.literatureMissingAttachments.map((item) => [`${item.recordId}\u0000${item.reference}`, item]))
    const attachmentSeen = new Set<string>()
    for (const decision of input.missingAttachmentDecisions) {
      const key = `${decision.recordId}\u0000${decision.reference}`
      if (!expectedAttachments.has(key)) throw new Error(`缺失附件人工清单包含未知引用：${decision.recordId} / ${decision.reference}`)
      if (attachmentSeen.has(key)) throw new Error(`缺失附件人工清单包含重复引用：${decision.recordId} / ${decision.reference}`)
      attachmentSeen.add(key)
      if (decision.action !== 'keepText' || !decision.note.trim()) throw new Error(`缺失附件 ${decision.recordId} 的处理决定或说明无效`)
    }
    const missingAttachments = [...expectedAttachments.keys()].filter((key) => !attachmentSeen.has(key))
    if (missingAttachments.length) throw new Error(`缺失附件人工清单缺少 ${missingAttachments.length} 项处理决定`)
    return { productOverrides, missingAttachmentDecisions: input.missingAttachmentDecisions }
  }

  async applyReviewArtifacts(sourceToken: string, input: MigrationReviewArtifactInput): Promise<MigrationReviewResult> {
    const validated = await this.validateReviewArtifacts(sourceToken, input)
    return this.review(sourceToken, { reviewedRecordIds: [], recipeCountConfirmed: true, inventoryMappingConfirmed: true, productOverrides: validated.productOverrides, missingAttachmentDecisions: validated.missingAttachmentDecisions })
  }

  async review(sourceToken: string, input: { reviewedRecordIds: string[]; recipeCountConfirmed?: boolean; inventoryMappingConfirmed?: boolean; productOverrides?: Record<string, MigrationProductOverride>; missingAttachmentDecisions?: LiteratureMissingAttachmentDecision[] }): Promise<MigrationReviewResult> {
    const source = await this.resolveSource(sourceToken)
    if (!source.grant) throw new Error('迁移审阅必须使用只读源授权令牌')
    let report = source.grant.preflight ?? await this.preflight(sourceToken)
    for (const id of input.reviewedRecordIds) source.grant.reviewedRecordIds.add(id)
    if (input.recipeCountConfirmed) source.grant.recipeCountConfirmed = true
    if (input.inventoryMappingConfirmed) source.grant.inventoryMappingConfirmed = true
    if (input.productOverrides) {
      const productIds = new Set(report.inventoryMappings.filter((item) => item.recordType === '商品试剂').map((item) => item.oldId))
      const unknown = Object.keys(input.productOverrides).filter((id) => !productIds.has(id))
      if (unknown.length) throw new Error(`商品字段映射包含未知编号：${unknown.join('、')}`)
      Object.assign(source.grant.productOverrides, input.productOverrides)
      report = await this.preflight(sourceToken)
    }
    if (input.missingAttachmentDecisions) {
      const missing = new Map(report.literatureMissingAttachments.map((item) => [`${item.recordId}\u0000${item.reference}`, item]))
      for (const decision of input.missingAttachmentDecisions) {
        const key = `${decision.recordId}\u0000${decision.reference}`
        if (!missing.has(key)) throw new Error(`缺失附件处理决定无法匹配：${decision.recordId} / ${decision.reference}`)
        source.grant.missingAttachmentDecisions[key] = decision
      }
      report = await this.preflight(sourceToken)
    }
    const remaining = report.reviewRequired.map((item) => item.recordId).filter((id) => !source.grant!.reviewedRecordIds.has(id))
    const blockers = report.blockers.filter((item) => !report.inventoryBlockers.includes(item))
    if (remaining.length) blockers.push(`仍有 ${remaining.length} 份方案未完成人工审阅`)
    if (report.recipeCountDiscrepancy && !source.grant.recipeCountConfirmed) blockers.push(report.recipeCountDiscrepancy)
    const hasProductMappings = report.inventoryMappings.some((item) => item.recordType === '商品试剂')
    if (hasProductMappings && !source.grant.inventoryMappingConfirmed) blockers.push('商品试剂字段映射尚未人工确认')
    if (report.inventoryBlockers.length && source.grant.inventoryMappingConfirmed) blockers.push(...report.inventoryBlockers)
    const unresolvedMissingAttachments = report.literatureMissingAttachments.filter((item) => !source.grant!.missingAttachmentDecisions[`${item.recordId}\u0000${item.reference}`])
    if (unresolvedMissingAttachments.length) blockers.push(`仍有 ${unresolvedMissingAttachments.length} 个缺失附件未完成人工处理决定`)
    return {
      ready: blockers.length === 0,
      blockers,
      reviewedRecordIds: [...source.grant.reviewedRecordIds],
      remainingReviewIds: remaining,
      recipeCountConfirmed: source.grant.recipeCountConfirmed,
      inventoryMappingConfirmed: source.grant.inventoryMappingConfirmed,
      recipeCount: report.recipeCount,
      recipeCountExpected: report.recipeCountExpected,
      recipeCountDiscrepancy: report.recipeCountDiscrepancy,
      inventoryMappings: report.inventoryMappings,
      inventoryBlockers: report.inventoryBlockers,
      literatureMappings: report.literatureMappings,
      literatureBlockers: report.literatureBlockers,
      literatureWarnings: report.literatureWarnings,
      literatureMissingAttachments: report.literatureMissingAttachments,
      protocolReviewReports: report.protocolReviewReports,
      missingAttachmentDecisions: Object.values(source.grant.missingAttachmentDecisions)
    }
  }

  async execute(sourceToken: string): Promise<MigrationExecution> {
    const source = await this.resolveSource(sourceToken)
    if (!source.grant) throw new Error('迁移执行必须使用只读源授权令牌')
    const initialReport = source.grant.preflight ?? await this.preflight(sourceToken)
    const review = await this.review(sourceToken, { reviewedRecordIds: [], recipeCountConfirmed: source.grant.recipeCountConfirmed, inventoryMappingConfirmed: source.grant.inventoryMappingConfirmed })
    const report = source.grant.preflight ?? initialReport
    if (!report.ready || !review.ready) throw new Error(`迁移执行被阻断：${[...report.blockers, ...review.blockers.filter((item) => !report.blockers.includes(item))].join('；')}`)
    for (const file of report.files) {
      const currentHash = await this.hashFile(file.sourcePath)
      if (currentHash !== file.hash) throw new Error(`迁移源在预检后发生变化：${file.relativePath}`)
    }
    const executionId = randomUUID()
    const manifestPath = `${migrationManifestRoot}/迁移执行_${executionId}.json`
    const targetPaths = report.files.map((file) => file.targetPath)
    const targetHashes = Object.fromEntries(report.files.map((file) => [file.targetPath, file.convertedHash ?? file.hash]))
    const persisted: PersistedExecution = { executionId, manifestPath, targetPaths, targetHashes, copiedFiles: report.files.length, sourceRoot: report.sourceRoot, createdAt: new Date().toISOString() }
    const auditManifest = {
      ...persisted,
      review,
      productOverrides: source.grant.productOverrides,
      confirmedAt: new Date().toISOString(),
      preflight: report,
      missingAttachmentDecisions: source.grant.missingAttachmentDecisions
    }
    await this.vault.transaction([
      ...report.files.map((file) => file.convertedContent
        ? ({ kind: 'writeText' as const, target: file.targetPath, content: file.convertedContent, expectedHash: null })
        : ({ kind: 'copyFile' as const, sourcePath: file.sourcePath, target: file.targetPath, expectedSourceHash: file.hash, expectedHash: null, sourceAbsolute: true })),
      { kind: 'writeText' as const, target: manifestPath, content: JSON.stringify(auditManifest, null, 2), expectedHash: null }
    ])
    return persisted
  }

  async rollback(executionId: string): Promise<{ deleted: number; executionId: string }> {
    const files = await this.vault.listFiles(migrationManifestRoot)
    const manifestPath = files.find((path) => path.endsWith(`迁移执行_${executionId}.json`))
    if (!manifestPath) throw new Error(`迁移执行不存在：${executionId}`)
    const manifestFile = await this.vault.read(manifestPath)
    if (!manifestFile) throw new Error(`迁移清单不存在：${executionId}`)
    const manifest = JSON.parse(manifestFile.content) as PersistedExecution
    await this.vault.transaction([
      ...manifest.targetPaths.map((path) => ({ kind: 'deleteFile' as const, target: path, expectedHash: manifest.targetHashes[path] })),
      { kind: 'deleteFile' as const, target: manifestPath, expectedHash: manifestFile.hash }
    ])
    return { deleted: manifest.targetPaths.length, executionId }
  }

}
