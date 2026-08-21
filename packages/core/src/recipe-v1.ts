import matter from 'gray-matter'
import crypto from 'node:crypto'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import type { VaultRepository, VaultChange, VaultTransactionChange } from './index'
import { diffStructured, type StructuredDiff } from './versioning/structured-diff'
import { nextPatchVersion, type VersionRecord } from './versioning/version-family'
import { hashText } from './index'
import { v1RecordSchemas } from '@sciloom/schemas'

const recipeRoot = '60_SciLoom数据/04_试剂/03_配方'
const recipeHistoryRoot = '60_SciLoom数据/04_试剂/03_配方历史'
const ledgerPath = '60_SciLoom数据/09_系统与审计/编号账本/编号账本.yaml'
const today = (): string => new Date().toISOString().slice(0, 10)
const safe = (value: string): string => value.trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 80) || '未命名配方'

export interface RecipeV1 { 记录类型: '实验配方'; 模式版本: 1; 配方编号: string; 配方版本编号: string; 名称: string; 版本: string; 状态: '草稿' | '正式'; 创建日期: string; 最后更新: string; path: string; body: string; 配方项: Array<Record<string, unknown>> }
export interface RecipePreparation { token: string; familyId: string; baseHash: string | null; draftHash: string; version: string; changes: StructuredDiff[]; expiresAt: number }

export class RecipeV1Service {
  private readonly preparations = new Map<string, RecipePreparation>()
  constructor(private readonly vault: VaultRepository) {}

  private draftPath(id: string): string { return `${recipeRoot}/草稿_${safe(id)}.md` }
  private versionPath(familyId: string, version: string): string { return `${recipeRoot}/配方_${safe(familyId)}-v${version}.md` }
  private historyPath(familyId: string, version: string): string { return `${recipeHistoryRoot}/配方_${safe(familyId)}-v${version}.md` }

  async create(name: string, items: Array<Record<string, unknown>> = []): Promise<RecipeV1> {
    const ledger = await this.vault.read(ledgerPath)
    const data = ledger ? ((parseYaml(ledger.content) as Record<string, unknown>) ?? {}) : {}
    const next = Number(data.REC ?? 0) + 1
    const familyId = `REC-${String(next).padStart(3, '0')}`
    const record = { 记录类型: '实验配方', 模式版本: 1, 配方编号: familyId, 配方版本编号: `${familyId}-DRAFT`, 名称: name.trim() || '未命名配方', 版本: '0.1.0', 状态: '草稿', 创建日期: today(), 最后更新: today(), 配方项: items }
    const content = matter.stringify('# 配方草稿\n', record)
    await this.vault.transaction([{ path: this.draftPath(familyId), content, expectedHash: null }, { path: ledgerPath, content: stringifyYaml({ ...data, REC: next }), expectedHash: ledger?.hash ?? null }])
    return this.getDraft(familyId)
  }

  async getDraft(familyId: string): Promise<RecipeV1> {
    const file = await this.vault.read(this.draftPath(familyId)); if (!file) throw new Error(`找不到配方草稿：${familyId}`)
    return { ...(matter(file.content).data as RecipeV1), path: file.path, body: matter(file.content).content, 配方项: (matter(file.content).data.配方项 as Array<Record<string, unknown>> | undefined) ?? [] }
  }

  async createDraftFromOfficial(familyId: string): Promise<RecipeV1> {
    const versions = await this.listVersions(familyId)
    const latest = versions.at(-1)
    if (!latest) throw new Error(`找不到正式配方版本：${familyId}`)
    const draftPath = this.draftPath(familyId)
    if (await this.vault.read(draftPath)) throw new Error(`配方已有活动草稿：${familyId}`)
    const file = await this.vault.read(latest.path)
    if (!file) throw new Error(`正式配方文件不存在：${familyId}`)
    const data = matter(file.content).data as Record<string, unknown>
    const draft = {
      记录类型: '实验配方', 模式版本: 1, 配方编号: familyId, 配方版本编号: `${familyId}-DRAFT`,
      名称: String(data.名称 ?? familyId), 版本: String(data.版本 ?? latest.version), 状态: '草稿',
      创建日期: String(data.创建日期 ?? today()), 最后更新: today(), 配方项: (data.配方项 as Array<Record<string, unknown>> | undefined) ?? []
    }
    await this.vault.transaction([{ path: draftPath, content: matter.stringify(matter(file.content).content, draft), expectedHash: null }])
    return this.getDraft(familyId)
  }

  async saveDraft(familyId: string, input: { name: string; items: Array<Record<string, unknown>>; body?: string }): Promise<RecipeV1> {
    const current = await this.getDraft(familyId)
    const file = await this.vault.read(current.path)
    const record = { ...current, 名称: input.name.trim() || current.名称, 配方项: input.items, 最后更新: today() }
    const { path: _path, body: _body, ...meta } = record
    await this.vault.transaction([{ path: current.path, content: matter.stringify(input.body ?? current.body, meta), expectedHash: file?.hash ?? null }])
    return this.getDraft(familyId)
  }

  async prepareOfficialUpdate(familyId: string): Promise<RecipePreparation> {
    const draft = await this.getDraft(familyId)
    const versions = await this.listVersions(familyId)
    const latest = versions.at(-1)
    const version = nextPatchVersion(versions, familyId)
    const token = crypto.randomUUID()
    const preparation: RecipePreparation = { token, familyId, baseHash: latest?.hash ?? null, draftHash: hashText(JSON.stringify({ 名称: draft.名称, 配方项: draft.配方项, body: draft.body })), version, changes: diffStructured(latest ? { body: latest.body, 配方项: latest.配方项 } : {}, { body: draft.body, 配方项: draft.配方项 }), expiresAt: Date.now() + 10 * 60 * 1000 }
    this.preparations.set(token, preparation)
    return preparation
  }

  async confirmOfficialUpdate(token: string): Promise<{ path: string; version: string; hash: string }> {
    const preparation = this.preparations.get(token)
    if (!preparation || preparation.expiresAt < Date.now()) throw new Error('配方正式更新令牌已失效')
    this.preparations.delete(token)
    const draft = await this.getDraft(preparation.familyId)
    const draftFile = await this.vault.read(draft.path)
    if (!draftFile) throw new Error('配方草稿文件不存在')
    if (preparation.draftHash !== hashText(JSON.stringify({ 名称: draft.名称, 配方项: draft.配方项, body: draft.body }))) throw new Error('配方草稿内容已变化，请重新准备更新')
    const target = this.versionPath(preparation.familyId, preparation.version)
    const versions = await this.listVersions(preparation.familyId)
    const previous = preparation.baseHash ? versions.find((version) => version.hash === preparation.baseHash) : undefined
    const content = matter.stringify(draft.body, { 记录类型: '实验配方', 模式版本: 1, 配方编号: preparation.familyId, 配方版本编号: `${preparation.familyId}-v${preparation.version}`, 名称: draft.名称, 版本: preparation.version, 状态: '正式', 创建日期: draft.创建日期, 最后更新: today(), 配方项: draft.配方项 })
    const changes: VaultTransactionChange[] = []
    if (previous?.path && previous.path.replace(/\\/g, '/').startsWith(`${recipeRoot}/`)) changes.push({ kind: 'moveFile', source: previous.path, target: this.historyPath(preparation.familyId, previous.version), expectedHash: previous.hash, targetExpectedHash: null })
    changes.push({ path: target, content, expectedHash: null })
    changes.push({ path: draft.path, content: null, expectedHash: draftFile.hash })
    await this.vault.transaction(changes)
    const saved = await this.vault.read(target); if (!saved) throw new Error('配方正式版本写入失败')
    return { path: target, version: preparation.version, hash: hashText(saved.content) }
  }

  private async listVersions(familyId: string): Promise<Array<VersionRecord & { body: string; 配方项: Array<Record<string, unknown>> }>> {
    const paths = [...await this.vault.listMarkdown(recipeRoot), ...await this.vault.listMarkdown(recipeHistoryRoot)]
    const rows: Array<VersionRecord & { body: string; 配方项: Array<Record<string, unknown>> }> = []
    for (const path of paths) {
      const file = await this.vault.read(path); if (!file) continue
      const data = matter(file.content).data as Record<string, unknown>
      if (data.配方编号 !== familyId || data.状态 !== '正式') continue
      rows.push({ familyId, version: String(data.版本), path, hash: file.hash, isLatest: true, body: matter(file.content).content, 配方项: (data.配方项 as Array<Record<string, unknown>> | undefined) ?? [] })
    }
    return rows.sort((a, b) => a.version.localeCompare(b.version, undefined, { numeric: true }))
  }
}
