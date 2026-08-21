import { useMemo, useState, type JSX } from 'react'
import {
  BoldItalicUnderlineToggles,
  BlockTypeSelect,
  CreateLink,
  DiffSourceToggleWrapper,
  InsertCodeBlock,
  InsertTable,
  ListsToggle,
  MDXEditor,
  Separator,
  UndoRedo,
  codeBlockPlugin,
  directivesPlugin,
  diffSourcePlugin,
  AdmonitionDirectiveDescriptor,
  headingsPlugin,
  linkPlugin,
  listsPlugin,
  markdownShortcutPlugin,
  quotePlugin,
  tablePlugin,
  thematicBreakPlugin,
  toolbarPlugin
} from '@mdxeditor/editor'
import '@mdxeditor/editor/style.css'
import { markdownDiffSummary, parseMarkdownDocument, serializeMarkdownDocument, type MarkdownViewMode } from './markdown-codec'
import { normalizeEditorMarkdown, preserveUnknownBlocks, toEditorMarkdown } from './markdown-extensions'

export interface MarkdownEditorProps {
  value: string
  baseline?: string
  ariaLabel?: string
  onChange: (value: string) => void
  onError?: (message: string) => void
}

export function MarkdownEditor({ value, baseline = value, ariaLabel = '正文', onChange, onError }: MarkdownEditorProps): JSX.Element {
  const [mode, setMode] = useState<MarkdownViewMode>('source')
  const document = useMemo(() => parseMarkdownDocument(value), [value])
  const summary = useMemo(() => markdownDiffSummary(baseline, value), [baseline, value])
  const change = (next: string, keepUnknownBlocks = false): void => {
    const normalized = normalizeEditorMarkdown(next)
    onChange(keepUnknownBlocks ? preserveUnknownBlocks(value, normalized) : normalized)
  }
  return <section className="markdown-editor" aria-label={`${ariaLabel} Markdown 编辑器`}>
    <div className="markdown-editor-toolbar" role="toolbar" aria-label="Markdown 编辑模式">
      <button type="button" className={mode === 'rich-text' ? 'editor-mode active' : 'editor-mode'} onClick={() => setMode('rich-text')}>富文本</button>
      <button type="button" className={mode === 'diff' ? 'editor-mode active' : 'editor-mode'} onClick={() => setMode('diff')}>差异</button>
      <button type="button" className={mode === 'source' ? 'editor-mode active' : 'editor-mode'} onClick={() => setMode('source')}>源码</button>
      <span className="editor-status" role="status">{summary.changed ? `已修改 · +${summary.addedLines}/-${summary.removedLines}` : '与基线一致'}</span>
    </div>
    {mode === 'source' && <textarea aria-label={ariaLabel} value={document.body} onChange={(event) => change(event.target.value)} spellCheck={false} />}
    {mode === 'diff' && <div className="markdown-diff" role="region" aria-label="Markdown 差异预览"><pre>{baseline}</pre><pre>{value}</pre></div>}
    {mode === 'rich-text' && <MDXEditor
      key="mdx-editor"
      markdown={toEditorMarkdown(document.body)}
      onChange={(next) => change(next, true)}
      onError={({ error }) => onError?.(error)}
      contentEditableClassName="markdown-rich-content"
      plugins={[
        headingsPlugin(), listsPlugin(), linkPlugin(), quotePlugin(), tablePlugin(), codeBlockPlugin(), thematicBreakPlugin(), markdownShortcutPlugin(),
        directivesPlugin({ directiveDescriptors: [AdmonitionDirectiveDescriptor], escapeUnknownTextDirectives: true }),
        diffSourcePlugin({ diffMarkdown: baseline, readOnlyDiff: true }),
        toolbarPlugin({ toolbarContents: () => <DiffSourceToggleWrapper options={['rich-text', 'diff', 'source']}><UndoRedo /><Separator /><BlockTypeSelect /><BoldItalicUnderlineToggles /><ListsToggle /><CreateLink /><InsertTable /><InsertCodeBlock /></DiffSourceToggleWrapper> })
      ]}
    />}
  </section>
}

export { markdownDiffSummary, parseMarkdownDocument, serializeMarkdownDocument }
