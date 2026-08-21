import { DatabaseSync } from 'node:sqlite'
import crypto from 'node:crypto'
import { dirname, extname } from 'node:path'
import { mkdir, stat } from 'node:fs/promises'
import matter from 'gray-matter'
import { parse as parseYaml } from 'yaml'
import { ExtractorHost } from './attachments/extractor-host'
import type { VaultRepository } from './index'
import { isV1BusinessRecordPath } from './v1'
import { sampleRecordSchema, v1RecordSchemas } from '@sciloom/schemas'

const v1DataRoot = '60_SciLoom数据'
const sampleRecordTypes = new Set(['质粒', '引物', '蛋白', '菌株', '细胞', '其他样品'])
const mapConcurrent = async <T, R>(items: T[], concurrency: number, worker: (item: T) => Promise<R>): Promise<R[]> => {
  const result: R[] = new Array(items.length)
  let cursor = 0
  const run = async (): Promise<void> => {
    while (true) {
      const index = cursor
      cursor += 1
      if (index >= items.length) return
      result[index] = await worker(items[index])
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => run()))
  return result
}

type YamlAttachmentCandidate = { reference: string; section: string; eventGuid: string }
const collectYamlAttachmentCandidates = (data: unknown): YamlAttachmentCandidate[] => {
  const result: YamlAttachmentCandidate[] = []
  const collectList = (value: unknown, section: string, eventGuid = ''): void => {
    if (!Array.isArray(value)) return
    for (const item of value) {
      if (typeof item === 'string') { result.push({ reference: item, section, eventGuid }); continue }
      if (!item || typeof item !== 'object') continue
      const object = item as Record<string, unknown>
      if (typeof object.路径 === 'string') result.push({ reference: object.路径, section, eventGuid })
    }
  }
  if (!data || typeof data !== 'object') return result
  const object = data as Record<string, unknown>
  collectList(object.附件, 'yaml')
  if (Array.isArray(object.制备事件)) for (const event of object.制备事件) {
    if (!event || typeof event !== 'object') continue
    const eventObject = event as Record<string, unknown>
    collectList(eventObject.附件, 'preparationEvents', typeof eventObject.事件GUID === 'string' ? eventObject.事件GUID : '')
  }
  return result
}
const normalizeRelationTarget = (value: unknown): string => String(value ?? '').trim().replace(/^!?\[\[/, '').replace(/\]\]$/, '').split('|')[0].split('#')[0].trim()

export interface SearchHit {
  path: string
  title: string
  recordType: string
  excerpt: string
  id?: string
  status?: string
  tags?: string[]
}

export type IndexState = {
  phase: 'cached' | 'scanning' | 'ready' | 'error'
  scanned: number
  total: number
  error?: string
}

export interface IndexRunSummary { runId: string; startedAt: number; finishedAt?: number; scanned: number; status: 'running' | 'ready' | 'failed' }

export interface QualityIssue {
  id: number
  path: string
  recordType: string
  recordId: string
  severity: 'error' | 'warning'
  category: string
  message: string
}

export interface AttachmentSummary {
  path: string
  name: string
  extension: string
  size: number
  hash: string
  modifiedAt: number
}

export interface RelationSummary {
  sourcePath: string
  target: string
  field: string
  kind: 'yaml' | 'wikilink'
}
export interface AttachmentReference { sourcePath: string; attachmentPath: string; kind: string; sourceSection?: string; eventGuid?: string; referenceForm?: string; targetHash?: string; parseState?: string }
export interface ExternalPathSummary { sourcePath: string; externalPath: string }
export interface SavedView { viewId: string; moduleId: string; name: string; definition: Record<string, unknown>; updatedAt: number }

export class VaultIndexer {
  private db: DatabaseSync | null = null
  private ftsVirtual = false
  private currentState: IndexState = { phase: 'cached', scanned: 0, total: 0 }
  private readonly listeners = new Set<(state: IndexState) => void>()
  private readonly extractorHost = new ExtractorHost()
  private activeRebuild: Promise<number> | null = null

  constructor(private readonly databasePath: string) {}

  onState(listener: (state: IndexState) => void): () => void {
    this.listeners.add(listener)
    listener(this.currentState)
    return () => this.listeners.delete(listener)
  }

  state(): IndexState { return this.currentState }

  private setState(state: IndexState): void {
    this.currentState = state
    for (const listener of this.listeners) listener(state)
  }

  async open(): Promise<void> {
    await mkdir(dirname(this.databasePath), { recursive: true })
    this.db = new DatabaseSync(this.databasePath)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS records (path TEXT PRIMARY KEY, title TEXT, record_type TEXT, updated_at TEXT);
      CREATE TABLE IF NOT EXISTS v1_records (path TEXT PRIMARY KEY, record_id TEXT, record_type TEXT, title TEXT, status TEXT, modified_at INTEGER, quality_state TEXT DEFAULT 'valid');
      CREATE INDEX IF NOT EXISTS idx_v1_records_type ON v1_records(record_type);
      CREATE TABLE IF NOT EXISTS links (source_path TEXT NOT NULL, target TEXT NOT NULL, relation_field TEXT NOT NULL, kind TEXT NOT NULL, PRIMARY KEY(source_path, target, relation_field, kind));
      CREATE INDEX IF NOT EXISTS idx_links_target ON links(target);
      CREATE TABLE IF NOT EXISTS fields (record_path TEXT NOT NULL, field_key TEXT NOT NULL, field_value TEXT NOT NULL, value_type TEXT NOT NULL, PRIMARY KEY(record_path, field_key));
      CREATE INDEX IF NOT EXISTS idx_fields_key_value ON fields(field_key, field_value);
      CREATE TABLE IF NOT EXISTS attachments (path TEXT PRIMARY KEY, name TEXT NOT NULL, extension TEXT NOT NULL, size INTEGER NOT NULL, hash TEXT NOT NULL, modified_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS attachment_refs (source_path TEXT NOT NULL, attachment_path TEXT NOT NULL, kind TEXT NOT NULL, source_section TEXT NOT NULL DEFAULT '', event_guid TEXT NOT NULL DEFAULT '', reference_form TEXT NOT NULL DEFAULT '', target_hash TEXT NOT NULL DEFAULT '', parse_state TEXT NOT NULL DEFAULT 'valid', PRIMARY KEY(source_path, attachment_path, kind, source_section, event_guid));
      CREATE TABLE IF NOT EXISTS trashed_attachment_roots (root TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS external_paths (source_path TEXT NOT NULL, external_path TEXT NOT NULL, PRIMARY KEY(source_path, external_path));
      CREATE TABLE IF NOT EXISTS quality_issues (id INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT NOT NULL, record_type TEXT NOT NULL, record_id TEXT NOT NULL, severity TEXT NOT NULL, category TEXT NOT NULL, message TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_quality_path ON quality_issues(path);
      CREATE TABLE IF NOT EXISTS index_runs (run_id TEXT PRIMARY KEY, started_at INTEGER NOT NULL, finished_at INTEGER, scanned INTEGER NOT NULL, status TEXT NOT NULL, error TEXT);
      CREATE TABLE IF NOT EXISTS index_failures (run_id TEXT NOT NULL, path TEXT NOT NULL, message TEXT NOT NULL, PRIMARY KEY(run_id, path));
      CREATE TABLE IF NOT EXISTS saved_views (view_id TEXT PRIMARY KEY, module_id TEXT NOT NULL, name TEXT NOT NULL, definition_json TEXT NOT NULL, updated_at INTEGER NOT NULL);
    `)
    for (const column of ['source_section TEXT NOT NULL DEFAULT \'\'', 'event_guid TEXT NOT NULL DEFAULT \'\'', 'reference_form TEXT NOT NULL DEFAULT \'\'', 'target_hash TEXT NOT NULL DEFAULT \'\'', 'parse_state TEXT NOT NULL DEFAULT \'valid\'']) {
      try { this.db.exec(`ALTER TABLE attachment_refs ADD COLUMN ${column}`) } catch { /* column already exists */ }
    }
    try {
      this.db.exec('CREATE VIRTUAL TABLE IF NOT EXISTS records_fts USING fts5(path UNINDEXED, title, record_type, body);')
      this.ftsVirtual = true
    } catch {
      this.db.exec('CREATE TABLE IF NOT EXISTS records_fts (path TEXT PRIMARY KEY, title TEXT NOT NULL, record_type TEXT NOT NULL, body TEXT NOT NULL);')
      this.ftsVirtual = false
    }
  }

  async rebuild(vault: VaultRepository): Promise<number> {
    if (this.activeRebuild) return this.activeRebuild
    const task = this.rebuildInternal(vault)
    this.activeRebuild = task
    try { return await task } finally { this.activeRebuild = null }
  }

  private async rebuildInternal(vault: VaultRepository): Promise<number> {
    if (!this.db) await this.open()
    const db = this.db!
    const paths = (await vault.listMarkdown(v1DataRoot)).filter((path) => isV1BusinessRecordPath(path))
    const runId = crypto.randomUUID()
    const startedAt = Date.now()
    db.prepare('INSERT INTO index_runs(run_id, started_at, scanned, status) VALUES (?, ?, ?, ?)').run(runId, startedAt, 0, 'running')
    this.setState({ phase: 'scanning', scanned: 0, total: paths.length })
    const records: Array<[string, string, string, string]> = []
    const v1Records: Array<[string, string, string, string, string, number, string]> = []
    const fts: Array<[string, string, string, string]> = []
    const links: Array<[string, string, string, string]> = []
    const attachmentRefs: Array<[string, string, string, string, string, string]> = []
    const attachmentLinkCandidates: Array<[string, string, string, string, string]> = []
    const externalPaths: Array<[string, string]> = []
    const qualityIssues: Array<[string, string, string, string, string, string]> = []
    const fields: Array<[string, string, string, string]> = []
    const seenIds = new Map<string, string>()
    const trashedAttachmentRoots: string[] = []
    try {
      const trashRoot = `${v1DataRoot}/09_系统与审计/回收站`
      for (const manifestPath of await vault.listFiles(trashRoot)) {
        if (!manifestPath.toLowerCase().endsWith('.yaml')) continue
        const manifestFile = await vault.read(manifestPath)
        if (!manifestFile) continue
        try {
          const manifest = parseYaml(manifestFile.content) as { recordType?: unknown; recordId?: unknown }
          if (typeof manifest.recordType === 'string' && sampleRecordTypes.has(manifest.recordType) && typeof manifest.recordId === 'string' && manifest.recordId.trim()) {
            trashedAttachmentRoots.push(`${v1DataRoot}/03_样品/附件/${manifest.recordId.trim()}/`)
          }
        } catch {
          qualityIssues.push([manifestPath, '系统审计', '', 'warning', '回收站', '回收清单无法解析'])
        }
      }
      for (const [index, path] of paths.entries()) {
        const item = await vault.read(path)
        if (!item) continue
        let parsed: matter.GrayMatterFile<string>
        try { parsed = matter(item.content) }
        catch (error) {
          qualityIssues.push([path, '', '', 'error', 'YAML', error instanceof Error ? error.message : '无法解析 Markdown'])
          this.setState({ phase: 'scanning', scanned: index + 1, total: paths.length })
          continue
        }
        const title = String(parsed.data.title ?? parsed.data.标题 ?? path.split(/[\\/]/).pop()?.replace(/\.md$/, '') ?? '')
        const recordType = String(parsed.data.记录类型 ?? '未分类')
        // 实验配方属于迁移期只读适配器，活动 V1 索引不应把它暴露为可搜索业务记录。
        if (recordType === '实验配方') {
          this.setState({ phase: 'scanning', scanned: index + 1, total: paths.length })
          continue
        }
        const schema = v1RecordSchemas[recordType as keyof typeof v1RecordSchemas]
        const recordId = schema ? String(parsed.data[schema.idField] ?? '') : String(parsed.data.id ?? '')
        const identity = `${recordType}:${recordId}`
        if (!recordId) qualityIssues.push([path, recordType, '', 'error', '编号', '记录缺少主编号'])
        else if (seenIds.has(identity)) {
          qualityIssues.push([path, recordType, recordId, 'error', '重复编号', `与 ${seenIds.get(identity)} 使用相同编号`])
        } else seenIds.set(identity, path)
        if (!schema) qualityIssues.push([path, recordType, recordId, 'warning', '记录类型', '记录类型未在 V1 注册表中'])
        if (sampleRecordTypes.has(recordType)) {
          const validation = sampleRecordSchema.safeParse(parsed.data)
          if (!validation.success) {
            const issue = validation.error.issues[0]
            qualityIssues.push([path, recordType, recordId, 'warning', '样品Schema', `${issue.path.join('.')}：${issue.message}`])
          }
        }
        records.push([path, title, recordType, String(parsed.data.最后更新 ?? '')])
        const indexedFields = (schema?.indexFields ?? []).map((field) => {
          const value = parsed.data[field]
          if (value !== undefined && value !== null) fields.push([path, field, Array.isArray(value) ? value.map(String).join('、') : String(value), Array.isArray(value) ? 'array' : typeof value])
          return Array.isArray(value) ? value.join(' ') : value === undefined || value === null ? '' : String(value)
        }).join(' ')
        // Search is intentionally limited to registry-declared structured fields.
        // Markdown body text remains available in the detail editor only.
        fts.push([path, title, recordType, indexedFields])
        const qualityState = qualityIssues.some((issue) => issue[0] === path && issue[3] === 'error') ? 'error' : schema ? 'valid' : 'unknown'
        v1Records.push([path, recordId, recordType, title, String(parsed.data.状态 ?? ''), item.modifiedAt, qualityState])
        const relationFields = schema?.relationFields ?? []
        for (const field of relationFields) {
          const raw = parsed.data[field]
          const values = Array.isArray(raw) ? raw : raw === undefined || raw === null || raw === '' ? [] : [raw]
          for (const value of values) {
            const target = normalizeRelationTarget(value)
            if (target) links.push([path, target, field, 'yaml'])
          }
        }
        if (sampleRecordTypes.has(recordType) && Array.isArray(parsed.data.制备事件)) {
          for (const event of parsed.data.制备事件 as Array<Record<string, unknown>>) {
            const sourceExperiment = event && typeof event === 'object' ? event.来源实验 : undefined
            if (typeof sourceExperiment === 'string' && sourceExperiment.trim()) {
              const target = sourceExperiment.trim().replace(/^!?\[\[/, '').replace(/\]\]$/, '').split('|')[0].trim()
              if (target) links.push([path, target, '制备事件.来源实验', 'yaml'])
            }
          }
        }
        const wikilinks = parsed.content.match(/!?(?:\[\[)([^\]|#]+)(?:\|[^\]]+)?(?:\]\])/g) ?? []
        for (const link of wikilinks) {
          const target = link.replace(/^!?(?:\[\[)/, '').replace(/(?:\]\])$/, '').split('|')[0].split('#')[0].trim()
          if (target) {
            links.push([path, target, '正文', 'wikilink'])
            attachmentLinkCandidates.push([path, target, link.startsWith('!') ? 'embed' : 'wikilink', 'body', ''])
          }
        }
        for (const candidate of collectYamlAttachmentCandidates(parsed.data)) attachmentLinkCandidates.push([path, candidate.reference, 'yaml', candidate.section, candidate.eventGuid])
        for (const key of ['外部路径', '数据路径', '附件路径']) {
          const raw = parsed.data[key]
          const values = Array.isArray(raw) ? raw : raw ? [raw] : []
          for (const value of values) externalPaths.push([path, String(value)])
        }
        this.setState({ phase: 'scanning', scanned: index + 1, total: paths.length })
      }
      const files = await vault.listFiles(v1DataRoot)
      const isAttachmentPath = (candidate: string): boolean => candidate.split(/[\\/]/).includes('附件')
      const attachmentPaths = [...new Set(files.filter((candidate) => isAttachmentPath(candidate) && extname(candidate).toLowerCase() !== '.md').map((candidate) => candidate.replace(/\\/g, '/')))]
      const cachedAttachments = new Map<string, AttachmentSummary>()
      for (const row of db.prepare('SELECT path, name, extension, size, hash, modified_at AS modifiedAt FROM attachments').all() as unknown as AttachmentSummary[]) cachedAttachments.set(row.path, row)
      const attachments = (await mapConcurrent(attachmentPaths, 32, async (path): Promise<AttachmentSummary | null> => {
        try {
          const absolute = vault.resolvePath(path)
          const fileStat = await stat(absolute)
          const cached = cachedAttachments.get(path)
          if (cached && cached.size === fileStat.size && cached.modifiedAt === fileStat.mtimeMs) return cached
          const info = await this.extractorHost.inspect(absolute)
          return { path, name: info.name, extension: info.extension, size: info.size, hash: info.hash, modifiedAt: info.modifiedAt }
        } catch (error) {
          qualityIssues.push([path, '', '', 'warning', '附件', error instanceof Error ? error.message : '附件元数据读取失败'])
          return null
        }
      })).filter((item): item is AttachmentSummary => item !== null)
      const attachmentPathSet = new Set(attachments.map((item) => item.path.replace(/\\/g, '/')))
      const byName = new Map<string, string[]>()
      for (const item of attachments) byName.set(item.name, [...(byName.get(item.name) ?? []), item.path])
      const resolveAttachment = (reference: string): { path?: string; ambiguous?: boolean } => {
        const normalized = reference.replace(/\\/g, '/').replace(/^\.\//, '')
        const candidates = [normalized, normalized.startsWith(`${v1DataRoot}/`) ? normalized : `${v1DataRoot}/${normalized}`]
        for (const candidate of candidates) if (attachmentPathSet.has(candidate)) return { path: candidate }
        const suffix = attachments.filter((item) => item.path.endsWith(`/${normalized}`)).map((item) => item.path)
        if (suffix.length === 1) return { path: suffix[0] }
        if (suffix.length > 1) return { ambiguous: true }
        const names = byName.get(normalized.split('/').pop() ?? '') ?? []
        if (names.length === 1) return { path: names[0] }
        if (names.length > 1) return { ambiguous: true }
        return {}
      }
      for (const [sourcePath, reference, kind, section, eventGuid] of attachmentLinkCandidates) {
        const resolved = resolveAttachment(reference)
        if (resolved.path) {
          const targetHash = attachments.find((item) => item.path === resolved.path)?.hash ?? ''
          attachmentRefs.push([sourcePath, resolved.path, kind, section, eventGuid, targetHash])
        }
        else if (resolved.ambiguous) qualityIssues.push([sourcePath, '', '', 'warning', '附件引用', `附件引用存在同名歧义：${reference}`])
        else if (reference.includes('附件') || (extname(reference) && extname(reference).toLowerCase() !== '.md')) qualityIssues.push([sourcePath, '', '', 'warning', '附件引用', `附件引用无法解析：${reference}`])
      }
      const knownRecordIds = new Set(v1Records.map((row) => row[1]))
      for (const [sourcePath, target, field] of links) {
        if (field === '制备事件.来源实验' && !knownRecordIds.has(target)) qualityIssues.push([sourcePath, '样品', '', 'warning', '关系', '来源实验不存在：' + target])
      }
      const referencedAttachmentPaths = new Set(attachmentRefs.map((row) => row[1]))
      for (const attachment of attachments) {
        const retainedByTrash = trashedAttachmentRoots.some((root) => attachment.path.startsWith(root))
        if (!referencedAttachmentPaths.has(attachment.path) && !retainedByTrash) qualityIssues.push([attachment.path, '', '', 'warning', '孤立附件', '附件未被任何记录引用'])
      }
      const qualityErrorPaths = new Set(qualityIssues.filter((issue) => issue[3] === 'error').map((issue) => issue[0]))
      for (const row of v1Records) if (qualityErrorPaths.has(row[0])) row[6] = 'error'
      db.exec('BEGIN IMMEDIATE; DELETE FROM records; DELETE FROM v1_records; DELETE FROM records_fts; DELETE FROM links; DELETE FROM fields; DELETE FROM attachment_refs; DELETE FROM attachments; DELETE FROM trashed_attachment_roots; DELETE FROM external_paths; DELETE FROM quality_issues;')
      const insertRecord = db.prepare('INSERT INTO records(path, title, record_type, updated_at) VALUES (?, ?, ?, ?)')
      const insertV1 = db.prepare('INSERT INTO v1_records(path, record_id, record_type, title, status, modified_at, quality_state) VALUES (?, ?, ?, ?, ?, ?, ?)')
      const insertFts = db.prepare('INSERT INTO records_fts(path, title, record_type, body) VALUES (?, ?, ?, ?)')
      const insertLink = db.prepare('INSERT OR IGNORE INTO links(source_path, target, relation_field, kind) VALUES (?, ?, ?, ?)')
      const insertField = db.prepare('INSERT OR REPLACE INTO fields(record_path, field_key, field_value, value_type) VALUES (?, ?, ?, ?)')
      const insertAttachmentRef = db.prepare('INSERT OR IGNORE INTO attachment_refs(source_path, attachment_path, kind, source_section, event_guid, reference_form, target_hash, parse_state) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      const insertTrashedAttachmentRoot = db.prepare('INSERT OR IGNORE INTO trashed_attachment_roots(root) VALUES (?)')
      const insertExternal = db.prepare('INSERT OR IGNORE INTO external_paths(source_path, external_path) VALUES (?, ?)')
      const insertAttachment = db.prepare('INSERT INTO attachments(path, name, extension, size, hash, modified_at) VALUES (?, ?, ?, ?, ?, ?)')
      const insertQuality = db.prepare('INSERT INTO quality_issues(path, record_type, record_id, severity, category, message) VALUES (?, ?, ?, ?, ?, ?)')
      for (const row of records) insertRecord.run(...row)
      for (const row of v1Records) insertV1.run(...row)
      for (const row of fts) insertFts.run(...row)
      for (const row of links) insertLink.run(...row)
      for (const row of fields) insertField.run(...row)
      for (const row of attachmentRefs) insertAttachmentRef.run(row[0], row[1], row[2], row[3], row[4], row[2], row[5], 'valid')
      for (const root of trashedAttachmentRoots) insertTrashedAttachmentRoot.run(root)
      for (const row of externalPaths) insertExternal.run(...row)
      for (const item of attachments) insertAttachment.run(item.path, item.name, item.extension, item.size, item.hash, item.modifiedAt)
      for (const row of qualityIssues) insertQuality.run(...row)
      const insertFailure = db.prepare('INSERT OR REPLACE INTO index_failures(run_id, path, message) VALUES (?, ?, ?)')
      for (const row of qualityIssues.filter((issue) => issue[3] === 'error')) insertFailure.run(runId, row[0], row[5])
      db.exec('COMMIT;')
      this.setState({ phase: 'ready', scanned: paths.length, total: paths.length })
      db.prepare('UPDATE index_runs SET finished_at = ?, scanned = ?, status = ? WHERE run_id = ?').run(Date.now(), paths.length, 'ready', runId)
      return paths.length
    } catch (error) {
      try { db.exec('ROLLBACK;') } catch { /* no active transaction */ }
      this.setState({ phase: 'error', scanned: 0, total: paths.length, error: error instanceof Error ? error.message : String(error) })
      const message = error instanceof Error ? error.message : String(error)
      db.prepare('UPDATE index_runs SET finished_at = ?, scanned = ?, status = ?, error = ? WHERE run_id = ?').run(Date.now(), 0, 'failed', message, runId)
      throw error
    }
  }

  search(query: string): SearchHit[] {
    if (!this.db || !query.trim()) return []
    if (!this.ftsVirtual) {
      const needle = `%${query.replaceAll('%', '').replaceAll('_', '')}%`
      return this.db.prepare(`
        SELECT f.path, f.title, f.record_type AS recordType, v.record_id AS id, v.status AS status,
          substr(f.body, 1, 160) AS excerpt
        FROM records_fts f LEFT JOIN v1_records v ON v.path = f.path
        WHERE f.title LIKE ? OR f.record_type LIKE ? OR f.body LIKE ?
        ORDER BY f.title LIMIT 50
      `).all(needle, needle, needle) as unknown as SearchHit[]
    }
    const ftsQuery = query.trim().split(/\s+/).filter(Boolean).map((token) => `"${token.replaceAll('"', '""')}"`).join(' AND ')
    try {
      return this.db.prepare(`
        SELECT f.path, f.title, f.record_type AS recordType, v.record_id AS id, v.status AS status,
          snippet(records_fts, 3, '<mark>', '</mark>', '…', 16) AS excerpt
        FROM records_fts f LEFT JOIN v1_records v ON v.path = f.path
        WHERE records_fts MATCH ? ORDER BY rank LIMIT 50
      `).all(ftsQuery) as unknown as SearchHit[]
    } catch {
      const needle = `%${query.replaceAll('%', '').replaceAll('_', '')}%`
      return this.db.prepare(`
        SELECT f.path, f.title, f.record_type AS recordType, v.record_id AS id, v.status AS status,
          substr(f.body, 1, 160) AS excerpt
        FROM records_fts f LEFT JOIN v1_records v ON v.path = f.path
        WHERE f.title LIKE ? OR f.record_type LIKE ? OR f.body LIKE ?
        ORDER BY f.title LIMIT 50
      `).all(needle, needle, needle) as unknown as SearchHit[]
    }
  }

  listQualityIssues(limit = 200): QualityIssue[] {
    if (!this.db) return []
    return this.db.prepare('SELECT id, path, record_type AS recordType, record_id AS recordId, severity, category, message FROM quality_issues ORDER BY CASE severity WHEN \'error\' THEN 0 ELSE 1 END, id DESC LIMIT ?').all(limit) as unknown as QualityIssue[]
  }

  listIndexRuns(limit = 20): IndexRunSummary[] {
    if (!this.db) return []
    return this.db.prepare('SELECT run_id AS runId, started_at AS startedAt, finished_at AS finishedAt, scanned, status FROM index_runs ORDER BY started_at DESC LIMIT ?').all(limit) as unknown as IndexRunSummary[]
  }

  listAttachments(limit = 500): AttachmentSummary[] {
    if (!this.db) return []
    return this.db.prepare('SELECT path, name, extension, size, hash, modified_at AS modifiedAt FROM attachments ORDER BY modified_at DESC LIMIT ?').all(limit) as unknown as AttachmentSummary[]
  }

  listAttachmentReferences(attachmentPath: string): AttachmentReference[] {
    if (!this.db) return []
    return this.db.prepare('SELECT source_path AS sourcePath, attachment_path AS attachmentPath, kind, source_section AS sourceSection, event_guid AS eventGuid, reference_form AS referenceForm, target_hash AS targetHash, parse_state AS parseState FROM attachment_refs WHERE attachment_path = ? ORDER BY source_path').all(attachmentPath) as unknown as AttachmentReference[]
  }

  listExternalPaths(limit = 500): ExternalPathSummary[] {
    if (!this.db) return []
    return this.db.prepare('SELECT source_path AS sourcePath, external_path AS externalPath FROM external_paths ORDER BY source_path LIMIT ?').all(limit) as unknown as ExternalPathSummary[]
  }

  listAttachmentInbox(limit = 500): AttachmentSummary[] {
    if (!this.db) return []
    return this.db.prepare('SELECT a.path, a.name, a.extension, a.size, a.hash, a.modified_at AS modifiedAt FROM attachments a LEFT JOIN attachment_refs r ON r.attachment_path = a.path WHERE r.attachment_path IS NULL AND NOT EXISTS (SELECT 1 FROM trashed_attachment_roots t WHERE substr(a.path, 1, length(t.root)) = t.root) ORDER BY a.modified_at DESC LIMIT ?').all(limit) as unknown as AttachmentSummary[]
  }

  listRelations(target?: string): RelationSummary[] {
    if (!this.db) return []
    if (target) return this.db.prepare('SELECT source_path AS sourcePath, target, relation_field AS field, kind FROM links WHERE target = ? ORDER BY source_path').all(target) as unknown as RelationSummary[]
    return this.db.prepare('SELECT source_path AS sourcePath, target, relation_field AS field, kind FROM links ORDER BY source_path').all() as unknown as RelationSummary[]
  }

  listForwardRelations(sourcePath: string): RelationSummary[] {
    if (!this.db) return []
    return this.db.prepare('SELECT source_path AS sourcePath, target, relation_field AS field, kind FROM links WHERE source_path = ? ORDER BY relation_field, target').all(sourcePath) as unknown as RelationSummary[]
  }

  listBacklinks(target: string): RelationSummary[] {
    return this.listRelations(target)
  }

  recordIdForPath(sourcePath: string): string | null {
    if (!this.db) return null
    const row = this.db.prepare('SELECT record_id AS recordId FROM v1_records WHERE path = ?').get(sourcePath) as { recordId?: string } | undefined
    return row?.recordId ?? null
  }

  hasRecordId(recordId: string): boolean {
    if (!this.db) return false
    const row = this.db.prepare('SELECT 1 AS present FROM v1_records WHERE record_id = ? LIMIT 1').get(recordId) as { present?: number } | undefined
    return row?.present === 1
  }

  getSavedView(viewId: string): SavedView | null {
    if (!this.db) return null
    const row = this.db.prepare('SELECT view_id AS viewId, module_id AS moduleId, name, definition_json AS definitionJson, updated_at AS updatedAt FROM saved_views WHERE view_id = ?').get(viewId) as { viewId: string; moduleId: string; name: string; definitionJson: string; updatedAt: number } | undefined
    if (!row) return null
    try { return { viewId: row.viewId, moduleId: row.moduleId, name: row.name, definition: JSON.parse(row.definitionJson) as Record<string, unknown>, updatedAt: row.updatedAt } } catch { return null }
  }

  listSavedViews(moduleId: string): SavedView[] {
    if (!this.db) return []
    const rows = this.db.prepare('SELECT view_id AS viewId, module_id AS moduleId, name, definition_json AS definitionJson, updated_at AS updatedAt FROM saved_views WHERE module_id = ? ORDER BY updated_at DESC').all(moduleId) as Array<{ viewId: string; moduleId: string; name: string; definitionJson: string; updatedAt: number }>
    return rows.flatMap((row) => {
      try { return [{ viewId: row.viewId, moduleId: row.moduleId, name: row.name, definition: JSON.parse(row.definitionJson) as Record<string, unknown>, updatedAt: row.updatedAt }] }
      catch { return [] }
    })
  }

  deleteSavedView(viewId: string): void {
    if (!this.db) return
    this.db.prepare('DELETE FROM saved_views WHERE view_id = ?').run(viewId)
  }

  saveSavedView(view: Omit<SavedView, 'updatedAt'>): SavedView {
    if (!this.db) throw new Error('索引数据库尚未打开')
    const saved: SavedView = { ...view, updatedAt: Date.now() }
    this.db.prepare('INSERT OR REPLACE INTO saved_views(view_id, module_id, name, definition_json, updated_at) VALUES (?, ?, ?, ?, ?)').run(saved.viewId, saved.moduleId, saved.name, JSON.stringify(saved.definition), saved.updatedAt)
    return saved
  }

  close(): void {
    this.db?.close()
    this.db = null
  }
}
