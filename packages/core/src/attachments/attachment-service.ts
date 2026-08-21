import { createHash, randomUUID } from 'node:crypto'
import { basename, extname, join } from 'node:path'
import { access } from 'node:fs/promises'
import matter from 'gray-matter'
import type { ImportAttachmentsCommand, SampleAttachmentRef, SamplePreparationEvent, SampleRecordType, ReagentRecordType } from '@sciloom/schemas'
import { v1RecordDefinitions } from '@sciloom/schemas'
import type { VaultRepository } from '../index'
import { isV1BusinessRecordPath, type V1WorkspaceService } from '../v1'
import { ExtractorHost, type AttachmentMetadata } from './extractor-host'

const experimentAttachmentRoot = '60_SciLoom数据/02_实验/附件'
const sampleAttachmentRoot = '60_SciLoom数据/03_样品/附件'
const sourceTokens = new Map<string, { path: string; expiresAt: number }>()
export type AttachmentReferenceDetail = { sourcePath: string; section: string; eventGuid?: string; form: 'yaml' | 'embed' | 'wikilink'; sourceHash: string }
type DeletePlan = { path: string; hash: string; references: string[]; referenceDetails: AttachmentReferenceDetail[]; ambiguous: string[]; snapshotHash: string; expiresAt: number }
const deletePlans = new Map<string, DeletePlan>()
const sampleTypes = new Set<SampleRecordType>(['质粒', '引物', '蛋白', '菌株', '细胞', '其他样品'])
const reagentTypes = new Set<ReagentRecordType>(['通用试剂', '商品试剂', '配制记录'])

export type RecordAttachment = AttachmentMetadata & {
  path: string
  role: 'general' | 'sequence' | 'preparation'
  roles: string[]
  references: number
  referenceDetails: AttachmentReferenceDetail[]
  description: string
  eventGuids: string[]
  eventGuid?: string
}

export type AttachmentDeletePlan = DeletePlan & { token: string }

export class AttachmentService {
  private readonly extractor = new ExtractorHost()

  constructor(private readonly vault: VaultRepository, private readonly workspace?: V1WorkspaceService) {}

  issueSourceToken(sourcePath: string): string {
    const token = randomUUID()
    sourceTokens.set(token, { path: sourcePath, expiresAt: Date.now() + 5 * 60 * 1000 })
    return token
  }

  async inspect(token: string): Promise<AttachmentMetadata> {
    const grant = this.getGrant(token)
    return this.extractor.inspect(grant.path)
  }

  /** Legacy experiment import retained for the data workspace during migration. */
  async import(token: string, experimentId: string): Promise<AttachmentMetadata & { path: string }> {
    const grant = this.getGrant(token)
    sourceTokens.delete(token)
    const metadata = await this.extractor.inspect(grant.path)
    const directory = `${experimentAttachmentRoot}/${experimentId}`
    const path = await this.allocatePath(directory, metadata.name)
    await this.vault.transaction([{ kind: 'copyFile', sourcePath: grant.path, target: path, expectedSourceHash: metadata.hash, expectedHash: null, sourceAbsolute: true }])
    return { ...metadata, path }
  }

  async importMany(command: ImportAttachmentsCommand): Promise<{ envelope: Awaited<ReturnType<V1WorkspaceService['getRecord']>>; attachments: RecordAttachment[]; changedPaths: string[] }> {
    if (!this.workspace) throw new Error('样品附件服务尚未初始化')
    const target = command.target
    if (target.owner === 'reagent' || target.owner === 'commercialInventory' || target.owner === 'preparedInventory') return this.importReagentMany(command)
    if (!sampleTypes.has(target.recordType)) throw new Error('附件目标记录类型无效')
    if (target.owner === 'sample' && target.role === 'sequence' && !['质粒', '引物', '蛋白'].includes(target.recordType)) throw new Error('序列附件只允许质粒、引物或蛋白样品')
    const detail = await this.findSample(target.recordType, target.recordId)
    if (detail.hash !== command.expectedHash) throw new Error('样品已发生外部修改，请重新载入后再导入附件')
    const records = structuredClone(detail.record) as Record<string, unknown>
    const existingRefs = this.readAttachmentRefs(records)
    const attachments: RecordAttachment[] = []
    const changes: Array<{ kind: 'copyFile'; sourcePath: string; target: string; expectedSourceHash: string; expectedHash: null; sourceAbsolute: true } | { kind: 'writeText'; target: string; content: string; expectedHash: string | null }> = []
    const reserved = new Set<string>()
    const tokens = [...new Set(command.sourceTokens)]
    for (const token of tokens) {
      const grant = this.getGrant(token)
      const metadata = await this.extractor.inspect(grant.path)
      if (target.owner === 'sample' && target.role === 'sequence') await this.validateSequenceFile(grant.path, metadata.name)
      const directory = target.owner === 'sample' || target.owner === 'samplePreparationEvent'
        ? `${sampleAttachmentRoot}/${target.recordId}`
        : sampleAttachmentRoot
      const path = await this.allocatePath(directory, metadata.name, reserved)
      reserved.add(path)
      const role = target.owner === 'samplePreparationEvent' ? 'preparation' : target.role
      attachments.push({ ...metadata, path, role, roles: [role], references: 1, referenceDetails: [], description: '', eventGuids: target.owner === 'samplePreparationEvent' ? [target.eventGuid] : [], ...(target.owner === 'samplePreparationEvent' ? { eventGuid: target.eventGuid } : {}) })
      changes.push({ kind: 'copyFile', sourcePath: grant.path, target: path, expectedSourceHash: metadata.hash, expectedHash: null, sourceAbsolute: true })
    }
    const refs = attachments.map((item): SampleAttachmentRef => ({ 路径: item.path, 用途: item.role, 说明: '' }))
    if (target.owner === 'samplePreparationEvent') {
      const events = Array.isArray(records.制备事件) ? records.制备事件 as Array<Record<string, unknown>> : []
      const event = events.find((candidate) => String(candidate.事件GUID ?? '') === target.eventGuid)
      if (!event) throw new Error(`找不到制备事件：${target.eventGuid}`)
      event.附件 = [...(Array.isArray(event.附件) ? event.附件 : []), ...refs]
      records.制备事件 = events
    } else {
      records.附件 = [...existingRefs, ...refs]
    }
    const definition = v1RecordDefinitions[target.recordType]
    const validated = definition.schema.parse(records)
    const content = definition.codec?.serialize(validated, detail.body) ?? matter.stringify(detail.body, validated)
    changes.push({ kind: 'writeText', target: detail.path, content, expectedHash: detail.hash })
    for (const token of tokens) sourceTokens.delete(token)
    await this.vault.transaction(changes)
    const saved = await this.workspace.getRecord(detail.path)
    return { envelope: saved, attachments, changedPaths: [detail.path, ...attachments.map((item) => item.path)] }
  }

  async listForRecord(recordType: SampleRecordType | ReagentRecordType, recordId: string): Promise<RecordAttachment[]> {
    if (!this.workspace) throw new Error('样品附件服务尚未初始化')
    if (reagentTypes.has(recordType as ReagentRecordType)) return this.listReagentForRecord(recordType as ReagentRecordType, recordId)
    const detail = await this.findSample(recordType as SampleRecordType, recordId)
    const refs = this.readAttachmentRefs(detail.record)
    const directory = `${sampleAttachmentRoot}/${recordId}`
    const files = (await this.vault.listFiles(directory)).filter((path) => extname(path).toLowerCase() !== '.md').map((path) => path.replace(/\\/g, '/'))
    const referenceIndex = await this.collectAllReferences()
    const result: RecordAttachment[] = []
    for (const path of files) {
      const metadata = await this.extractor.inspect(this.vault.resolvePath(path))
      const matches = refs.filter((ref) => this.resolveReference(ref.路径, directory, files) === path)
      const first = matches[0]
      const eventGuids = this.eventGuidsForPath(detail.record, path, directory, files)
      const roles = [...new Set(matches.map((ref) => ref.用途))]
      const globalReferences = referenceIndex.get(path) ?? []
      result.push({ ...metadata, path, role: first?.用途 ?? 'general', roles, references: globalReferences.length, referenceDetails: globalReferences, description: first?.说明 ?? '', eventGuids, ...(eventGuids[0] ? { eventGuid: eventGuids[0] } : {}) })
    }
    return result.sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'))
  }

  private async importReagentMany(command: ImportAttachmentsCommand): Promise<{ envelope: Awaited<ReturnType<V1WorkspaceService['getRecord']>>; attachments: RecordAttachment[]; changedPaths: string[] }> {
    if (!this.workspace) throw new Error('试剂附件服务尚未初始化')
    const target = command.target
    const ownerType: ReagentRecordType = target.owner === 'reagent' ? '通用试剂' : target.owner === 'commercialInventory' ? '商品试剂' : '配制记录'
    const detail = await this.findRecord(ownerType, target.recordId)
    if (detail.hash !== command.expectedHash) throw new Error('试剂记录已发生外部修改，请重新载入后导入附件')
    const records = structuredClone(detail.record) as Record<string, unknown>
    const existing = Array.isArray(records.附件) ? records.附件 : []
    const changes: Array<{ kind: 'copyFile'; sourcePath: string; target: string; expectedSourceHash: string; expectedHash: null; sourceAbsolute: true } | { kind: 'writeText'; target: string; content: string; expectedHash: string | null }> = []
    const attachments: RecordAttachment[] = []
    const reserved = new Set<string>()
    const tokens = [...new Set(command.sourceTokens)]
    for (const token of tokens) {
      const grant = this.getGrant(token)
      const metadata = await this.extractor.inspect(grant.path)
      const path = await this.allocatePath(`${sampleAttachmentRoot.replace('03_样品', '04_试剂')}/${target.recordId}`, metadata.name, reserved)
      reserved.add(path)
      attachments.push({ ...metadata, path, role: 'general', roles: ['general'], references: 1, referenceDetails: [], description: '', eventGuids: [] })
      changes.push({ kind: 'copyFile', sourcePath: grant.path, target: path, expectedSourceHash: metadata.hash, expectedHash: null, sourceAbsolute: true })
    }
    records.附件 = [...existing, ...attachments.map((item) => ({ 路径: item.path, 说明: '' }))]
    const definition = v1RecordDefinitions[ownerType]
    const validated = definition.schema.parse(records)
    const content = definition.codec?.serialize(validated, detail.body) ?? matter.stringify(detail.body, validated)
    changes.push({ kind: 'writeText', target: detail.path, content, expectedHash: detail.hash })
    for (const token of tokens) sourceTokens.delete(token)
    await this.vault.transaction(changes)
    const saved = await this.workspace.getRecord(detail.path)
    return { envelope: saved, attachments, changedPaths: [detail.path, ...attachments.map((item) => item.path)] }
  }

  private async listReagentForRecord(recordType: ReagentRecordType, recordId: string): Promise<RecordAttachment[]> {
    const detail = await this.findRecord(recordType, recordId)
    const directory = `${sampleAttachmentRoot.replace('03_样品', '04_试剂')}/${recordId}`
    const files = (await this.vault.listFiles(directory)).filter((path) => extname(path).toLowerCase() !== '.md').map((path) => path.replace(/\\/g, '/'))
    const refs = Array.isArray(detail.record.附件) ? detail.record.附件.flatMap((item) => typeof item === 'string' ? [{ path: item, description: '' }] : item && typeof item === 'object' ? [{ path: String((item as Record<string, unknown>).路径 ?? ''), description: String((item as Record<string, unknown>).说明 ?? '') }] : []).filter((item) => item.path) : []
    const referenceIndex = await this.collectAllReferences()
    const result: RecordAttachment[] = []
    for (const path of files) {
      const metadata = await this.extractor.inspect(this.vault.resolvePath(path))
      const localRefs = refs.filter((ref) => this.canonicalReference(ref.path, files) === path)
      const globalReferences = referenceIndex.get(path) ?? []
      result.push({ ...metadata, path, role: 'general', roles: ['general'], references: globalReferences.length, referenceDetails: globalReferences, description: localRefs[0]?.description ?? '', eventGuids: [] })
    }
    return result.sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'))
  }

  async prepareDelete(attachmentPath: string, expectedHash?: string): Promise<AttachmentDeletePlan> {
    const normalized = attachmentPath.replace(/\\/g, '/')
    if (!normalized.startsWith('60_SciLoom数据/') || !normalized.split('/').includes('附件')) throw new Error('附件路径必须位于 V1 附件目录')
    const file = await this.vault.readRaw(normalized)
    if (!file) throw new Error(`附件不存在：${normalized}`)
    if (expectedHash && file.hash !== expectedHash) throw new Error('附件已发生外部修改，请重新载入后再删除')
    const referenceIndex = await this.collectAllReferences()
    const referenceDetails = referenceIndex.get(normalized) ?? []
    if (!referenceDetails.length) {
      const fallback = await this.referencesForPath(normalized)
      referenceDetails.push(...fallback.map((sourcePath) => ({ sourcePath, section: 'legacy', form: 'wikilink' as const, sourceHash: '' })))
    }
    const references = [...new Set(referenceDetails.map((item) => item.sourcePath))]
    const allFiles = await this.attachmentFiles()
    const sameName = allFiles.filter((path) => basename(path) === basename(normalized))
    const ambiguous = sameName.length > 1 ? await this.ambiguousBasenameReferences(normalized, allFiles) : []
    const token = randomUUID()
    const snapshotHash = this.snapshotHash(references, referenceDetails, ambiguous)
    const plan: AttachmentDeletePlan = { token, path: normalized, hash: file.hash, references, referenceDetails, ambiguous, snapshotHash, expiresAt: Date.now() + 5 * 60 * 1000 }
    deletePlans.set(token, plan)
    return plan
  }

  async confirmDelete(token: string, confirmation: string): Promise<{ attachmentPath: string; changedPaths: string[]; references: string[] }> {
    if (confirmation !== '确认删除附件') throw new Error('附件删除确认口令不正确')
    const plan = deletePlans.get(token)
    deletePlans.delete(token)
    if (!plan || plan.expiresAt < Date.now()) throw new Error('附件删除令牌已失效')
    if (plan.ambiguous.length) throw new Error(`附件存在歧义引用，已阻断删除：${plan.ambiguous.join('、')}`)
    const file = await this.vault.readRaw(plan.path)
    if (!file || file.hash !== plan.hash) throw new Error('附件已发生外部修改，请重新载入后再删除')
    const allFiles = await this.attachmentFiles()
    const variants = [plan.path, plan.path.replace(/^60_SciLoom数据\//, '')]
    const referenceIndex = await this.collectAllReferences()
    const currentDetails = referenceIndex.get(plan.path) ?? []
    if (!currentDetails.length) {
      const fallback = await this.referencesForPath(plan.path)
      currentDetails.push(...fallback.map((sourcePath) => ({ sourcePath, section: 'legacy', form: 'wikilink' as const, sourceHash: '' })))
    }
    const currentReferences = [...new Set(currentDetails.map((item) => item.sourcePath))]
    const currentAmbiguous = allFiles.filter((path) => basename(path) === basename(plan.path)).length > 1
      ? await this.ambiguousBasenameReferences(plan.path, allFiles)
      : []
    if (this.snapshotHash(currentReferences, currentDetails, currentAmbiguous) !== plan.snapshotHash) throw new Error('Attachment references changed; prepare deletion again')
    if (currentAmbiguous.length) throw new Error('Ambiguous attachment reference; deletion blocked')
    const writes: Array<{ kind: 'writeText'; target: string; content: string; expectedHash: string }> = []
    const changedPaths: string[] = []
    const logPath = `60_SciLoom数据/09_系统与审计/操作日志/附件-${new Date().toISOString().slice(0, 10)}.md`
    for (const path of (await this.vault.listMarkdown('60_SciLoom数据')).filter((candidate) => isV1BusinessRecordPath(candidate))) {
      const item = await this.vault.read(path)
      if (!item) continue
      const parsed = matter(item.content)
      const cleanedData = this.removeStructuredAttachmentRefs(parsed.data as Record<string, unknown>, plan.path, allFiles)
      const body = this.replaceWikilinks(parsed.content, variants, basename(plan.path), allFiles)
      const next = body === parsed.content && JSON.stringify(cleanedData) === JSON.stringify(parsed.data) ? item.content : matter.stringify(body, cleanedData)
      if (next === item.content) continue
      writes.push({ kind: 'writeText', target: path, content: next, expectedHash: item.hash })
      changedPaths.push(path)
    }
    const log = await this.vault.read(logPath)
    const logContent = log?.content ?? '---\n记录类型: 系统审计\n模式版本: 1\n---\n\n# 附件操作日志\n'
    const nextLog = `${logContent.trimEnd()}\n- 删除附件：${plan.path}；引用记录：${plan.references.join('、') || '无'}\n`
    await this.vault.transaction([...writes, { kind: 'deleteFile', target: plan.path, expectedHash: file.hash }, { kind: 'writeText', target: logPath, content: nextLog, expectedHash: log?.hash ?? null }])
    return { attachmentPath: plan.path, changedPaths: [plan.path, ...changedPaths, logPath], references: plan.references }
  }

  async deleteAttachment(attachmentPath: string, expectedHash?: string): Promise<{ attachmentPath: string; changedPaths: string[]; references: string[] }> {
    const plan = await this.prepareDelete(attachmentPath, expectedHash)
    return this.confirmDelete(plan.token, '确认删除附件')
  }

  async removePreparationEvent(recordType: SampleRecordType, recordId: string, eventGuid: string, expectedHash: string): Promise<Awaited<ReturnType<V1WorkspaceService['getRecord']>>> {
    if (!this.workspace) throw new Error('样品附件服务尚未初始化')
    const detail = await this.findSample(recordType, recordId)
    if (detail.hash !== expectedHash) throw new Error('样品已发生外部修改，请重新载入后再删除制备事件')
    const events = Array.isArray(detail.record.制备事件) ? structuredClone(detail.record.制备事件) as Array<Record<string, unknown>> : []
    const target = events.find((event) => String(event.事件GUID ?? '') === eventGuid)
    if (!target) throw new Error(`找不到制备事件：${eventGuid}`)
    const eventRefs = Array.isArray(target.附件) ? target.附件 : []
    const existing = Array.isArray(detail.record.附件) ? detail.record.附件 : []
    const seen = new Set(existing.map((item) => typeof item === 'object' && item ? String((item as Record<string, unknown>).路径 ?? '') : String(item)))
    const promoted = eventRefs.filter((item) => {
      const path = typeof item === 'object' && item ? String((item as Record<string, unknown>).路径 ?? '') : String(item)
      if (!path || seen.has(path)) return false
      seen.add(path)
      return true
    }).map((item) => typeof item === 'object' && item ? { ...(item as Record<string, unknown>), 用途: 'general' } : { 路径: String(item), 用途: 'general', 说明: '' })
    const nextRecord = { ...detail.record, 附件: [...existing, ...promoted], 制备事件: events.filter((event) => String(event.事件GUID ?? '') !== eventGuid) }
    return this.workspace.saveSection({ recordType, recordId, section: 'record', value: { record: nextRecord, body: detail.body }, expectedHash })
  }

  private async attachmentFiles(): Promise<string[]> {
    return (await this.vault.listFiles('60_SciLoom数据'))
      .filter((path) => path.split(/[\\/]/).includes('附件') && extname(path).toLowerCase() !== '.md')
      .map((path) => path.replace(/\\/g, '/'))
  }

  private canonicalReference(reference: string, allFiles: string[]): string | undefined {
    const normalized = reference.replace(/\\/g, '/')
    if (allFiles.includes(normalized)) return normalized
    const withRoot = normalized.startsWith('60_SciLoom数据/') ? normalized : `60_SciLoom数据/${normalized.replace(/^\//, '')}`
    if (allFiles.includes(withRoot)) return withRoot
    const candidates = allFiles.filter((path) => basename(path) === basename(normalized))
    return candidates.length === 1 ? candidates[0] : undefined
  }

  private referenceInBody(body: string, target: string, allFiles: string[]): boolean {
    const escaped = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const variants = [target, target.replace(/^60_SciLoom数据\//, '')]
    const sameName = allFiles.filter((path) => basename(path) === basename(target))
    if (sameName.length === 1) variants.push(basename(target))
    const pattern = variants.map(escaped).join('|')
    return new RegExp(`!?\\[\\[(?:${pattern})(?:\\|[^\\]]+)?\\]\\]`).test(body)
  }

  private async referencesForPath(target: string): Promise<string[]> {
    const allFiles = await this.attachmentFiles()
    const references: string[] = []
    for (const path of (await this.vault.listMarkdown('60_SciLoom数据')).filter((candidate) => isV1BusinessRecordPath(candidate))) {
      const item = await this.vault.read(path)
      if (!item) continue
      const parsed = matter(item.content)
      const structured = this.structuredAttachmentRefs(parsed.data as Record<string, unknown>)
      const hasStructured = structured.some((ref) => this.canonicalReference(ref, allFiles) === target)
      if (hasStructured || this.referenceInBody(parsed.content, target, allFiles)) references.push(path.replace(/\\/g, '/'))
    }
    return references
  }

  private async collectAllReferences(): Promise<Map<string, AttachmentReferenceDetail[]>> {
    const allFiles = await this.attachmentFiles()
    const result = new Map<string, AttachmentReferenceDetail[]>()
    const add = (target: string, detail: AttachmentReferenceDetail): void => {
      const canonical = this.canonicalReference(target, allFiles)
      if (!canonical) return
      const items = result.get(canonical) ?? []
      if (!items.some((item) => item.sourcePath === detail.sourcePath && item.form === detail.form && item.section === detail.section)) items.push(detail)
      result.set(canonical, items)
    }
    for (const sourcePath of (await this.vault.listMarkdown('60_SciLoom数据')).filter((candidate) => isV1BusinessRecordPath(candidate))) {
      const item = await this.vault.read(sourcePath)
      if (!item) continue
      const parsed = matter(item.content)
      for (const reference of this.structuredAttachmentReferenceDetails(parsed.data as Record<string, unknown>)) add(reference.path, { sourcePath: sourcePath.replace(/\\/g, '/'), section: reference.section, eventGuid: reference.eventGuid, form: 'yaml', sourceHash: item.hash })
      const linkPattern = /(!?)\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]+)?\]\]/g
      for (const match of parsed.content.matchAll(linkPattern)) add(match[2].trim(), { sourcePath: sourcePath.replace(/\\/g, '/'), section: 'body', form: match[1] === '!' ? 'embed' : 'wikilink', sourceHash: item.hash })
    }
    return result
  }

  private snapshotHash(references: string[], details: AttachmentReferenceDetail[], ambiguous: string[]): string {
    return createHash('sha256').update(JSON.stringify({ references: [...references].sort(), details: [...details].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))), ambiguous: [...ambiguous].sort() })).digest('hex')
  }

  private async ambiguousBasenameReferences(target: string, allFiles: string[]): Promise<string[]> {
    if (allFiles.filter((path) => basename(path) === basename(target)).length < 2) return []
    const ambiguous: string[] = []
    const escaped = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const basenamePattern = new RegExp(`!?\\[\\[${escaped(basename(target))}(?:\\|[^\\]]+)?\\]\\]`)
    for (const path of (await this.vault.listMarkdown('60_SciLoom数据')).filter((candidate) => isV1BusinessRecordPath(candidate))) {
      const item = await this.vault.read(path)
      if (!item) continue
      const parsed = matter(item.content)
      const structured = this.structuredAttachmentRefs(parsed.data as Record<string, unknown>)
      const hasBare = structured.some((ref) => ref.replace(/\\/g, '/').split('/').length === 1 && basename(ref) === basename(target)) || basenamePattern.test(parsed.content)
      if (hasBare) ambiguous.push(path)
    }
    return ambiguous
  }

  private structuredAttachmentRefs(data: Record<string, unknown>): string[] {
    return this.structuredAttachmentReferenceDetails(data).map((reference) => reference.path)
  }

  private structuredAttachmentReferenceDetails(data: Record<string, unknown>): Array<{ path: string; section: 'yaml' | 'preparationEvents'; eventGuid?: string }> {
    const result: Array<{ path: string; section: 'yaml' | 'preparationEvents'; eventGuid?: string }> = []
    const collect = (value: unknown, section: 'yaml' | 'preparationEvents', eventGuid?: string): void => {
      if (!Array.isArray(value)) return
      for (const item of value) {
        if (typeof item === 'string') { result.push({ path: item, section, ...(eventGuid ? { eventGuid } : {}) }); continue }
        if (item && typeof item === 'object' && typeof (item as Record<string, unknown>).路径 === 'string') result.push({ path: String((item as Record<string, unknown>).路径), section, ...(eventGuid ? { eventGuid } : {}) })
      }
    }
    collect(data.附件, 'yaml')
    if (Array.isArray(data.制备事件)) for (const event of data.制备事件) {
      if (!event || typeof event !== 'object') continue
      const object = event as Record<string, unknown>
      collect(object.附件, 'preparationEvents', typeof object.事件GUID === 'string' ? object.事件GUID : undefined)
    }
    return result
  }

  private removeStructuredAttachmentRefs(data: Record<string, unknown>, target: string, allFiles: string[]): Record<string, unknown> {
    const next = structuredClone(data)
    const clean = (value: unknown): unknown => {
      if (!Array.isArray(value)) return value
      return value.filter((item) => {
        const reference = typeof item === 'string' ? item : item && typeof item === 'object' ? String((item as Record<string, unknown>).路径 ?? '') : ''
        return !reference || this.canonicalReference(reference, allFiles) !== target
      }).map((item) => {
        if (item && typeof item === 'object') {
          const object = item as Record<string, unknown>
          for (const [key, nested] of Object.entries(object)) if (key === '附件' || key === '制备事件') object[key] = clean(nested)
        }
        return item
      })
    }
    if (Array.isArray(next.附件)) next.附件 = clean(next.附件)
    if (Array.isArray(next.制备事件)) next.制备事件 = (next.制备事件 as Array<Record<string, unknown>>).map((event) => ({ ...event, ...(Array.isArray(event.附件) ? { 附件: clean(event.附件) } : {}) }))
    return next
  }

  private replaceWikilinks(body: string, variants: string[], replacement: string, allFiles: string[]): string {
    const escaped = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const sameName = allFiles.filter((path) => basename(path) === basename(variants[0]))
    const candidates = [...variants]
    if (sameName.length === 1) candidates.push(basename(variants[0]))
    const pattern = candidates.map(escaped).join('|')
    return body.replace(new RegExp(`!?\\[\\[(?:${pattern})(?:\\|[^\\]]+)?\\]\\]`, 'g'), replacement)
  }

  private async validateSequenceFile(sourcePath: string, name: string): Promise<void> {
    const extension = extname(name).toLowerCase()
    const raw = await this.vault.readRaw(sourcePath, true)
    if (!raw) throw new Error('序列文件来源不存在')
    const content = raw.content.toString('utf8').replace(/^\uFEFF/, '').trim()
    const fasta = new Set(['.fa', '.fasta', '.fna', '.ffn', '.faa', '.frn'])
    if (fasta.has(extension)) {
      if (!/^>[^\n]+\n[ A-Za-z*\-\r\n]+$/.test(content)) throw new Error('FASTA 文件缺少有效标题或序列字符')
      return
    }
    if (['.gb', '.gbk', '.genbank'].includes(extension)) {
      if (!/^LOCUS\s+/m.test(content) || !/^ORIGIN\s*$/m.test(content) || !/^\/\/$/m.test(content)) throw new Error('GenBank 文件缺少 LOCUS、ORIGIN 或结束标记')
      return
    }
    throw new Error('序列附件仅支持 FASTA 或 GenBank 文件')
  }

  private getGrant(token: string): { path: string; expiresAt: number } {
    const grant = sourceTokens.get(token)
    if (!grant || grant.expiresAt < Date.now()) {
      sourceTokens.delete(token)
      throw new Error('附件源令牌已失效')
    }
    return grant
  }

  private async findSample(recordType: SampleRecordType, recordId: string): Promise<Awaited<ReturnType<V1WorkspaceService['getRecord']>>> {
    if (!this.workspace) throw new Error('样品附件服务尚未初始化')
    const rows = await this.workspace.listRecords(recordType)
    const matches = rows.filter((row) => row.id === recordId)
    if (matches.length !== 1) throw new Error(`样品编号不存在或重复：${recordType}/${recordId}`)
    return this.workspace.getRecord(matches[0].path)
  }

  private async findRecord(recordType: SampleRecordType | ReagentRecordType, recordId: string): Promise<Awaited<ReturnType<V1WorkspaceService['getRecord']>>> {
    if (!this.workspace) throw new Error('附件服务尚未初始化')
    const rows = await this.workspace.listRecords(recordType)
    const matches = rows.filter((row) => row.id === recordId)
    if (matches.length !== 1) throw new Error(`记录编号不存在或重复：${recordType}/${recordId}`)
    return this.workspace.getRecord(matches[0].path)
  }

  private readAttachmentRefs(record: Record<string, unknown>): SampleAttachmentRef[] {
    const refs: SampleAttachmentRef[] = []
    const normalize = (value: unknown, fallbackRole: 'general' | 'preparation'): SampleAttachmentRef | null => {
      if (typeof value === 'string' && value.trim()) return { 路径: value, 用途: fallbackRole, 说明: '' }
      if (value && typeof value === 'object' && typeof (value as Record<string, unknown>).路径 === 'string') return { 路径: String((value as Record<string, unknown>).路径), 用途: ((value as Record<string, unknown>).用途 as SampleAttachmentRef['用途']) ?? fallbackRole, 说明: String((value as Record<string, unknown>).说明 ?? '') }
      return null
    }
    if (Array.isArray(record.附件)) for (const item of record.附件) { const normalized = normalize(item, 'general'); if (normalized) refs.push(normalized) }
    if (Array.isArray(record.制备事件)) for (const event of record.制备事件 as SamplePreparationEvent[]) if (Array.isArray(event.附件)) for (const item of event.附件) { const normalized = normalize(item, 'preparation'); if (normalized) refs.push(normalized) }
    return refs
  }

  private eventForPath(record: Record<string, unknown>, path: string, directory: string, files: string[]): string | undefined {
    return this.eventGuidsForPath(record, path, directory, files)[0]
  }

  private eventGuidsForPath(record: Record<string, unknown>, path: string, directory: string, files: string[]): string[] {
    if (!Array.isArray(record.制备事件)) return []
    return (record.制备事件 as SamplePreparationEvent[]).filter((event) => Array.isArray(event.附件) && event.附件.some((ref) => this.resolveReference(ref.路径, directory, files) === path)).map((event) => event.事件GUID)
  }

  private resolveReference(reference: string, directory: string, files: string[]): string {
    const normalized = reference.replace(/\\/g, '/')
    if (normalized.startsWith('60_SciLoom数据/')) return normalized
    if (normalized.startsWith('03_样品/')) return `60_SciLoom数据/${normalized}`
    const candidates = files.filter((path) => basename(path) === basename(normalized))
    return candidates.length === 1 ? candidates[0] : `${directory}/${basename(normalized)}`
  }

  private async allocatePath(directory: string, filename: string, reserved = new Set<string>()): Promise<string> {
    let candidate = `${directory}/${filename}`
    let counter = 1
    while (reserved.has(candidate) || await this.exists(candidate)) {
      candidate = `${directory}/${basename(filename, extname(filename))}_${String(counter).padStart(3, '0')}${extname(filename)}`
      counter += 1
    }
    return candidate
  }

  private async exists(path: string): Promise<boolean> {
    try { await access(this.vault.resolvePath(path)); return true } catch { return false }
  }
}
