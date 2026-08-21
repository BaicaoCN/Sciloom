import { createHash, randomUUID } from 'node:crypto'
import { copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { createReadStream, createWriteStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { dirname, join, normalize, relative, resolve } from 'node:path'

export interface VaultChange {
  path: string
  /** null represents a transactional deletion; buffers preserve attachments. */
  content: string | Buffer | null
  expectedHash?: string | null
}

export interface VaultCopyChange {
  kind: 'copyFile'
  sourcePath: string
  targetPath: string
  expectedSourceHash?: string | null
  expectedHash?: string | null
  sourceAbsolute?: boolean
}

export interface VaultMoveChange {
  kind: 'moveFile'
  sourcePath: string
  targetPath: string
  expectedHash: string
  targetExpectedHash?: string | null
}

export interface VaultMkdirChange {
  kind: 'mkdir'
  targetPath: string
}

export type TransactionOperation =
  | { kind: 'writeText'; target: string; content: string; expectedHash: string | null }
  | { kind: 'copyFile'; sourcePath: string; target: string; expectedSourceHash: string | null; expectedHash: string | null; sourceAbsolute?: boolean }
  | { kind: 'moveFile'; source: string; target: string; expectedHash: string; targetExpectedHash?: string | null }
  | { kind: 'deleteFile'; target: string; expectedHash: string }
  | { kind: 'mkdir'; target: string }

export type VaultTransactionChange = VaultChange | VaultCopyChange | VaultMoveChange | VaultMkdirChange | TransactionOperation

export interface VaultText {
  path: string
  content: string
  hash: string
  modifiedAt: number
}

export const hashText = (content: string): string => createHash('sha256').update(content).digest('hex')
export const hashBytes = (content: Buffer): string => createHash('sha256').update(content).digest('hex')
export const today = (): string => new Date().toISOString().slice(0, 10)

const vaultMarkers = ['AGENTS.md', '00_工作台', '01_正式知识库', '80_系统规则与模板']

export async function isResearchVaultRoot(candidate: string): Promise<boolean> {
  try {
    const results = await Promise.all(vaultMarkers.map((marker) => stat(join(candidate, marker))))
    return results[0].isFile() && results.slice(1).every((item) => item.isDirectory())
  } catch {
    return false
  }
}

export async function findResearchVaultRoot(start: string, maxParents = 8): Promise<string | null> {
  let current = resolve(start)
  for (let depth = 0; depth <= maxParents; depth += 1) {
    if (await isResearchVaultRoot(current)) return current
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return null
}

export class VaultConflictError extends Error {
  constructor(public readonly path: string, public readonly expected: string | null, public readonly actual: string | null) {
    super(`检测到外部修改：${path}`)
  }
}

interface TransactionJournalEntry {
  path: string
  operation?: 'file' | 'directory'
  existed: boolean
  originalHash: string | null
  nextHash: string | null
  temporaryName: string | null
  backupName: string | null
}

interface TransactionJournal {
  id: string
  state: 'preparing' | 'copied' | 'committing' | 'committed' | 'indexed'
  createdAt: string
  entries: TransactionJournalEntry[]
}

export interface VaultRepositoryOptions {
  transactionRoot?: string
}

export class VaultRepository {
  private readonly transactionRoot: string

  constructor(public readonly root: string, options: VaultRepositoryOptions = {}) {
    this.transactionRoot = options.transactionRoot ?? resolve(root, 'tmp', 'sciloom-transactions')
  }

  resolvePath(vaultRelativePath: string): string {
    const target = resolve(this.root, vaultRelativePath)
    const rel = relative(this.root, target)
    if (rel.startsWith('..') || normalize(rel) === '..') throw new Error('路径超出科研数据库范围')
    return target
  }

  async read(vaultRelativePath: string): Promise<VaultText | null> {
    const path = this.resolvePath(vaultRelativePath)
    try {
      const [content, info] = await Promise.all([readFile(path, 'utf8'), stat(path)])
      return { path: vaultRelativePath, content, hash: hashText(content), modifiedAt: info.mtimeMs }
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  }

  async readRaw(vaultRelativePath: string, sourceAbsolute = false): Promise<{ path: string; content: Buffer; hash: string } | null> {
    const path = sourceAbsolute ? resolve(vaultRelativePath) : this.resolvePath(vaultRelativePath)
    try {
      const content = await readFile(path)
      return { path: vaultRelativePath, content, hash: hashBytes(content) }
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  }

  async listFiles(start = ''): Promise<string[]> {
    const ignored = new Set(['.git', '.obsidian', '70_科研工作台应用', 'node_modules', 'tmp'])
    const visit = async (current: string): Promise<string[]> => {
      let entries
      try { entries = await readdir(this.resolvePath(current), { withFileTypes: true }) } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
        throw error
      }
      const nested = await Promise.all(entries.map(async (entry) => {
        const child = join(current, entry.name)
        if (entry.isDirectory()) return ignored.has(entry.name) ? [] : visit(child)
        return entry.isFile() ? [child] : []
      }))
      return nested.flat()
    }
    return visit(start)
  }

  async listMarkdown(start = ''): Promise<string[]> {
    const ignored = new Set(['.git', '.obsidian', '70_科研工作台应用', 'node_modules', 'tmp'])
    const visit = async (current: string): Promise<string[]> => {
      let entries
      try {
        entries = await readdir(this.resolvePath(current), { withFileTypes: true })
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
        throw error
      }
      const files = await Promise.all(entries.map(async (entry) => {
        const child = join(current, entry.name)
        if (entry.isDirectory()) return ignored.has(entry.name) ? [] : visit(child)
        return entry.isFile() && entry.name.toLowerCase().endsWith('.md') ? [child] : []
      }))
      return files.flat()
    }
    return visit(start)
  }

  async transaction(changesInput: VaultTransactionChange[]): Promise<void> {
    const normalized: Array<VaultChange | VaultCopyChange | VaultMkdirChange> = []
    for (const change of changesInput) {
      if ('kind' in change && change.kind === 'writeText') normalized.push({ path: change.target, content: change.content, expectedHash: change.expectedHash })
      else if ('kind' in change && change.kind === 'deleteFile') normalized.push({ path: change.target, content: null, expectedHash: change.expectedHash })
      else if ('kind' in change && change.kind === 'copyFile' && 'target' in change) normalized.push({ kind: 'copyFile', sourcePath: change.sourcePath, targetPath: change.target, expectedSourceHash: change.expectedSourceHash, expectedHash: change.expectedHash, sourceAbsolute: change.sourceAbsolute })
      else if ('kind' in change && change.kind === 'moveFile' && 'source' in change) {
        normalized.push({ kind: 'copyFile', sourcePath: change.source, targetPath: change.target, expectedSourceHash: change.expectedHash, expectedHash: change.targetExpectedHash })
        normalized.push({ path: change.source, content: null, expectedHash: change.expectedHash })
      }
      else if ('kind' in change && change.kind === 'moveFile') {
        normalized.push({ kind: 'copyFile', sourcePath: change.sourcePath, targetPath: change.targetPath, expectedSourceHash: change.expectedHash, expectedHash: change.targetExpectedHash })
        normalized.push({ path: change.sourcePath, content: null, expectedHash: change.expectedHash })
      } else if ('kind' in change && change.kind === 'mkdir' && 'target' in change) normalized.push({ kind: 'mkdir', targetPath: change.target })
      else normalized.push(change as VaultChange | VaultCopyChange | VaultMkdirChange)
    }
    const changes = normalized
    const transactionId = randomUUID()
    const transactionDirectory = join(this.transactionRoot, transactionId)
    const journalPath = join(transactionDirectory, 'journal.json')
    const journal: TransactionJournal = { id: transactionId, state: 'preparing', createdAt: new Date().toISOString(), entries: [] }
    const uniquePaths = new Set(changes.map((change) => normalize('kind' in change ? change.targetPath : change.path).toLowerCase()))
    if (uniquePaths.size !== changes.length) throw new Error('同一事务不能重复写入同一路径')
    await mkdir(transactionDirectory, { recursive: true })
    await this.writeJournal(journalPath, journal)
    try {
      for (const [index, change] of changes.entries()) {
        const targetPath = 'kind' in change ? change.targetPath : change.path
        const isDirectory = 'kind' in change && change.kind === 'mkdir'
        const existing = isDirectory ? null : await this.readRaw(targetPath)
        if (isDirectory) {
          try { await stat(this.resolvePath(targetPath)); throw new Error(`目录已存在：${targetPath}`) }
          catch (error: unknown) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
        }
        if (!isDirectory && 'expectedHash' in change && change.expectedHash !== undefined && (existing?.hash ?? null) !== change.expectedHash) {
          throw new VaultConflictError(targetPath, change.expectedHash, existing?.hash ?? null)
        }
        if ('kind' in change && change.kind === 'copyFile') {
          const source = await this.readRaw(change.sourcePath, change.sourceAbsolute)
          if (!source) throw new Error(`复制来源不存在：${change.sourcePath}`)
          if (change.expectedSourceHash !== undefined && source.hash !== change.expectedSourceHash) {
            throw new VaultConflictError(change.sourcePath, change.expectedSourceHash, source.hash)
          }
        }
        const target = this.resolvePath(targetPath)
        const temporaryName = isDirectory ? null : ('kind' in change || change.content !== null ? `.${transactionId}.${index}.tmp` : null)
        const temporary = temporaryName ? join(dirname(target), temporaryName) : null
        const backupName = existing ? `${index}.bak` : null
        await mkdir(dirname(target), { recursive: true })
        if (temporary) {
          if ('kind' in change && change.kind === 'copyFile') await this.copyWithHash(change.sourcePath, temporary, change.sourceAbsolute)
          else if ('content' in change && change.content !== null) await writeFile(temporary, change.content)
        }
        if (backupName) await copyFile(target, join(transactionDirectory, backupName))
        const nextContentHash = 'kind' in change && change.kind === 'copyFile'
          ? (await this.hashFile(temporary!))
          : !('content' in change) || change.content === null ? null : typeof change.content === 'string' ? hashText(change.content) : hashBytes(change.content)
        journal.entries.push({
          path: targetPath,
          operation: isDirectory ? 'directory' : 'file',
          existed: Boolean(existing),
          originalHash: existing?.hash ?? null,
          nextHash: nextContentHash,
          temporaryName,
          backupName
        })
        await this.writeJournal(journalPath, journal)
      }
      journal.state = 'copied'
      await this.writeJournal(journalPath, journal)
      journal.state = 'committing'
      await this.writeJournal(journalPath, journal)
      for (const entry of journal.entries) {
        const target = this.resolvePath(entry.path)
        if (entry.operation === 'directory') await mkdir(target)
        else if (entry.temporaryName) await rename(join(dirname(target), entry.temporaryName), target)
        else await rm(target, { force: true })
      }
      journal.state = 'committed'
      await this.writeJournal(journalPath, journal)
      await rm(transactionDirectory, { recursive: true, force: true })
    } catch (error) {
      try {
        await this.rollbackTransaction(transactionDirectory, journal)
        await rm(transactionDirectory, { recursive: true, force: true })
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], `事务失败且需要启动恢复：${transactionId}`)
      }
      throw error
    }
  }

  private async copyWithHash(sourcePath: string, targetPath: string, sourceAbsolute = false): Promise<string> {
    const source = sourceAbsolute ? resolve(sourcePath) : this.resolvePath(sourcePath)
    const hash = createHash('sha256')
    const input = createReadStream(source)
    const output = createWriteStream(targetPath)
    input.on('data', (chunk: string | Buffer) => hash.update(chunk))
    await pipeline(input, output)
    return hash.digest('hex')
  }

  private async hashFile(path: string): Promise<string> {
    const hash = createHash('sha256')
    const input = createReadStream(path)
    input.on('data', (chunk: string | Buffer) => hash.update(chunk))
    await new Promise<void>((resolve, reject) => {
      input.once('end', resolve)
      input.once('error', reject)
    })
    return hash.digest('hex')
  }

  async recoverPendingTransactions(): Promise<number> {
    let directories
    try {
      directories = await readdir(this.transactionRoot, { withFileTypes: true })
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0
      throw error
    }
    let recovered = 0
    for (const entry of directories) {
      if (!entry.isDirectory()) continue
      const transactionDirectory = join(this.transactionRoot, entry.name)
      const journalPath = join(transactionDirectory, 'journal.json')
      try {
        const journal = JSON.parse(await readFile(journalPath, 'utf8')) as TransactionJournal
        if (journal.state === 'committed' || journal.state === 'indexed') {
          await rm(transactionDirectory, { recursive: true, force: true })
          recovered += 1
          continue
        }
        await this.rollbackTransaction(transactionDirectory, journal)
        await rm(transactionDirectory, { recursive: true, force: true })
        recovered += 1
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          await rm(transactionDirectory, { recursive: true, force: true })
          continue
        }
        throw error
      }
    }
    return recovered
  }

  private async writeJournal(path: string, journal: TransactionJournal): Promise<void> {
    const temporary = `${path}.tmp`
    await writeFile(temporary, JSON.stringify(journal, null, 2), 'utf8')
    await rename(temporary, path)
  }

  private async rollbackTransaction(transactionDirectory: string, journal: TransactionJournal): Promise<void> {
    for (const entry of [...journal.entries].reverse()) {
      const target = this.resolvePath(entry.path)
      if (entry.operation === 'directory') {
        if (!entry.existed) {
          try { await stat(target); await rm(target, { recursive: false, force: true }) } catch (error: unknown) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
        }
        continue
      }
      const current = await this.readRaw(entry.path)
      const recognized = current === null || current.hash === entry.originalHash || current.hash === entry.nextHash
      if (!recognized) throw new VaultConflictError(entry.path, entry.nextHash, current.hash)
      if (entry.existed && entry.backupName) {
        const recoveryTemporary = join(dirname(target), `.${journal.id}.recovery.tmp`)
        await copyFile(join(transactionDirectory, entry.backupName), recoveryTemporary)
        await rename(recoveryTemporary, target)
      } else if (entry.nextHash !== null && current?.hash === entry.nextHash) {
        await rm(target, { force: true })
      }
      if (entry.temporaryName) await rm(join(dirname(target), entry.temporaryName), { force: true })
    }
  }

  async appendDailyLog(action: string, targets: string[]): Promise<void> {
    const path = join('90_后台档案与日志', '05_每日记录', `SciLoom_${today()}.md`)
    const existing = await this.read(path)
    const header = `---\n记录类型: 每日记录\n模式版本: 1\n状态: 已完成\n创建日期: ${today()}\n最后更新: ${today()}\n---\n\n# SciLoom 操作记录\n`
    const item = `\n- ${new Date().toLocaleString('zh-CN')}｜${action}｜${targets.map((target) => `\`${target}\``).join('、')}\n`
    await this.transaction([{ path, content: (existing?.content ?? header) + item, expectedHash: existing?.hash ?? null }])
  }
}

export const applicationModules = [
  { id: 'workbench', title: '工作台', icon: 'list-checks', availability: 'live', recordTypes: ['待办', '便笺', '重要事件', '任务完成事件'], searchFields: ['标题', '备注', '日期', '状态'] },
  { id: 'protocols', title: '实验方案', icon: 'flask-conical', availability: 'live', recordTypes: ['实验方案', '实验方案步骤'], searchFields: ['标题', '方案编号', '主分类', '标签', '摘要'] },
  { id: 'experiments', title: '实验', icon: 'microscope', availability: 'live', recordTypes: ['实验计划', '实验记录'], searchFields: ['标题', '计划编号', '实验编号', '日期', '结论'] },
  { id: 'samples', title: '样品', icon: 'database', availability: 'live', recordTypes: ['质粒', '引物', '蛋白', '菌株', '细胞', '其他样品'], searchFields: ['名称', '样品编号', '位置', '标签'] },
  { id: 'reagents', title: '试剂', icon: 'flask-conical', availability: 'live', recordTypes: ['通用试剂', '商品试剂', '配制记录'], searchFields: ['名称', '试剂编号', '产品编号', '配制编号', '批号', '有效期'] },
  { id: 'data', title: '数据', icon: 'database', availability: 'live', recordTypes: ['实验记录'], searchFields: ['实验编号', '结论', '问题', '外部路径'] },
  { id: 'literature', title: '文献', icon: 'book-open', availability: 'live', recordTypes: ['文献条目', '文献精读', '主题汇报'], searchFields: ['中文短题名', '原文标题', '文献编号', '阅读阶段'] },
  { id: 'summary', title: '总结', icon: 'file-text', availability: 'live', recordTypes: ['科研总结'], searchFields: ['总结编号', '周期类型', '状态'] },
  { id: 'settings', title: '设置', icon: 'file-text', availability: 'live', recordTypes: ['系统审计'], searchFields: ['审计编号', '级别', '分类'] }
] as const

export * from './indexer'
export * from './v1'
export * from './versioning/structured-diff'
export * from './versioning/version-family'
export * from './attachments/extractor-host'
export * from './attachments/attachment-service'
export * from './trash'
export * from './inventory'
export * from './reagent-service'
export * from './protocol-v1'
export * from './experiment-v1'
export * from './literature-v1'
export * from './migration-v1'
export * from './git-snapshot'
export * from './window-registry'
export * from './recipe-v1'
export * from './workbench-v1'
export * from './export-service'
