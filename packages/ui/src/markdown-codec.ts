export type MarkdownViewMode = 'rich-text' | 'diff' | 'source'

export interface MarkdownDocument {
  body: string
  originalBody: string
  unknownBlocks: string[]
}

const fencePattern = /^(```|~~~)/

/** Keeps raw fenced/unknown blocks available to the source view during editor round trips. */
export function parseMarkdownDocument(body: string): MarkdownDocument {
  const lines = body.replace(/\r\n/g, '\n').split('\n')
  const unknownBlocks: string[] = []
  let fence: string | null = null
  let block: string[] = []
  for (const line of lines) {
    const match = line.match(fencePattern)
    if (match && !fence) { fence = match[1]; block = [line]; continue }
    if (fence) {
      block.push(line)
      if (line.startsWith(fence)) { unknownBlocks.push(block.join('\n')); fence = null; block = [] }
    }
  }
  if (block.length) unknownBlocks.push(block.join('\n'))
  return { body, originalBody: body, unknownBlocks }
}

export function serializeMarkdownDocument(value: string): string {
  return value.replace(/\r\n/g, '\n').replace(/\n{4,}/g, '\n\n\n').trimEnd() + '\n'
}

export function markdownDiffSummary(original: string, next: string): { changed: boolean; addedLines: number; removedLines: number } {
  const before = original.replace(/\r\n/g, '\n').split('\n')
  const after = next.replace(/\r\n/g, '\n').split('\n')
  const common = before.filter((line) => after.includes(line)).length
  return { changed: original !== next, addedLines: Math.max(0, after.length - common), removedLines: Math.max(0, before.length - common) }
}
