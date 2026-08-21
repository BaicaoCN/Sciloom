import { basename, join } from 'node:path'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import type { VaultRepository } from './index'
import { isV1BusinessRecordPath } from './v1'
import type { V1RecordType } from '@sciloom/schemas'

export interface TrashManifest {
  trashId: string
  originalPath: string
  archivePath: string
  recordType: string
  recordId: string
  originalHash: string
  deletedAt: string
  relations: Array<{ target: string; field: string; kind: string }>
}

const trashRoot = '60_SciLoom数据/09_系统与审计/回收站'
const safeName = (value: string): string => value.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 100)

export class TrashService {
  constructor(private readonly vault: VaultRepository) {}

  private manifestPath(trashId: string): string { return join(trashRoot, `${safeName(trashId)}.yaml`) }

  async moveToTrash(input: Omit<TrashManifest, 'archivePath' | 'deletedAt'> & { archivePath?: string }): Promise<TrashManifest> {
    const originalPath = input.originalPath.replace(/\\/g, '/')
    if (!isV1BusinessRecordPath(originalPath, input.recordType as V1RecordType)) throw new Error('只能回收活动业务目录中的记录')
    if (originalPath.startsWith(`${trashRoot}/`)) throw new Error('回收站中的记录不能再次移入回收站')
    const source = await this.vault.read(input.originalPath)
    if (!source) throw new Error(`来源记录不存在：${input.originalPath}`)
    if (source.hash !== input.originalHash) throw new Error('记录在回收前已发生外部修改')
    const archivePath = input.archivePath ?? join(trashRoot, `${safeName(input.trashId)}_${basename(originalPath)}`)
    const manifest: TrashManifest = { ...input, originalPath, archivePath, deletedAt: new Date().toISOString(), relations: input.relations }
    await this.vault.transaction([
      { kind: 'copyFile', sourcePath: input.originalPath, targetPath: archivePath, expectedSourceHash: input.originalHash, expectedHash: null },
      { path: this.manifestPath(input.trashId), content: stringifyYaml(manifest), expectedHash: null },
      { path: input.originalPath, content: null, expectedHash: input.originalHash }
    ])
    return manifest
  }

  async list(): Promise<TrashManifest[]> {
    const files = await this.vault.listFiles(trashRoot)
    const manifests: TrashManifest[] = []
    for (const path of files.filter((item) => item.toLowerCase().endsWith('.yaml'))) {
      const item = await this.vault.read(path)
      if (!item) continue
      try { manifests.push(parseYaml(item.content) as TrashManifest) } catch { /* quality index reports malformed manifests */ }
    }
    return manifests.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt))
  }

  async restore(trashId: string): Promise<TrashManifest> {
    const item = await this.vault.read(this.manifestPath(trashId))
    if (!item) throw new Error(`回收项不存在：${trashId}`)
    const manifest = parseYaml(item.content) as TrashManifest
    const archive = await this.vault.readRaw(manifest.archivePath)
    if (!archive) throw new Error(`回收项文件不存在：${manifest.archivePath}`)
    if (archive.hash !== manifest.originalHash) throw new Error(`回收项内容哈希不匹配：${manifest.archivePath}`)
    const existing = await this.vault.readRaw(manifest.originalPath)
    if (existing) throw new Error(`原路径已有文件，无法恢复：${manifest.originalPath}`)
    await this.vault.transaction([
      { kind: 'copyFile', sourcePath: manifest.archivePath, targetPath: manifest.originalPath, expectedSourceHash: manifest.originalHash, expectedHash: null },
      { path: manifest.archivePath, content: null, expectedHash: manifest.originalHash },
      { path: this.manifestPath(trashId), content: null, expectedHash: item.hash }
    ])
    return manifest
  }
}
