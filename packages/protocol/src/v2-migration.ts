import { randomUUID } from 'node:crypto'
import { basename, join } from 'node:path'
import matter from 'gray-matter'
import type { VaultChange, VaultRepository } from '@sciloom/core'
import { today } from '@sciloom/core'
import { protocolBundleSchema, protocolStepSchema } from '@sciloom/schemas'

const workspace = join('02_待处理区', '06_Protocol工作区')
const archive = join('99_归档', '旧目录兼容区', 'Protocol集合')
const oldCandidateArchive = join('99_归档', '旧目录兼容区', 'Protocol旧发布候选')
const runArchive = join('99_归档', '旧目录兼容区', 'Protocol运行记录')
const mappings: Record<string, { id: string; official?: string; filename?: string }> = {
  'COLL-PILOT-PCR-001': { id: 'PROT-PILOT-PCR-001', official: 'BIO-001', filename: '方案_聚合酶链式反应_001.md' },
  'COLL-PILOT-GIBSON-001': { id: 'PROT-PILOT-GIBSON-001', official: 'BIO-006', filename: '方案_Gibson Assembly_001.md' },
  'COLL-2026-56EEF6': { id: 'PROT-2026-56EEF6' }
}
const root = (id: string) => join(workspace, id, `protocol_${id}.md`)
const stepPath = (id: string, order: number, guid: string) => join(workspace, id, 'steps', `${String(order).padStart(3, '0')}_${guid}.md`)
const wikilinkPath = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  const target = value.match(/^\[\[([^\]|]+)(?:\|[^\]]+)?\]\]$/)?.[1]
  return target ? `${target.replace(/\.md$/i, '')}.md` : null
}

const shouldArchiveLegacyCandidate = (content: string): boolean =>
  Object.keys(mappings).some((legacyId) => content.includes(legacyId))

async function archiveLegacyCandidates(vault: VaultRepository): Promise<void> {
  const directory = join('02_待处理区', '01_待审核更新')
  for (const file of await vault.listMarkdown(directory)) {
    const raw = await vault.readRaw(file)
    if (!raw) continue
    const content = raw.content.toString('utf8')
    if (matter(content).data['记录类型'] !== '更新候选' || !shouldArchiveLegacyCandidate(content)) continue
    await vault.transaction([
      { path: join(oldCandidateArchive, basename(file)), content: raw.content, expectedHash: null },
      { path: file, content: null, expectedHash: raw.hash }
    ])
  }
}

async function archiveLegacyRuns(vault: VaultRepository): Promise<void> {
  for (const file of await vault.listFiles(join(workspace, '运行记录'))) {
    const raw = await vault.readRaw(file)
    if (!raw) continue
    await vault.transaction([
      { path: join(runArchive, basename(file)), content: raw.content, expectedHash: null },
      { path: file, content: null, expectedHash: raw.hash }
    ])
  }
}

export async function migrateProtocolV2(vault: VaultRepository): Promise<number> {
  let migrated = 0
  for (const [legacyId, target] of Object.entries(mappings)) {
    const oldRoot = root(legacyId); const oldFile = await vault.read(oldRoot); if (!oldFile || await vault.read(root(target.id))) continue
    const old = matter(oldFile.content); const oldMeta = old.data as Record<string, unknown>
    if (target.official && target.filename) {
      const official = await vault.read(join('01_正式知识库', '01_实验方案库', '01_已确认方案', target.filename))
      if (!official || matter(official.content).data['方案编号'] !== target.official) throw new Error(`正式方案绑定无效：${target.official}`)
    }
    const paths = await vault.listMarkdown(join(workspace, legacyId, 'steps'))
    const legacySteps = (await Promise.all(paths.map(async (path) => { const file = await vault.read(path); if (!file) return null; const parsed = matter(file.content); return { path, meta: parsed.data as Record<string, unknown>, body: parsed.content.trim() } }))).filter(Boolean) as Array<{ path: string; meta: Record<string, unknown>; body: string }>
    legacySteps.sort((a, b) => Number(a.meta['顺序']) - Number(b.meta['顺序']))
    const guidMap = new Map(legacySteps.map((item) => [String(item.meta['步骤GUID']), String(item.meta['步骤GUID'])]))
    const meta = protocolBundleSchema.parse({ 记录类型: 'Protocol', 模式版本: 2, Protocol编号: target.id, 标题: String(oldMeta['标题'] ?? target.id), 标签: Array.isArray(oldMeta['标签']) ? oldMeta['标签'].filter((x): x is string => typeof x === 'string') : ['试点迁移'], 总体备注: '', 版本: String(oldMeta['版本'] ?? '0.1.0'), 状态: '草稿', ...(target.official ? { 正式方案编号: target.official } : {}), ...(target.filename ? { 正式文件名: target.filename } : {}), 正式状态: target.official ? '当前' : '未发布', 创建日期: String(oldMeta['创建日期'] ?? today()), 最后更新: today(), 来源列表: Array.isArray(oldMeta['来源列表']) ? oldMeta['来源列表'].filter((x): x is string => typeof x === 'string') : [], 迁移来源: [`[[${oldRoot.replace(/\\/g, '/').replace(/\.md$/, '')}]]`], ...(typeof oldMeta['迁移来源哈希'] === 'string' ? { 迁移来源哈希: oldMeta['迁移来源哈希'] } : {}), ...(typeof oldMeta['迁移预览'] === 'string' ? { 迁移预览: oldMeta['迁移预览'] } : {}) })
    const body = old.content.replace(/## 执行前准备/, '## 总体备注\n\n\n## 执行前准备')
    const changes: VaultChange[] = [{ path: root(target.id), content: matter.stringify(body, meta), expectedHash: null }]
    for (const [index, legacy] of legacySteps.entries()) { const components = Array.isArray(legacy.meta['组件']) ? legacy.meta['组件'] as Array<Record<string, unknown>> : []; const guid = String(legacy.meta['步骤GUID']); const step = protocolStepSchema.parse({ 记录类型: 'Protocol步骤', 模式版本: 2, 步骤GUID: guid, 前序步骤GUID: index ? String(legacySteps[index - 1].meta['步骤GUID']) : null, 顺序: index + 1, 状态: '草稿', 章节: String(legacy.meta['章节'] ?? `步骤 ${index + 1}`), 步骤备注: String(legacy.meta['步骤备注'] ?? ''), ...(typeof legacy.meta['Case'] === 'string' && legacy.meta['Case'] ? { Case: legacy.meta['Case'] } : {}), ...(typeof legacy.meta['跳转到'] === 'string' && guidMap.has(legacy.meta['跳转到']) ? { 跳转到: legacy.meta['跳转到'] } : {}), 组件: components.map((component) => ({ 组件GUID: typeof component['组件GUID'] === 'string' ? component['组件GUID'] : randomUUID(), 类型: component['类型'], 标签: String(component['标签'] ?? '未命名组件'), ...(typeof component['数值'] === 'string' ? { 数值: component['数值'] } : {}), ...(typeof component['单位'] === 'string' ? { 单位: component['单位'] } : {}), ...(typeof component['说明'] === 'string' ? { 说明: component['说明'] } : {}), ...(typeof component['引用'] === 'string' ? { 引用: component['引用'] } : {}) })) }); changes.push({ path: stepPath(target.id, index + 1, guid), content: matter.stringify(legacy.body, step), expectedHash: null }) }
    const oldFiles = await vault.listFiles(join(workspace, legacyId)); for (const file of oldFiles) { const raw = await vault.readRaw(file); if (!raw) continue; changes.push({ path: join(archive, legacyId, file.slice(join(workspace, legacyId).length + 1)), content: raw.content, expectedHash: null }); if (file !== oldRoot) changes.push({ path: file, content: null, expectedHash: raw.hash }) }
    const previewPath = wikilinkPath(oldMeta['迁移预览'])
    if (previewPath) {
      const preview = await vault.read(previewPath)
      if (preview) changes.push({ path: previewPath, content: preview.content.replaceAll(legacyId, target.id).replace(/\| (BIO-[^|]+) \| Protocol集合 \|/g, '| $1 | Protocol |'), expectedHash: preview.hash })
    }
    const redirect = matter.stringify(`# ${legacyId} 兼容重定向\n\n该历史集合已迁移至 [[${root(target.id).replace(/\\/g, '/').replace(/\.md$/, '')}]]。\n`, { 记录类型: '目录说明', 模式版本: 1, 状态: '已归档', 重定向目标: `[[${root(target.id).replace(/\\/g, '/').replace(/\.md$/, '')}]]` })
    changes.push({ path: oldRoot, content: redirect, expectedHash: oldFile.hash }); await vault.transaction(changes); migrated += 1
  }
  await archiveLegacyCandidates(vault)
  await archiveLegacyRuns(vault)
  if (migrated) await vault.appendDailyLog('迁移 Protocol 集合至 Protocol-v2 草稿', Object.values(mappings).map((item) => root(item.id)))
  return migrated
}
