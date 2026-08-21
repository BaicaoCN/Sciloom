// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { MarkdownEditor, MarkdownReader, VirtualRecordTable, fromEditorMarkdown, markdownDiffSummary, parseMarkdownDocument, preserveUnknownBlocks, renderMarkdownReader, serializeMarkdownDocument, toEditorMarkdown } from '@sciloom/ui'

afterEach(() => cleanup())

describe('V1 UI editor and table primitives', () => {
  it('round-trips Obsidian callouts through MDXEditor directive syntax', () => {
    const source = '> [!note] 关键条件\n> 需要低温操作\n'
    const editor = toEditorMarkdown(source)
    expect(editor).toContain(':::note 关键条件')
    expect(fromEditorMarkdown(editor)).toContain('> [!note] 关键条件')
    expect(fromEditorMarkdown(editor)).toContain('> 需要低温操作')
  })
  it('preserves fenced blocks and reports a stable markdown diff', () => {
    const source = '# 标题\n\n```custom\nraw: true\n```\n'
    expect(parseMarkdownDocument(source).unknownBlocks).toEqual(['```custom\nraw: true\n```'])
    expect(serializeMarkdownDocument(source)).toBe(source)
    expect(markdownDiffSummary(source, `${source}\n新增`)).toMatchObject({ changed: true, addedLines: 1 })
    expect(preserveUnknownBlocks(source, '# 更新\n')).toContain('```custom\nraw: true\n```')
  })

  it('round-trips wikilinks, embeds and formulas through editor Markdown', () => {
    const source = '参见 [[方案_PROT-001|标准方案]]。\n\n![[附件/结果.png|结果图]]\n\n$C_1V_1=C_2V_2$\n\n$$x^2 + y^2$$'
    const editor = toEditorMarkdown(source)
    expect(editor).toContain('[标准方案](sciloom://wikilink?target=%E6%96%B9%E6%A1%88_PROT-001&alias=%E6%A0%87%E5%87%86%E6%96%B9%E6%A1%88)')
    expect(editor).toContain('![结果图](sciloom://embed?target=%E9%99%84%E4%BB%B6%2F%E7%BB%93%E6%9E%9C.png&alias=%E7%BB%93%E6%9E%9C%E5%9B%BE)')
    expect(fromEditorMarkdown(editor)).toBe(source)
  })

  it('renders safe GFM, math, callouts and repository links in the reader', async () => {
    const html = await renderMarkdownReader('# 标题\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n$E=mc^2$\n\n> [!note] 提示\n> 内容\n\n[[方案_PROT-001|方案]]\n\n<script>alert(1)</script>')
    expect(html).toContain('<table>')
    expect(html).toContain('katex')
    expect(html).toContain('sciloom-callout-note')
    expect(html).toContain('sciloom://wikilink')
    expect(html).not.toContain('<script>')

    const opened: Array<[string, 'wikilink' | 'embed']> = []
    const external: string[] = []
    render(<MarkdownReader value="[[方案_PROT-001|方案]]\n\n[文档](https://example.com)\n\n[危险](sciloom://unknown?target=secret)" onOpenLink={(target, kind) => opened.push([target, kind])} onOpenExternal={(url) => external.push(url)} />)
    const link = await screen.findByRole('link', { name: '方案' })
    const user = userEvent.setup()
    await user.click(link)
    await user.click(screen.getByRole('link', { name: '文档' }))
    await user.click(screen.getByRole('link', { name: '危险' }))
    expect(opened).toEqual([['方案_PROT-001', 'wikilink']])
    expect(external).toEqual(['https://example.com/'])
  })

  it('switches source and diff modes with keyboard-accessible controls', async () => {
    const user = userEvent.setup()
    render(<MarkdownEditor value="# 原文\n" baseline="# 基线\n" onChange={() => undefined} />)
    expect(screen.getByRole('textbox', { name: '正文' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '差异' }))
    expect(screen.getByRole('region', { name: 'Markdown 差异预览' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '富文本' }))
    expect(await screen.findByRole('toolbar', { name: 'Markdown 编辑模式' })).toBeInTheDocument()
  })

  it('renders virtual records and opens with Enter', async () => {
    const user = userEvent.setup()
    const opened: string[] = []
    render(<VirtualRecordTable rows={[{ path: 'a.md', title: '记录 A', recordType: '实验记录', id: 'EXP-1' }]} onOpen={(row) => opened.push(row.id)} />)
    const row = screen.getByRole('row', { name: /记录 A/ })
    row.focus()
    await user.keyboard('{Enter}')
    expect(opened).toEqual(['EXP-1'])
  })

  it('exposes sortable columns and a saved-view action', async () => {
    const user = userEvent.setup()
    const saved: unknown[] = []
    window.sciLoom = { ...(window.sciLoom ?? {}), workspace: { ...(window.sciLoom?.workspace ?? {}), getSavedView: async () => null, saveSavedView: async (input: unknown) => { saved.push(input); return input } } } as typeof window.sciLoom
    render(<VirtualRecordTable viewId="experiments" rows={[{ path: 'a.md', title: '记录 A', recordType: '实验记录', id: 'EXP-1' }]} onOpen={() => undefined} />)
    expect(screen.getByRole('columnheader', { name: /标题/ })).toHaveAttribute('aria-sort', 'none')
    await user.click(screen.getByRole('button', { name: /按标题排序/ }))
    expect(screen.getByRole('columnheader', { name: /标题/ })).toHaveAttribute('aria-sort', 'ascending')
    await user.click(screen.getByRole('button', { name: '保存视图' }))
    expect(saved).toHaveLength(1)
    await user.type(screen.getByRole('textbox', { name: '视图名称' }), '紧凑视图')
    await user.click(screen.getByRole('button', { name: '保存视图' }))
    expect(saved).toHaveLength(2)
    expect((saved[1] as { name?: string }).name).toBe('紧凑视图')
  })
})
