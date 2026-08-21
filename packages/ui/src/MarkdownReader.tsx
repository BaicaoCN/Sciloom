import { useEffect, useState, type JSX, type MouseEvent } from 'react'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import remarkRehype from 'remark-rehype'
import rehypeKatex from 'rehype-katex'
import rehypeSanitize, { defaultSchema, type Options as SanitizeOptions } from 'rehype-sanitize'
import rehypeStringify from 'rehype-stringify'
import { toReaderMarkdown } from './markdown-extensions'
import 'katex/dist/katex.min.css'

type HNode = {
  type?: string
  tagName?: string
  value?: string
  properties?: Record<string, unknown>
  children?: HNode[]
}

const calloutPattern = /^\[!([a-z]+)\](?:\s+([^\n]*))?/i

function textContent(node: HNode): string {
  return (node.children ?? []).map((child) => child.type === 'text' ? child.value ?? '' : textContent(child)).join('')
}

function removeCalloutMarker(node: HNode): void {
  for (const child of node.children ?? []) {
    if (child.type === 'text' && child.value) {
      child.value = child.value.replace(calloutPattern, (_full, _type: string, title = '') => title ? `${title}\n` : '')
      return
    }
    removeCalloutMarker(child)
  }
}

function annotateCallouts(node: HNode): void {
  if (node.tagName === 'blockquote') {
    const paragraph = node.children?.find((child) => child.tagName === 'p')
    const match = paragraph ? calloutPattern.exec(textContent(paragraph)) : null
    if (match) {
      const type = match[1].toLowerCase()
      node.properties = { ...(node.properties ?? {}), className: ['sciloom-callout', `sciloom-callout-${type}`] }
      if (paragraph) removeCalloutMarker(paragraph)
    }
  }
  for (const child of node.children ?? []) annotateCallouts(child)
}

const sanitizeSchema: SanitizeOptions = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    '*': [...(defaultSchema.attributes?.['*'] ?? []), ['className', /^[A-Za-z0-9_ -]+$/]],
    code: [['className', /^language-./, 'math-inline', 'math-display']],
    span: [['className', /^sciloom-remote-image-blocked$/], ['role', 'img'], ['ariaLabel', true]],
    blockquote: [...(defaultSchema.attributes?.blockquote ?? []), ['className', /^sciloom-callout(?:-[a-z]+)?$/]],
  },
  protocols: {
    ...defaultSchema.protocols,
    href: [...(defaultSchema.protocols?.href ?? []), 'sciloom'],
    src: ['sciloom', 'data', 'blob'],
  },
} as SanitizeOptions

function blockRemoteImages(node: HNode): void {
  if (node.tagName === 'img') {
    const src = String(node.properties?.src ?? '')
    if (/^https?:\/\//i.test(src)) {
      node.tagName = 'span'
      node.properties = { className: ['sciloom-remote-image-blocked'], role: 'img', ariaLabel: '远程图片已阻止' }
      node.children = [{ type: 'text', value: '远程图片已阻止' }]
    }
  }
  for (const child of node.children ?? []) blockRemoteImages(child)
}

const readerProcessor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkMath)
  .use(remarkRehype)
  .use(() => (tree: HNode) => annotateCallouts(tree))
  .use(() => (tree: HNode) => blockRemoteImages(tree))
  .use(rehypeSanitize, sanitizeSchema)
  .use(rehypeKatex)
  .use(rehypeStringify)

export async function renderMarkdownReader(markdown: string): Promise<string> {
  const file = await readerProcessor.process(toReaderMarkdown(markdown))
  return String(file)
}

export interface MarkdownReaderProps {
  value: string
  ariaLabel?: string
  onOpenLink?: (target: string, kind: 'wikilink' | 'embed') => void
  onOpenExternal?: (url: string) => void
}

export function MarkdownReader({ value, ariaLabel = 'Markdown 阅读器', onOpenLink, onOpenExternal }: MarkdownReaderProps): JSX.Element {
  const [html, setHtml] = useState('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    setError(null)
    void renderMarkdownReader(value).then((next) => {
      if (active) setHtml(next)
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : 'Markdown 渲染失败')
    })
    return () => { active = false }
  }, [value])

  const openLink = (event: MouseEvent<HTMLDivElement>): void => {
    const element = event.target instanceof Element ? event.target.closest('a[href], img[src]') : null
    if (!element) return
    event.preventDefault()
    try {
      const url = new URL(element.getAttribute('href') ?? element.getAttribute('src') ?? '')
      if (url.protocol === 'sciloom:') {
        if (!onOpenLink || (url.hostname !== 'wikilink' && url.hostname !== 'embed')) return
        const target = url.searchParams.get('target')
        if (target) onOpenLink(target, url.hostname === 'embed' ? 'embed' : 'wikilink')
        return
      }
      if ((url.protocol === 'http:' || url.protocol === 'https:') && onOpenExternal) onOpenExternal(url.href)
    } catch {
      // Invalid or unsupported links remain inert in the offline reader.
    }
  }

  return <section className="markdown-reader" aria-label={ariaLabel} onClick={openLink}>
    {error ? <p role="alert">{error}</p> : <div dangerouslySetInnerHTML={{ __html: html }} />}
  </section>
}
