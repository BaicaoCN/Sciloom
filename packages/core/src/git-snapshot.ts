import { spawn } from 'node:child_process'
import type { VaultRepository } from './index'

export interface GitStatus { available: boolean; branch?: string; changed: string[]; message?: string }
export interface GitSnapshotResult { files: string[]; status: GitStatus; staged: boolean }
const runGit = (cwd: string, args: string[]): Promise<string> => new Promise((resolve, reject) => {
  const child = spawn('git', args, { cwd, windowsHide: true })
  let output = ''; let error = ''
  child.stdout.on('data', (chunk) => { output += String(chunk) })
  child.stderr.on('data', (chunk) => { error += String(chunk) })
  child.once('error', reject)
  child.once('close', (code) => code === 0 ? resolve(output) : reject(new Error(error || `git 退出码 ${code}`)))
})

export class GitSnapshotService {
  constructor(private readonly vault: VaultRepository) {}
  async status(): Promise<GitStatus> {
    try {
      const branch = (await runGit(this.vault.root, ['branch', '--show-current'])).trim()
      const output = await runGit(this.vault.root, ['status', '--short', '--', '60_SciLoom数据'])
      return { available: true, branch, changed: output.split(/\r?\n/).map((line) => line.slice(3)).filter(Boolean) }
    } catch (error) { return { available: false, changed: [], message: error instanceof Error ? error.message : String(error) } }
  }
  async prepareSnapshot(): Promise<{ files: string[]; status: GitStatus }> {
    const status = await this.status()
    const files = status.changed.filter((file) => (file.startsWith('60_SciLoom数据/') || file.startsWith('60_SciLoom数据\\')) && /\.(md|ya?ml)$/i.test(file))
    return { files, status: { ...status, changed: files } }
  }

  async confirmSnapshot(files: string[]): Promise<GitSnapshotResult> {
    const prepared = await this.prepareSnapshot()
    if (!prepared.status.available) return { files: [], status: prepared.status, staged: false }
    const allowed = new Set(prepared.files)
    const selected = [...new Set(files)].filter((file) => allowed.has(file) && /^60_SciLoom数据[\\/]\S+\.(?:md|ya?ml)$/i.test(file))
    if (!selected.length) return { files: [], status: prepared.status, staged: false }
    await runGit(this.vault.root, ['add', '--', ...selected])
    const status = await this.status()
    return { files: selected, status, staged: true }
  }
}
