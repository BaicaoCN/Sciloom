import { join } from 'node:path'
import type { VaultRepository } from './index'
import { ProtocolV1Service } from './protocol-v1'

export type ExportFormat = 'json' | 'markdown' | 'pdf'
export interface ExportResult { format: ExportFormat; filename: string; content?: string; path?: string; supported: boolean; message?: string }

export class ExportService {
  constructor(private readonly vault: VaultRepository, private readonly protocol: ProtocolV1Service) {}

  async exportProtocol(id: string, format: ExportFormat): Promise<ExportResult> {
    if (format === 'json') return { format, filename: `${id}.json`, content: await this.protocol.exportJson(id), supported: true }
    if (format === 'markdown') return { format, filename: `${id}.md`, content: await this.protocol.exportMarkdown(id), supported: true }
    // PDF generation remains main-process only; the capability is explicit so the renderer can show a clear offline state.
    return { format, filename: `${id}.pdf`, supported: false, message: 'PDF 导出需要安装本地 PDF 渲染器，当前版本保留 Markdown 导出。' }
  }

  async writeTextExport(relativeDirectory: string, filename: string, content: string): Promise<string> {
    const path = join(relativeDirectory, filename).replace(/\\/g, '/')
    await this.vault.transaction([{ kind: 'writeText', target: path, content, expectedHash: null }])
    return path
  }
}
