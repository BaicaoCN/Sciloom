const calloutStart = /^>\s*\[!([A-Za-z][\w-]*)\](?:\s+(.*))?\s*$/
const wikilinkPattern = /(!?)\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g
const editorLinkPattern = /(!?)\[([^\]]*)\]\((sciloom:\/\/(?:wikilink|embed)\?[^)]+)\)/g

const encodePart = (value: string): string => encodeURIComponent(value)

type Fence = { marker: '`' | '~'; length: number }

function openingFence(line: string): Fence | null {
  const match = /^\s*(`{3,}|~{3,})/.exec(line)
  return match ? { marker: match[1][0] as Fence['marker'], length: match[1].length } : null
}

function closesFence(line: string, fence: Fence): boolean {
  const match = new RegExp(`^\\s*\\${fence.marker}{${fence.length},}\\s*$`).exec(line)
  return Boolean(match)
}

function transformOutsideFences(markdown: string, transform: (line: string) => string): string {
  let fence: Fence | null = null
  return markdown.split('\n').map((line) => {
    if (fence) {
      if (closesFence(line, fence)) fence = null
      return line
    }
    const nextFence = openingFence(line)
    if (nextFence) { fence = nextFence; return line }
    return transform(line)
  }).join('\n')
}

/** Convert Obsidian links only in prose. Fenced code keeps its exact bytes. */
const replaceWikilinksOutsideFences = (markdown: string): string => transformOutsideFences(markdown, (line) => line.replace(wikilinkPattern, wikilinkToEditorLink))

const wikilinkToEditorLink = (_full: string, embed: string, target: string, alias?: string): string => {
  const kind = embed ? 'embed' : 'wikilink'
  const params = `target=${encodePart(target)}${alias !== undefined ? `&alias=${encodePart(alias)}` : ''}`
  return `${embed ? '!' : ''}[${alias ?? target}](sciloom://${kind}?${params})`
}

const editorLinkToWikilink = (_full: string, embed: string, label: string, url: string): string => {
  const query = url.slice(url.indexOf('?') + 1)
  const params = new URLSearchParams(query)
  const target = params.get('target')
  if (!target) return _full
  const hasAlias = params.has('alias')
  const alias = hasAlias ? params.get('alias') ?? '' : label
  return `${embed ? '!' : ''}[[${target}${hasAlias ? `|${alias}` : ''}]]`
}

/** Convert all callout types outside fences. Unknown types remain representable. */
export function toEditorMarkdown(markdown: string): string {
  const lines = replaceWikilinksOutsideFences(markdown.replace(/\r\n/g, '\n')).split('\n')
  const output: string[] = []
  let fence: Fence | null = null
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (fence) {
      output.push(line)
      if (closesFence(line, fence)) fence = null
      continue
    }
    const nextFence = openingFence(line)
    if (nextFence) { fence = nextFence; output.push(line); continue }
    const match = calloutStart.exec(line)
    if (!match) { output.push(line); continue }
    const type = match[1].toLowerCase()
    const title = match[2]?.trim()
    const body: string[] = []
    index += 1
    while (index < lines.length && /^>\s?/.test(lines[index])) {
      body.push(lines[index].replace(/^>\s?/, ''))
      index += 1
    }
    index -= 1
    output.push(`:::${type}${title ? ` ${title}` : ''}`, ...body, ':::')
  }
  return output.join('\n')
}

export function toReaderMarkdown(markdown: string): string {
  return replaceWikilinksOutsideFences(markdown.replace(/\r\n/g, '\n'))
}

export function fromEditorMarkdown(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  const output: string[] = []
  let fence: Fence | null = null
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (fence) {
      output.push(line)
      if (closesFence(line, fence)) fence = null
      continue
    }
    const nextFence = openingFence(line)
    if (nextFence) { fence = nextFence; output.push(line); continue }
    const match = /^:::\s*([A-Za-z][\w-]*)(?:\s+([^\n]*))?\s*$/.exec(line)
    if (!match) { output.push(line); continue }
    const type = match[1]
    const title = match[2]?.trim() ?? ''
    const body: string[] = []
    index += 1
    while (index < lines.length && !/^:::\s*$/.test(lines[index])) { body.push(lines[index]); index += 1 }
    if (index >= lines.length) { output.push(line, ...body); break }
    output.push(`> [!${type}]${title ? ` ${title}` : ''}`, ...body.map((item) => `> ${item}`.trimEnd()))
  }
  return transformOutsideFences(output.join('\n'), (line) => line.replace(editorLinkPattern, editorLinkToWikilink))
}

export function normalizeEditorMarkdown(markdown: string): string {
  return fromEditorMarkdown(markdown).replace(/\r\n/g, '\n')
}

/** Keep opaque fenced blocks at their original relative anchor when an editor omits them. */
export function preserveUnknownBlocks(original: string, next: string): string {
  const pattern = /(?:^|\n)((?:```|~~~)[\s\S]*?\n(?:```|~~~))(?=\n|$)/g
  let result = next
  let match: RegExpExecArray | null
  while ((match = pattern.exec(original))) {
    const block = match[1]
    if (result.includes(block)) continue
    const before = original.slice(0, match.index).split('\n').filter(Boolean).at(-1)
    if (before) {
      const anchor = result.indexOf(before)
      if (anchor >= 0) {
        const end = result.indexOf('\n', anchor)
        result = `${result.slice(0, end < 0 ? result.length : end)}\n\n${block}${result.slice(end < 0 ? result.length : end)}`
        continue
      }
    }
    result = `${result.trimEnd()}\n\n${block}\n`
  }
  return result
}
