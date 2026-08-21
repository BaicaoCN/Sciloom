// SPDX-License-Identifier: MIT
// Derived from PASTA-ELN extractor.py at commit ed0139a83dceb3cc55490a58b2e6b108d8aa5538.
// Ported to TypeScript for SciLoom V1 bounded built-in attachment metadata extraction.
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { extname, basename } from 'node:path'

export interface AttachmentMetadata {
  name: string
  extension: string
  size: number
  hash: string
  modifiedAt: number
}

export interface AttachmentExtractor {
  extensions: readonly string[]
  extract(path: string): Promise<Record<string, unknown>>
}

/** Built-in, bounded attachment metadata extraction inspired by PASTA-ELN. */
export class ExtractorHost {
  private readonly extractors = new Map<string, AttachmentExtractor>()

  register(extractor: AttachmentExtractor): void {
    for (const extension of extractor.extensions) this.extractors.set(extension.toLowerCase(), extractor)
  }

  async inspect(path: string, timeoutMs = 15_000): Promise<AttachmentMetadata & Record<string, unknown>> {
    const info = await stat(path)
    const hash = createHash('sha256')
    await new Promise<void>((resolve, reject) => {
      const stream = createReadStream(path)
      const timer = setTimeout(() => { stream.destroy(new Error('附件元数据提取超时')) }, timeoutMs)
      stream.on('data', (chunk: string | Buffer) => hash.update(chunk))
      stream.once('end', () => { clearTimeout(timer); resolve() })
      stream.once('error', (error) => { clearTimeout(timer); reject(error) })
    })
    const extension = extname(path).toLowerCase()
    const extractor = this.extractors.get(extension)
    const extra = extractor ? await extractor.extract(path) : {}
    return { name: basename(path), extension, size: info.size, hash: hash.digest('hex'), modifiedAt: info.mtimeMs, ...extra }
  }
}
