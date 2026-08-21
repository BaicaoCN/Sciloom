// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { fromEditorMarkdown, renderMarkdownReader, toEditorMarkdown, toReaderMarkdown } from '@sciloom/ui'

describe('Markdown offline and semantic boundaries', () => {
  it('sanitizes before KaTeX and preserves the math accessibility tree', async () => {
    const html = await renderMarkdownReader('$E=mc^2$\n\n<script>alert(1)</script>')
    expect(html).toContain('<math')
    expect(html).toContain('katex-html')
    expect(html).toContain('aria-hidden="true"')
    expect(html).toContain('style=')
    expect(html).not.toContain('<script')
  })

  it('round-trips every callout type and leaves fenced callout text untouched', () => {
    const types = ['abstract', 'failure', 'important', 'info', 'note', 'success', 'summary', 'tip', 'todo', 'warning']
    const source = types.map((type) => `> [!${type}] title\n> body`).join('\n\n') + '\n\n```md\n> [!note] literal\n[[Record]]\n```'
    const editor = toEditorMarkdown(source)
    expect(editor).toContain('```md\n> [!note] literal\n[[Record]]\n```')
    expect(fromEditorMarkdown(editor)).toBe(source)
  })

  it('does not double-decode link targets and blocks remote image loading', async () => {
    const encoded = '[[%E4%B8%AD]]'
    expect(fromEditorMarkdown(toEditorMarkdown(encoded))).toBe(encoded)
    expect(toReaderMarkdown('```md\n[[Record]]\n```')).toContain('[[Record]]')
    const html = await renderMarkdownReader('![remote](https://example.com/image.png)')
    expect(html).toContain('远程图片已阻止')
    expect(html).not.toContain('src="https://example.com/image.png"')
  })
})
