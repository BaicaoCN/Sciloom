import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type JSX, type KeyboardEvent } from 'react'
import { AlertTriangle, CalendarDays, Check, Download, ExternalLink, FilePlus2, FileText, FolderOpen, Minus, PanelRight, Paperclip, Plus, RefreshCw, Search, Settings2, Square, Trash2, Upload, X } from 'lucide-react'
import { v1RecordDefinitions, type SaveConflict, type SaveResult, type V1RecordType } from '@sciloom/schemas'
import { VirtualRecordTable, type VirtualRecordRow } from '@sciloom/ui/table'

// The rich Markdown editor and its sizeable plugin graph load only when a
// record detail is opened. The shell and virtual lists remain immediately
// interactive during cold start.
const MarkdownEditor = lazy(() => import('@sciloom/ui/editor').then(({ MarkdownEditor: Editor }) => ({ default: Editor })))
const MarkdownReader = lazy(() => import('@sciloom/ui/reader').then(({ MarkdownReader: Reader }) => ({ default: Reader })))

type ViewId = 'workbench' | 'protocols' | 'experiments' | 'samples' | 'reagents' | 'data' | 'literature' | 'summary' | 'settings'
type Row = { path: string; title: string; recordType: string; id: string; status?: string; location?: string; updatedAt?: string; tags?: string[]; use?: string; commercialCount?: number; preparedCount?: number; availableCount?: number; expiringCount?: number }
type Detail = { record: Record<string, unknown>; body: string; path: string; hash: string; modifiedAt: number; schemaVersion: number }
type Notice = { kind: 'success' | 'error'; text: string }
type CreateInput = { title?: string; kind?: string; sampleType?: string; batch?: string; expiry?: string; manufacturer?: string; catalogNumber?: string; objective?: string; use?: string; formula?: string }
type Metrics = { todayTasks: number; unfinishedExperiments: number; unreadLiterature: number; expiringProducts: number; totalRecords: number; indexState: string; dataRoot?: string }
export type WindowMode =
  | { kind: 'reader'; recordType: string; familyId: string; version: string }
  | { kind: 'draft'; draftId: string }

const navigation: Array<{ id: ViewId; label: string; recordType?: string }> = [
  { id: 'workbench', label: '工作台' }, { id: 'protocols', label: '实验方案', recordType: '实验方案' },
  { id: 'experiments', label: '实验', recordType: '实验计划' }, { id: 'samples', label: '样品' },
  { id: 'reagents', label: '试剂' }, { id: 'data', label: '数据', recordType: '实验记录' },
  { id: 'literature', label: '文献', recordType: '文献条目' }, { id: 'summary', label: '总结', recordType: '科研总结' },
  { id: 'settings', label: '设置' }
]

const navigationIcon = (id: ViewId): JSX.Element => {
  if (id === 'workbench' || id === 'summary') return <CalendarDays size={16} aria-hidden="true" />
  if (id === 'protocols' || id === 'literature' || id === 'reagents') return <FileText size={16} aria-hidden="true" />
  if (id === 'experiments' || id === 'data') return <FolderOpen size={16} aria-hidden="true" />
  if (id === 'samples') return <Paperclip size={16} aria-hidden="true" />
  return <Settings2 size={16} aria-hidden="true" />
}

const viewRecordTypes: Record<Exclude<ViewId, 'workbench' | 'settings'>, string[]> = {
  protocols: ['实验方案'], experiments: ['实验计划', '实验记录'], samples: ['质粒', '引物', '蛋白', '菌株', '细胞', '其他样品'],
  reagents: ['通用试剂'], data: ['实验记录'], literature: ['文献条目', '文献精读', '主题汇报'], summary: ['科研总结']
}

const moduleDescription: Record<ViewId, string> = {
  workbench: '今日科研工作的入口', protocols: '管理标准步骤、材料和版本', experiments: '从方案复制实验计划并记录结果', samples: '统一管理样品、位置与制备事件', reagents: '管理试剂品类、商业库存和自配库存', data: '聚合实验附件、外部路径和收件箱', literature: '文献条目、精读阶段与主题汇报', summary: '生成并维护科研事实快照', settings: '数据库、显示、质量与本地快照'
}

const fieldLabel = (key: string): string => key.replace(/^title$/, '标题')
const displayValue = (value: unknown): string => Array.isArray(value) ? value.map(String).join('、') : typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value ?? '')
const confirmedCandidateValue = (value: string | undefined): string => {
  const text = value?.trim() ?? ''
  return text && !/需确认|按实际|按来源/.test(text) ? text : ''
}
const candidateDateValue = (value: string | undefined): string => /^\d{4}-\d{2}-\d{2}$/.test(value?.trim() ?? '') ? value!.trim() : ''
const localDateValue = (): string => { const now = new Date(); return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}` }
const parseMigrationCsv = (text: string): string[][] => {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  const source = text.replace(/^\uFEFF/, '')
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]
    if (char === '"' && quoted && source[index + 1] === '"') { cell += '"'; index += 1; continue }
    if (char === '"') { quoted = !quoted; continue }
    if (char === ',' && !quoted) { row.push(cell.trim()); cell = ''; continue }
    if ((char === '\n' || char === '\r') && !quoted) {
      if (char === '\r' && source[index + 1] === '\n') index += 1
      row.push(cell.trim()); cell = ''
      if (row.some(Boolean)) rows.push(row)
      row = []
      continue
    }
    cell += char
  }
  if (cell || row.length) { row.push(cell.trim()); if (row.some(Boolean)) rows.push(row) }
  return rows
}

const downloadText = (filename: string, content: string, type: string): void => {
  const url = typeof URL.createObjectURL === 'function'
    ? URL.createObjectURL(new Blob([content], { type }))
    : `data:${type},${encodeURIComponent(content)}`
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  if (typeof URL.revokeObjectURL === 'function' && url.startsWith('blob:')) URL.revokeObjectURL(url)
}

function AuxiliaryTitlebar(): JSX.Element {
  return <WindowTitlebar maximized={false} />
}

function ReaderWindow({ mode }: { mode: Extract<WindowMode, { kind: 'reader' }> }): JSX.Element {
  const [detail, setDetail] = useState<Detail | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    void window.sciLoom.protocolV1?.getOfficial?.({ recordType: mode.recordType, familyId: mode.familyId, version: mode.version })
      .then((value) => setDetail(value as Detail))
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)))
  }, [mode.familyId, mode.recordType, mode.version])
  const exportMarkdown = async (): Promise<void> => {
    const content = await window.sciLoom.protocolV1?.exportOfficialMarkdown?.({ recordType: mode.recordType, familyId: mode.familyId, version: mode.version })
    if (content) downloadText(`方案_${mode.familyId}-v${mode.version}.md`, content, 'text/markdown;charset=utf-8')
  }
  const openLink = (target: string, kind: 'wikilink' | 'embed'): void => {
    if (kind === 'embed') { void window.sciLoom.attachments?.open(target); return }
    void window.sciLoom.records?.get(target).then((next) => setDetail(next as Detail)).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)))
  }
  return <div className="app-viewport auxiliary-viewport"><div className="app-shell auxiliary-shell"><AuxiliaryTitlebar /><main className="auxiliary-main" aria-label="正式方案阅读器">{error ? <p role="alert">{error}</p> : detail ? <><header className="auxiliary-heading"><div><span className="eyebrow">OFFICIAL PROTOCOL</span><h1>{String(detail.record.标题 ?? detail.record.title ?? mode.familyId)}</h1><p>{mode.familyId} · v{mode.version}</p></div><button className="button secondary" onClick={() => void exportMarkdown()}>导出 Markdown</button></header><Suspense fallback={<div role="status">正在加载阅读器…</div>}><MarkdownReader value={detail.body} ariaLabel="正式方案正文" onOpenExternal={(url) => void window.sciLoom.workspace.openExternal(url)} onOpenLink={openLink} /></Suspense></> : <div role="status">正在加载正式快照…</div>}</main></div></div>
}

function DraftWindow({ mode }: { mode: Extract<WindowMode, { kind: 'draft' }> }): JSX.Element {
  const [draft, setDraft] = useState<any>(null)
  const [body, setBody] = useState('')
  const [dirty, setDirty] = useState(false)
  const [prompt, setPrompt] = useState(false)
  useEffect(() => {
    void window.sciLoom.protocolV1?.get(mode.draftId).then((value) => { const next = value as any; setDraft(next); setBody(String(next.body ?? '')) }).catch(() => undefined)
    const unsubscribe = window.sciLoom.windowControls.onCloseRequest?.(() => { if (dirty) setPrompt(true); else void window.sciLoom.windowControls.closeGuard?.('discard') })
    return () => { unsubscribe?.() }
  }, [dirty, mode.draftId])
  const save = async (): Promise<void> => {
    if (!draft) return
    await window.sciLoom.protocolV1?.saveDraft(mode.draftId, { 标题: draft.标题, 标签: draft.标签 ?? [], 摘要: draft.摘要 ?? '', body, steps: draft.steps ?? [] })
    setDirty(false)
  }
  const close = async (decision: 'save' | 'discard' | 'cancel'): Promise<void> => {
    if (decision === 'cancel') { setPrompt(false); return }
    if (decision === 'save') await save()
    setPrompt(false)
    await window.sciLoom.windowControls.closeGuard?.(decision)
  }
  return <div className="app-viewport auxiliary-viewport"><div className="app-shell auxiliary-shell"><AuxiliaryTitlebar /><main className="auxiliary-main" aria-label="实验方案草稿编辑器">{draft ? <><header className="auxiliary-heading"><div><span className="eyebrow">DRAFT PROTOCOL</span><h1>{String(draft.标题 ?? mode.draftId)}</h1><p>{mode.draftId}</p></div><button className="button primary" disabled={!dirty} onClick={() => void save()}>保存草稿</button></header><Suspense fallback={<div role="status">正在加载编辑器…</div>}><MarkdownEditor value={body} baseline={String(draft.body ?? '')} ariaLabel="草稿正文" onChange={(next) => { setBody(next); setDirty(true) }} /></Suspense></> : <div role="status">正在加载草稿…</div>}</main></div>{prompt && <div className="close-dialog-backdrop" role="presentation"><section className="close-dialog" role="dialog" aria-modal="true" aria-labelledby="aux-close-title"><h2 id="aux-close-title">存在未保存修改</h2><div className="close-dialog-actions"><button className="button secondary" onClick={() => void close('cancel')}>取消</button><button className="button secondary" onClick={() => void close('discard')}>放弃修改</button><button className="button primary" onClick={() => void close('save')}>保存并关闭</button></div></section></div>}</div>
}

export function App({ mode }: { mode?: WindowMode } = {}): JSX.Element {
  if (mode?.kind === 'reader') return <ReaderWindow mode={mode} />
  if (mode?.kind === 'draft') return <DraftWindow mode={mode} />
  const [view, setView] = useState<ViewId>('workbench')
  const [rows, setRows] = useState<Row[]>([])
  const [selected, setSelected] = useState<Detail | null>(null)
  const [metrics, setMetrics] = useState<Metrics>({ todayTasks: 0, unfinishedExperiments: 0, unreadLiterature: 0, expiringProducts: 0, totalRecords: 0, indexState: 'cached' })
  const [notice, setNotice] = useState<Notice | null>(null)
  const [search, setSearch] = useState('')
  const [searchRows, setSearchRows] = useState<Row[]>([])
  const [searchIndex, setSearchIndex] = useState(0)
  const [maximized, setMaximized] = useState(false)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [loading, setLoading] = useState(false)
  const [indexState, setIndexState] = useState<{ phase: string; scanned: number; total: number }>({ phase: 'cached', scanned: 0, total: 0 })
  const [closePrompt, setClosePrompt] = useState(false)
  const [hasDirtyRecord, setHasDirtyRecord] = useState(false)
  const [dirtySections, setDirtySections] = useState<string[]>([])
  const [pendingLeave, setPendingLeave] = useState<(() => void | Promise<void>) | null>(null)
  const [pendingInventoryId, setPendingInventoryId] = useState<string | undefined>(undefined)
  const saveActiveRecord = useRef<(() => Promise<boolean>) | null>(null)
  const mainRef = useRef<HTMLElement>(null)
  const handleDirtyChange = useCallback((dirty: boolean, sections?: string[]): void => {
    setHasDirtyRecord(dirty)
    const next = sections ?? []
    setDirtySections((current) => current.length === next.length && current.every((value, index) => value === next[index]) ? current : next)
  }, [])
  const recordApi = (): NonNullable<typeof window.sciLoom.records> => {
    if (!window.sciLoom.records) throw new Error('V1 记录接口未加载')
    return window.sciLoom.records
  }
  const toggleSidebar = useCallback((): void => {
    setSidebarCollapsed((current) => {
      const next = !current
      void window.sciLoom.uiState?.update({ sidebarCollapsed: next })
      return next
    })
  }, [])

  const loadMetrics = async (): Promise<void> => {
    const api = window.sciLoom.workspace as typeof window.sciLoom.workspace & { v1State?: () => Promise<Metrics>; v1Reload?: () => Promise<Metrics> }
    if (api.v1State) setMetrics(await api.v1State())
  }
  const loadRows = async (nextView: ViewId): Promise<Row[]> => {
    if (nextView === 'samples' && window.sciLoom.samples?.list) {
      const loaded = await window.sciLoom.samples.list() as Row[]
      setRows(loaded)
      return loaded
    }
    if (nextView === 'reagents' && window.sciLoom.reagents?.list) {
      const loaded = await window.sciLoom.reagents.list() as Row[]
      setRows(loaded)
      return loaded
    }
    const types = nextView === 'workbench' || nextView === 'settings' ? undefined : viewRecordTypes[nextView] as V1RecordType[]
    const api = window.sciLoom.records
    if (!api?.list) { setRows([]); return [] }
    const lists = types ? await Promise.all(types.map((type) => api.list(type))) : [await api.list()]
    const loaded = lists.flat() as Row[]
    setRows(loaded)
    return loaded
  }
  const clearSelection = (): void => { setSelected(null); setPendingInventoryId(undefined); setHasDirtyRecord(false); setDirtySections([]); saveActiveRecord.current = null }
  const requestLeave = (action: () => void | Promise<void>): void => {
    if (!hasDirtyRecord) { void action(); return }
    setPendingLeave(() => action)
    setClosePrompt(true)
  }
  const navigate = (next: ViewId): void => requestLeave(() => { setView(next); clearSelection(); void loadRows(next) })

  useEffect(() => {
    void Promise.all([loadMetrics(), loadRows(view)]).catch((error: Error) => setNotice({ kind: 'error', text: error.message }))
    void window.sciLoom.uiState?.get().then((state) => setSidebarCollapsed(state.sidebarCollapsed)).catch(() => undefined)
    void window.sciLoom.workspace.indexState?.().then(setIndexState).catch(() => undefined)
    const unsubscribe = window.sciLoom.workspace.onIndexState?.(setIndexState) ?? (() => undefined)
    const unsubscribeClose = window.sciLoom.windowControls.onCloseRequest?.(() => {
      if (hasDirtyRecord) setClosePrompt(true)
      else void window.sciLoom.windowControls.respondClose?.('discard')
    }) ?? (() => undefined)
    void window.sciLoom.windowControls.isMaximized().then(setMaximized)
    const unsubscribeMaximized = window.sciLoom.windowControls.onMaximizedChange(setMaximized)
    return () => { unsubscribe(); unsubscribeMaximized(); unsubscribeClose() }
  }, [hasDirtyRecord])
  useEffect(() => { mainRef.current?.focus() }, [view])
  useEffect(() => {
    if (!search.trim() || !window.sciLoom.workspace.search) { setSearchRows([]); return }
    const timer = window.setTimeout(() => void window.sciLoom.workspace.search(search.trim()).then((hits) => setSearchRows(hits as unknown as Row[])).catch((error: Error) => setNotice({ kind: 'error', text: error.message })), 220)
    return () => window.clearTimeout(timer)
  }, [search])
  useEffect(() => {
    const listener = (event: globalThis.KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        document.querySelector<HTMLInputElement>('.global-search input')?.focus()
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's' && saveActiveRecord.current) {
        event.preventDefault()
        void saveActiveRecord.current()
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'b') { event.preventDefault(); toggleSidebar() }
    }
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [])

  const refresh = async (): Promise<void> => { setLoading(true); try { await loadRows(view); await loadMetrics(); setNotice({ kind: 'success', text: '数据库已重新载入' }) } catch (error) { setNotice({ kind: 'error', text: (error as Error).message }) } finally { setLoading(false) } }
  const openRowUnsafe = async (row: Row, inventoryId?: string): Promise<void> => {
    try {
      const isSample = ['质粒', '引物', '蛋白', '菌株', '细胞', '其他样品'].includes(row.recordType)
      const isReagent = row.recordType === '通用试剂'
      const isInventory = row.recordType === '商品试剂' || row.recordType === '配制记录'
      if (isReagent && inventoryId && window.sciLoom.reagents?.get) {
        const parent = await window.sciLoom.reagents.get(row.id)
        setPendingInventoryId(inventoryId)
        setSelected(parent)
        return
      }
      if (isInventory && window.sciLoom.reagentInventory?.get && window.sciLoom.reagents?.get) {
        const inventory = await window.sciLoom.reagentInventory.get({ recordType: row.recordType, recordId: row.id })
        const relation = Array.isArray(inventory.record.对应试剂) ? inventory.record.对应试剂[0] : inventory.record.对应试剂
        const parentId = String(relation ?? '').match(/REA-\d{3}/)?.[0]
        if (!parentId) throw new Error('库存记录缺少有效的父级试剂关系')
        const parent = await window.sciLoom.reagents.get(parentId)
        setPendingInventoryId(inventoryId ?? row.id)
        setSelected(parent)
        return
      }
      setPendingInventoryId(undefined)
      setSelected(await (isSample && window.sciLoom.samples?.get ? window.sciLoom.samples.get(row.id) : isReagent && window.sciLoom.reagents?.get ? window.sciLoom.reagents.get(row.id) : recordApi().get(row.path)))
    } catch (error) { setNotice({ kind: 'error', text: (error as Error).message }) }
  }
  const openRow = async (row: Row, inventoryId?: string): Promise<void> => { requestLeave(() => openRowUnsafe(row, inventoryId)) }
  const searchKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (!searchRows.length) return
    if (event.key === 'ArrowDown') { event.preventDefault(); setSearchIndex((index) => (index + 1) % searchRows.length) }
    if (event.key === 'ArrowUp') { event.preventDefault(); setSearchIndex((index) => (index - 1 + searchRows.length) % searchRows.length) }
    if (event.key === 'Escape') { setSearch(''); setSearchRows([]) }
    if (event.key === 'Enter') { event.preventDefault(); void openRow(searchRows[searchIndex]); setSearch(''); setSearchRows([]) }
  }
  const current = navigation.find((item) => item.id === view) ?? navigation[0]
  const resolveLeave = async (decision: 'save' | 'discard' | 'cancel'): Promise<void> => {
    if (decision === 'cancel') { setClosePrompt(false); setPendingLeave(null); return }
    if (decision === 'save' && !(await saveActiveRecord.current?.() ?? false)) return
    const action = pendingLeave
    setClosePrompt(false)
    setPendingLeave(null)
    if (action) { await action(); return }
    await window.sciLoom.windowControls.respondClose?.(decision)
  }

  return <div className={maximized ? 'app-viewport maximized' : 'app-viewport'}><a className="skip-link" href="#main-content">跳到主要内容</a><div className={sidebarCollapsed ? 'app-shell sidebar-collapsed' : 'app-shell'}>
    <WindowTitlebar maximized={maximized} />
    <aside className="app-sidebar"><div className="brand"><span className="brand-mark">S</span><span className="brand-copy"><b>SciLoom</b><small>科研数据工作台</small></span><button className="icon-button sidebar-toggle" aria-label={sidebarCollapsed ? '展开侧栏' : '收起侧栏'} title={sidebarCollapsed ? '展开侧栏' : '收起侧栏'} onClick={toggleSidebar}>{sidebarCollapsed ? <PanelRight size={16} /> : <PanelRight size={16} />}</button></div><nav className="primary-nav" aria-label="科研模块">{navigation.filter((item) => item.id !== 'settings').map((item) => <button key={item.id} className={view === item.id ? 'nav-item active' : 'nav-item'} aria-current={view === item.id ? 'page' : undefined} aria-label={item.label} title={sidebarCollapsed ? item.label : undefined} onClick={() => navigate(item.id)}>{navigationIcon(item.id)}<span className="nav-label">{item.label}</span></button>)}</nav><div className="sidebar-utility"><button className={view === 'settings' ? 'nav-item active' : 'nav-item'} aria-current={view === 'settings' ? 'page' : undefined} aria-label="设置" title={sidebarCollapsed ? '设置' : undefined} onClick={() => navigate('settings')}>{navigationIcon('settings')}<span className="nav-label">设置</span></button></div></aside>
    <div className="app-frame"><header className="topbar"><div className="topbar-context"><span className="eyebrow">SCIENCE WORKSPACE</span><b>{current.label}</b></div><label className="global-search"><Search size={17} aria-hidden="true" /><span className="sr-only">搜索结构化科研记录</span><input role="combobox" aria-label="搜索结构化科研记录" aria-autocomplete="list" aria-expanded={searchRows.length > 0} value={search} onChange={(event) => { setSearch(event.target.value); setSearchIndex(0) }} onKeyDown={searchKeyDown} placeholder="搜索编号、标题、标签或字段" />{searchRows.length > 0 && <div className="search-popover" role="listbox">{searchRows.map((row, index) => <button role="option" aria-selected={index === searchIndex} className={index === searchIndex ? 'search-result active' : 'search-result'} key={`${row.path}-${index}`} onMouseDown={(event) => event.preventDefault()} onClick={() => { void openRow(row); setSearch(''); setSearchRows([]) }}><span><b>{row.title}</b><small>{row.recordType} · {row.id}</small></span></button>)}</div>}</label><button className="icon-button reload" aria-label="重新载入数据库" onClick={() => void refresh()} disabled={loading}><RefreshCw size={17} className={loading ? 'spin' : undefined} /></button></header>
      <main ref={mainRef} id="main-content" className="main-content" tabIndex={-1}>{indexState.phase === 'scanning' && <div className="index-banner" role="status">正在扫描 V1 数据：{indexState.scanned}/{indexState.total}</div>}{view === 'workbench' ? <Workbench metrics={metrics} onNavigate={navigate} rows={rows} onOpen={openRow} /> : view === 'settings' ? <Settings metrics={metrics} onRefresh={refresh} /> : <ModulePage view={view} rows={rows} selected={selected} pendingInventoryId={pendingInventoryId} onOpen={openRow} onCreate={async (input) => {
        const title = input.title?.trim() || `新建${navigation.find((item) => item.id === view)?.label ?? '记录'}`
        const api = recordApi()
        let created: any
        if (view === 'protocols' && window.sciLoom.protocolV1) created = await window.sciLoom.protocolV1.create(title, input.kind ? [input.kind] : [])
        else if (view === 'experiments' && window.sciLoom.experimentV1) created = await window.sciLoom.experimentV1.createPlan({ title, objective: input.objective })
        else if (view === 'samples' && window.sciLoom.samples) created = await window.sciLoom.samples.create({ type: input.sampleType || '质粒', name: title })
        else if (view === 'reagents' && window.sciLoom.reagents) created = await window.sciLoom.reagents.create({ name: title, fields: { 用途: input.use ?? '', 配方与组分: input.formula ?? '', 标签: [] } })
        else created = await api.create(viewRecordTypes[view][0] as V1RecordType, { title })
        const loaded = await loadRows(view)
        await loadMetrics()
        const createdId = String(created?.record?.方案编号 ?? created?.record?.计划编号 ?? created?.record?.样品编号 ?? created?.record?.试剂编号 ?? created?.record?.产品编号 ?? created?.方案编号 ?? created?.计划编号 ?? '')
        const createdRow = loaded.find((row) => row.id === createdId)
        if (createdRow) await openRow(createdRow)
        setNotice({ kind: 'success', text: '记录已创建' })
       }} onClose={() => requestLeave(clearSelection)} onNotify={setNotice} onDirtyChange={handleDirtyChange} registerSave={(save) => { saveActiveRecord.current = save }} onRefresh={async () => { await loadRows(view) }} />}</main>
    </div>
     </div>{closePrompt && <div className="close-dialog-backdrop" role="presentation"><section className="close-dialog" role="dialog" aria-modal="true" aria-labelledby="close-dialog-title"><h2 id="close-dialog-title">存在未保存修改</h2><p>未保存分区：{dirtySections.length ? dirtySections.join('、') : '记录字段'}</p><p>请选择关闭窗口、切换记录或离开模块时的处理方式。</p><div className="close-dialog-actions"><button className="button secondary" onClick={() => void resolveLeave('cancel')}>取消</button><button className="button secondary" onClick={() => void resolveLeave('discard')}>放弃修改</button><button className="button primary" onClick={() => void resolveLeave('save')}>保存并继续</button></div></section></div>}{notice && <div className={`toast ${notice.kind}`} role="status"><span>{notice.kind === 'success' ? <Check size={18} /> : <AlertTriangle size={18} />}</span>{notice.text}<button onClick={() => setNotice(null)} aria-label="关闭通知"><X size={16} /></button></div>}</div>
}

function WindowTitlebar({ maximized }: { maximized: boolean }): JSX.Element { return <div className="window-titlebar"><div className="window-drag-region">SciLoom V1</div><div className="window-controls"><button aria-label="最小化窗口" onClick={() => void window.sciLoom.windowControls.minimize()}><Minus size={16} /></button><button aria-label={maximized ? '还原窗口' : '最大化窗口'} onClick={() => void window.sciLoom.windowControls.toggleMaximize()}>{maximized ? <PanelRight size={14} /> : <Square size={13} />}</button><button className="window-close" aria-label="关闭窗口" onClick={() => void window.sciLoom.windowControls.close()}><X size={17} /></button></div></div> }

function Workbench({ metrics, onNavigate, rows, onOpen }: { metrics: Metrics; onNavigate: (view: ViewId) => void; rows: Row[]; onOpen: (row: Row) => Promise<void> }): JSX.Element {
  return <section className="page" aria-labelledby="workbench-heading"><header className="page-heading"><div><span className="eyebrow">TODAY AT A GLANCE</span><h1 id="workbench-heading">工作台</h1><p>把今天需要处理的科研信息集中在一个清晰的入口。</p></div><button className="button primary" onClick={() => onNavigate('experiments')}><FilePlus2 size={16} />新建实验计划</button></header><div className="metric-grid"><Metric label="今日待办" value={metrics.todayTasks} hint="进入工作台任务" onClick={() => onNavigate('workbench')} /><Metric label="未完成实验" value={metrics.unfinishedExperiments} hint="查看实验计划" onClick={() => onNavigate('experiments')} /><Metric label="待读文献" value={metrics.unreadLiterature} hint="进入文献模块" onClick={() => onNavigate('literature')} /><Metric label="七日内到期商品" value={metrics.expiringProducts} hint="检查有效期" onClick={() => onNavigate('reagents')} /></div><div className="dashboard-grid"><section className="surface"><div className="section-title"><div><span className="eyebrow">RECENT RECORDS</span><h2>最近记录</h2></div><span className="count-badge">{metrics.totalRecords}</span></div>{rows.length ? <div className="record-list">{rows.slice(0, 6).map((row) => <button key={row.path} className="record-row" onClick={() => void onOpen(row)}><span className="record-type">{row.recordType}</span><span className="record-copy"><b>{row.title}</b><small>{row.id} · {row.updatedAt ?? '尚无更新日期'}</small></span><span className="status-chip">{row.status ?? '可用'}</span></button>)}</div> : <EmptyState text="启动扫描后，最近记录会显示在这里。" />}</section><section className="surface quick-actions"><div className="section-title"><div><span className="eyebrow">QUICK ACCESS</span><h2>快速创建</h2></div></div><button onClick={() => onNavigate('protocols')}>实验方案</button><button onClick={() => onNavigate('samples')}>样品</button><button onClick={() => onNavigate('reagents')}>试剂</button><button onClick={() => onNavigate('literature')}>文献</button></section></div></section>
}

function Metric({ label, value, hint, onClick }: { label: string; value: number; hint: string; onClick: () => void }): JSX.Element { return <button className="metric-card" onClick={onClick}><span className="eyebrow">{label}</span><strong>{value}</strong><small>{hint}</small></button> }

function ModulePage({ view, rows, selected, pendingInventoryId, onOpen, onCreate, onClose, onNotify, onDirtyChange, registerSave, onRefresh }: { view: Exclude<ViewId, 'workbench' | 'settings'>; rows: Row[]; selected: Detail | null; pendingInventoryId?: string; onOpen: (row: Row, inventoryId?: string) => Promise<void>; onCreate: (input: CreateInput) => Promise<void>; onClose: () => void; onNotify: (notice: Notice) => void; onDirtyChange: (dirty: boolean, sections?: string[]) => void; registerSave: (save: () => Promise<boolean>) => void; onRefresh: () => Promise<void> }): JSX.Element {
  const [filter, setFilter] = useState('')
  const [sampleTypeFilter, setSampleTypeFilter] = useState('')
  const [sampleStatusFilter, setSampleStatusFilter] = useState('')
  const [sampleLocationFilter, setSampleLocationFilter] = useState('')
  const [sampleTagFilter, setSampleTagFilter] = useState('')
  const [reagentStockFilter, setReagentStockFilter] = useState('')
  const [reagentExpiryFilter, setReagentExpiryFilter] = useState('')
  const [createOpen, setCreateOpen] = useState(false)
  const filtered = useMemo(() => rows.filter((row) => {
    const matchesText = `${row.title} ${row.id} ${row.recordType} ${row.use ?? ''} ${(row.tags ?? []).join(' ')}`.toLowerCase().includes(filter.toLowerCase())
    if (!matchesText) return false
    if (view === 'samples') return (!sampleTypeFilter || row.recordType === sampleTypeFilter) && (!sampleStatusFilter || row.status === sampleStatusFilter) && (!sampleLocationFilter || row.location === sampleLocationFilter) && (!sampleTagFilter || (row.tags ?? []).includes(sampleTagFilter))
    if (view === 'reagents') return (!reagentStockFilter || (reagentStockFilter === 'commercial' ? (row.commercialCount ?? 0) > 0 : reagentStockFilter === 'prepared' ? (row.preparedCount ?? 0) > 0 : reagentStockFilter === 'available' ? (row.availableCount ?? 0) > 0 : true)) && (!reagentExpiryFilter || (reagentExpiryFilter === 'expiring' ? (row.expiringCount ?? 0) > 0 : (row.expiringCount ?? 0) === 0))
    return true
  }), [rows, filter, view, sampleTypeFilter, sampleStatusFilter, sampleLocationFilter, sampleTagFilter, reagentStockFilter, reagentExpiryFilter])
  const label = navigation.find((item) => item.id === view)?.label ?? view
  const isSample = selected ? ['质粒', '引物', '蛋白', '菌株', '细胞', '其他样品'].includes(String(selected.record.记录类型 ?? '')) : false
  const isReagent = selected?.record.记录类型 === '通用试剂'
  return <section className="page module-page" aria-labelledby="module-heading"><header className="page-heading"><div><span className="eyebrow">MODULE</span><h1 id="module-heading">{label}</h1><p>{moduleDescription[view]}</p></div><div className="page-heading-actions">{view === 'samples' && <SampleCsvTools onNotify={onNotify} onRefresh={onRefresh} />}{view === 'reagents' && <ReagentCsvTools onNotify={onNotify} onRefresh={onRefresh} />}<button className="button primary" onClick={() => setCreateOpen(true)}><FilePlus2 size={16} />{view === 'reagents' ? '新建试剂品类' : `新建${label}`}</button></div></header>{view === 'data' && <DataWorkspace onNotify={onNotify} />}<div className="module-layout"><section className="surface list-surface"><div className="list-toolbar"><label className="filter-field"><Search size={15} /><span className="sr-only">筛选记录</span><input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder={view === 'reagents' ? '筛选名称、编号、用途或标签' : '筛选记录'} /></label>{view === 'samples' && <><select aria-label="样品类型筛选" value={sampleTypeFilter} onChange={(event) => setSampleTypeFilter(event.target.value)}><option value="">全部类型</option>{sampleTypesUi.map((type) => <option key={type}>{type}</option>)}</select><select aria-label="样品状态筛选" value={sampleStatusFilter} onChange={(event) => setSampleStatusFilter(event.target.value)}><option value="">全部状态</option><option>可用</option><option>不可用</option></select><input aria-label="样品位置筛选" value={sampleLocationFilter} onChange={(event) => setSampleLocationFilter(event.target.value)} placeholder="位置" /><input aria-label="样品标签筛选" value={sampleTagFilter} onChange={(event) => setSampleTagFilter(event.target.value)} placeholder="标签" /></>}{view === 'reagents' && <><select aria-label="库存来源筛选" value={reagentStockFilter} onChange={(event) => setReagentStockFilter(event.target.value)}><option value="">全部库存来源</option><option value="commercial">有商业库存</option><option value="prepared">有自配库存</option><option value="available">有可用库存</option></select><select aria-label="库存到期筛选" value={reagentExpiryFilter} onChange={(event) => setReagentExpiryFilter(event.target.value)}><option value="">全部到期状态</option><option value="expiring">七日内到期</option><option value="not-expiring">无七日内到期</option></select></>}<span className="count-badge">{filtered.length} 条</span></div>{filtered.length ? <VirtualRecordTable rows={filtered as VirtualRecordRow[]} viewId={view} showFilter={false} externalFilters={view === 'samples' ? { type: sampleTypeFilter, status: sampleStatusFilter, location: sampleLocationFilter, tag: sampleTagFilter } : undefined} onExternalFiltersChange={view === 'samples' ? (next) => { setSampleTypeFilter(next.type ?? ''); setSampleStatusFilter(next.status ?? ''); setSampleLocationFilter(next.location ?? ''); setSampleTagFilter(next.tag ?? '') } : undefined} selectedPath={selected?.path} onOpen={(row) => void onOpen(row)} /> : <EmptyState text="没有匹配记录。" />}</section>{selected ? isSample ? <SampleDetailV2 key={`${selected.record.记录类型}:${selected.path}:${selected.hash}`} detail={selected} onClose={onClose} onNotify={onNotify} onDirtyChange={onDirtyChange} registerSave={registerSave} onOpenRelated={onOpen} onRefresh={onRefresh} /> : isReagent ? <ReagentDetail key={`${selected.path}:${selected.hash}:${pendingInventoryId ?? ''}`} detail={selected} initialInventoryId={pendingInventoryId} onClose={onClose} onNotify={onNotify} onDirtyChange={onDirtyChange} registerSave={registerSave} onRefresh={onRefresh} onOpenRelated={onOpen} /> : <RecordDetail detail={selected} onClose={onClose} onNotify={onNotify} onDirtyChange={onDirtyChange} registerSave={registerSave} /> : <section className="surface detail-placeholder"><FolderOpen size={28} /><h2>选择一条记录</h2><p>右侧显示配方、库存、关系和附件。</p></section>}</div>{createOpen && <CreateDialog view={view} onCancel={() => setCreateOpen(false)} onSubmit={async (input) => { await onCreate(input); setCreateOpen(false) }} />}</section>
}

function DataWorkspace({ onNotify }: { onNotify: (notice: Notice) => void }): JSX.Element {
  const [inbox, setInbox] = useState<Array<{ path: string; name: string; size: number; hash: string }>>([])
  const [external, setExternal] = useState<Array<{ sourcePath: string; externalPath: string }>>([])
  const refresh = async (): Promise<void> => {
    try {
      const [nextInbox, nextExternal] = await Promise.all([window.sciLoom.workspace.attachmentsInbox?.(100) ?? Promise.resolve([]), window.sciLoom.workspace.externalPathsList?.(100) ?? Promise.resolve([])])
      setInbox(nextInbox as typeof inbox); setExternal(nextExternal as typeof external)
    } catch (error) { onNotify({ kind: 'error', text: (error as Error).message }) }
  }
  useEffect(() => { void refresh() }, [])
  const importAttachment = async (): Promise<void> => { onNotify({ kind: 'success', text: '请从所属样品或记录详情导入附件' }) }
  return <section className="data-workspace"><div className="surface data-card"><div className="section-title"><div><span className="eyebrow">ATTACHMENT INBOX</span><h2>附件收件箱</h2></div><span className="count-badge">{inbox.length}</span></div><div className="data-actions"><span className="field-hint">附件由所属记录详情统一导入，收件箱仅处理孤立附件。</span><button className="button secondary" onClick={() => void importAttachment()}>查看导入说明</button></div>{inbox.length ? inbox.slice(0, 8).map((item) => <div className="data-row" key={item.path}><span><b>{item.name}</b><small>{item.path} · {Math.round(item.size / 1024)} KB</small></span><span><button className="link-button" onClick={() => void window.sciLoom.attachments?.open(item.path)}>打开</button><button className="link-button danger-text" onClick={() => void window.sciLoom.attachments?.delete({ path: item.path, expectedHash: item.hash }).then(() => { onNotify({ kind: 'success', text: '附件及其正文引用已删除' }); return refresh() })}>删除</button></span></div>) : <p className="empty-inline">当前没有未引用附件。</p>}</div><div className="surface data-card"><div className="section-title"><div><span className="eyebrow">EXTERNAL PATHS</span><h2>外部数据路径</h2></div><span className="count-badge">{external.length}</span></div>{external.length ? external.slice(0, 8).map((item) => <div className="data-row" key={`${item.sourcePath}-${item.externalPath}`}><span><b>{item.externalPath}</b><small>来源：{item.sourcePath}</small></span><span className="status-chip">需检查</span></div>) : <p className="empty-inline">暂无外部数据路径。</p>}</div></section>
}

function CreateDialog({ view, onCancel, onSubmit }: { view: Exclude<ViewId, 'workbench' | 'settings'>; onCancel: () => void; onSubmit: (input: CreateInput) => Promise<void> }): JSX.Element {
  const [input, setInput] = useState<CreateInput>({ sampleType: '质粒' })
  const [saving, setSaving] = useState(false)
  const submit = async (): Promise<void> => { setSaving(true); try { await onSubmit(input) } finally { setSaving(false) } }
  const update = (key: keyof CreateInput, value: string): void => setInput((current) => ({ ...current, [key]: value }))
  return <div className="dialog-backdrop" role="presentation">
    <section className="create-dialog" role="dialog" aria-modal="true" aria-labelledby="create-dialog-title">
      <header><div><span className="eyebrow">CREATE RECORD</span><h2 id="create-dialog-title">新建{navigation.find((item) => item.id === view)?.label ?? '记录'}</h2></div><button className="icon-button" aria-label="关闭新建弹窗" onClick={onCancel}><X size={17} /></button></header>
      <div className="create-form">
        <label>名称或标题<input autoFocus value={input.title ?? ''} onChange={(event) => update('title', event.target.value)} placeholder="输入名称" /></label>
        {view === 'samples' && <label>样品类型<select value={input.sampleType} onChange={(event) => update('sampleType', event.target.value)}>{['质粒', '引物', '蛋白', '菌株', '细胞', '其他样品'].map((type) => <option key={type}>{type}</option>)}</select></label>}
        {view === 'reagents' && <><label>用途<textarea value={input.use ?? ''} onChange={(event) => update('use', event.target.value)} placeholder="记录主要用途和实验角色" /></label><label>配方与组分<textarea value={input.formula ?? ''} onChange={(event) => update('formula', event.target.value)} placeholder="自由填写配方、组分、比例或注意事项" /></label></>}
        {view === 'experiments' && <label>实验目标<textarea value={input.objective ?? ''} onChange={(event) => update('objective', event.target.value)} /></label>}
        {view === 'protocols' && <label>主分类<input value={input.kind ?? ''} onChange={(event) => update('kind', event.target.value)} placeholder="如 PCR、克隆" /></label>}
      </div>
      <footer><button className="button secondary" onClick={onCancel}>取消</button><button className="button primary" disabled={saving || !input.title?.trim()} onClick={() => void submit()}>{saving ? '创建中…' : '创建记录'}</button></footer>
    </section>
  </div>
}

type SampleType = '质粒' | '引物' | '蛋白' | '菌株' | '细胞' | '其他样品'
type SampleAttachmentItem = { path: string; name: string; extension: string; size: number; hash: string; modifiedAt: number; role: string; roles: string[]; references: number; referenceDetails?: Array<{ sourcePath: string; section: string; eventGuid?: string; form: string; sourceHash: string }>; eventGuid?: string; eventGuids: string[]; description?: string }
type SampleEvent = { 事件GUID: string; 日期: string; 方法?: string; 来源实验?: string; 结果?: string; 浓度或初始量?: string | number; 位置?: string; 备注?: string; 附件?: Array<{ 路径: string; 用途: string; 说明?: string }> }

const sampleTypesUi: SampleType[] = ['质粒', '引物', '蛋白', '菌株', '细胞', '其他样品']
const sampleId = (record: Record<string, unknown>): string => String(record.样品编号 ?? '')
const sampleReferenceList = (value: unknown): Array<{ 路径: string; 用途: string; 说明?: string }> => Array.isArray(value) ? value.flatMap((item) => typeof item === 'string' ? [{ 路径: item, 用途: 'general' }] : item && typeof item === 'object' && typeof (item as Record<string, unknown>).路径 === 'string' ? [{ 路径: String((item as Record<string, unknown>).路径), 用途: String((item as Record<string, unknown>).用途 ?? 'general'), 说明: String((item as Record<string, unknown>).说明 ?? '') }] : []) : []

function SampleCsvTools({ onNotify, onRefresh }: { onNotify: (notice: Notice) => void; onRefresh: () => Promise<void> }): JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null)
  const [report, setReport] = useState<{ total?: number; created?: number; skipped?: number; rows?: Array<{ row: number; status: string; id?: string; field?: string; reason?: string }> } | null>(null)
  const downloadTemplate = async (): Promise<void> => {
    try {
      const content = await window.sciLoom.samples?.csvTemplate?.() ?? ''
      downloadText('样品导入模板.csv', content, 'text/csv;charset=utf-8')
    } catch (error) { onNotify({ kind: 'error', text: (error as Error).message }) }
  }
  const importCsv = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
      const file = event.target.files?.[0]
      event.target.value = ''
      if (!file) return
      try {
        const csv = await file.text()
        const nextReport = await window.sciLoom.samples?.importCsv?.(csv)
      const parsed = nextReport as { created?: number; skipped?: number; rows?: Array<{ row: number; status: string; id?: string; field?: string; reason?: string }> } | undefined
      setReport(parsed ? { ...parsed, total: (parsed.created ?? 0) + (parsed.skipped ?? 0) } : null)
      onNotify({ kind: 'success', text: `样品 CSV 已处理：创建 ${parsed?.created ?? 0} 条，跳过 ${parsed?.skipped ?? 0} 条` })
      await onRefresh()
    } catch (error) { onNotify({ kind: 'error', text: (error as Error).message }) }
  }
  const exportReport = (): void => { if (!report?.rows?.length) return; const lines = ['行号,状态,编号,字段,原因', ...report.rows.map((row) => [row.row, row.status, row.id ?? '', row.field ?? '', row.reason ?? ''].map((value) => `"${String(value).replaceAll('"', '""')}"`).join(','))]; downloadText('样品导入报告.csv', `\uFEFF${lines.join('\n')}\n`, 'text/csv;charset=utf-8') }
  return <div className="sample-csv-tools"><input ref={inputRef} type="file" accept=".csv,text/csv" className="sr-only" onChange={(event) => void importCsv(event)} /><button className="button secondary" onClick={() => void downloadTemplate()}><Download size={15} />CSV 模板</button><button className="button secondary" onClick={() => inputRef.current?.click()}><Upload size={15} />导入 CSV</button>{report && <details className="sample-csv-report"><summary>查看导入报告（创建 {report.created ?? 0}，跳过 {report.skipped ?? 0}）</summary><button className="button secondary" onClick={exportReport}>导出报告</button><div className="table-scroll"><table><thead><tr><th>行号</th><th>状态</th><th>编号</th><th>字段</th><th>原因</th></tr></thead><tbody>{(report.rows ?? []).map((row) => <tr key={`${row.row}-${row.id ?? row.reason}`}><td>{row.row}</td><td>{row.status}</td><td>{row.id ?? '—'}</td><td>{row.field ?? '—'}</td><td>{row.reason ?? '—'}</td></tr>)}</tbody></table></div></details>}</div>
}

function ReagentCsvTools({ onNotify, onRefresh }: { onNotify: (notice: Notice) => void; onRefresh: () => Promise<void> }): JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null)
  const [report, setReport] = useState<{ created?: number; matched?: number; skipped?: number; rows?: Array<{ row: number; status: string; id?: string; field?: string; reason?: string }> } | null>(null)
  const importCsv = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    try {
      const result = await window.sciLoom.reagents?.importCsv(await file.text()) as typeof report
      setReport(result)
      onNotify({ kind: 'success', text: `试剂 CSV 已处理：创建 ${result?.created ?? 0} 条，匹配 ${result?.matched ?? 0} 条，跳过 ${result?.skipped ?? 0} 条` })
      await onRefresh()
    } catch (error) { onNotify({ kind: 'error', text: (error as Error).message }) }
  }
  const downloadTemplate = async (): Promise<void> => { const content = await window.sciLoom.reagents?.csvTemplate() ?? ''; downloadText('试剂导入模板.csv', content, 'text/csv;charset=utf-8') }
  const exportReport = (): void => {
    if (!report?.rows?.length) return
    const lines = ['行号,状态,编号,字段,原因', ...report.rows.map((row) => [row.row, row.status, row.id ?? '', row.field ?? '', row.reason ?? ''].map((value) => `"${String(value).replaceAll('"', '""')}"`).join(','))]
    downloadText('试剂导入报告.csv', `\uFEFF${lines.join('\n')}\n`, 'text/csv;charset=utf-8')
  }
  return <div className="sample-csv-tools"><input ref={inputRef} type="file" accept=".csv,text/csv" className="sr-only" onChange={(event) => void importCsv(event)} /><button className="button secondary" onClick={() => void downloadTemplate()}><Download size={15} />CSV 模板</button><button className="button secondary" onClick={() => inputRef.current?.click()}><Upload size={15} />导入 CSV</button>{report && <details className="sample-csv-report"><summary>查看导入报告</summary><button className="button secondary" onClick={exportReport}>导出报告</button><div className="table-scroll"><table><thead><tr><th>行号</th><th>状态</th><th>编号</th><th>字段</th><th>原因</th></tr></thead><tbody>{(report.rows ?? []).map((row) => <tr key={`${row.row}-${row.id ?? row.reason}`}><td>{row.row}</td><td>{row.status}</td><td>{row.id ?? '—'}</td><td>{row.field ?? '—'}</td><td>{row.reason ?? '—'}</td></tr>)}</tbody></table></div></details>}</div>
}

type ReagentAttachmentItem = { path: string; name: string; extension: string; size: number; hash: string; modifiedAt: number; references: number; description?: string }
type ReagentInventoryRow = { path: string; title: string; recordType: string; id: string; status?: string; location?: string; updatedAt?: string; parentId: string; inventoryType: 'commercial' | 'prepared'; expiryState: string; 配方快照?: string }

function ReagentTagInput({ value, onChange, onSuggest }: { value: string[]; onChange: (next: string[]) => void; onSuggest: (prefix: string) => Promise<string[]> }): JSX.Element {
  const [draft, setDraft] = useState('')
  const [composing, setComposing] = useState(false)
  const [suggestions, setSuggestions] = useState<string[]>([])
  const add = (candidate = draft): void => {
    const tag = candidate.trim()
    if (!tag || value.includes(tag)) { setDraft(''); setSuggestions([]); return }
    onChange([...value, tag]); setDraft(''); setSuggestions([])
  }
  return <div className="tag-editor"><div className="tag-chips">{value.map((tag) => <span className="tag-chip" key={tag}>{tag}<button type="button" aria-label={`删除标签 ${tag}`} onClick={() => onChange(value.filter((item) => item !== tag))}>×</button></span>)}</div><div className="tag-input-row"><input value={draft} placeholder="输入标签后按 Enter" onCompositionStart={() => setComposing(true)} onCompositionEnd={(event) => { setComposing(false); setDraft(event.currentTarget.value) }} onChange={(event) => { setDraft(event.target.value); void onSuggest(event.target.value).then(setSuggestions).catch(() => setSuggestions([])) }} onKeyDown={(event) => { if (event.key === 'Enter' && !composing) { event.preventDefault(); add() } }} /><button type="button" className="button secondary" onClick={() => add()}>添加</button></div>{suggestions.length > 0 && <div className="tag-suggestions" role="listbox">{suggestions.map((suggestion) => <button type="button" key={suggestion} onMouseDown={(event) => event.preventDefault()} onClick={() => add(suggestion)}>{suggestion}</button>)}</div>}</div>
}

function ReagentAttachments({ recordType, recordId, expectedHash, onNotify, onSaved, disabled = false }: { recordType: '通用试剂' | '商品试剂' | '配制记录'; recordId: string; expectedHash: string; onNotify: (notice: Notice) => void; onSaved: (nextHash?: string) => void; disabled?: boolean }): JSX.Element {
  const [items, setItems] = useState<ReagentAttachmentItem[]>([])
  const [loading, setLoading] = useState(true)
  const request = useRef(0)
  const load = useCallback(async (): Promise<void> => {
    const current = ++request.current
    setLoading(true)
    try {
      const result = await window.sciLoom.attachments?.listForRecord({ recordType, recordId })
      const ownerKey = `${recordType}:${recordId}`
      if (current === request.current && result?.ownerKey === ownerKey && (!result.recordHash || result.recordHash === expectedHash)) setItems((result.items ?? []) as ReagentAttachmentItem[])
    } catch (error) { onNotify({ kind: 'error', text: (error as Error).message }) } finally { if (current === request.current) setLoading(false) }
  }, [expectedHash, recordId, recordType, onNotify])
  useEffect(() => { void load() }, [load, expectedHash])
  const importFiles = async (): Promise<void> => {
    try {
      const files = await window.sciLoom.attachments?.chooseMany()
      if (!files?.length) return
      const owner = recordType === '通用试剂' ? 'reagent' : recordType === '商品试剂' ? 'commercialInventory' : 'preparedInventory'
      const result = await window.sciLoom.attachments?.importMany({ sourceTokens: files.map((file) => file.token), target: { owner, recordId }, expectedHash }) as { envelope?: { hash?: string } } | undefined
      onSaved(result?.envelope?.hash); onNotify({ kind: 'success', text: `已导入 ${files.length} 个附件` }); await load()
    } catch (error) { onNotify({ kind: 'error', text: (error as Error).message }) }
  }
  const remove = async (item: ReagentAttachmentItem): Promise<void> => {
    try {
      const plan = await window.sciLoom.attachments?.prepareDelete({ path: item.path, expectedHash: item.hash }) as { token?: string; references?: string[]; ambiguous?: string[] } | undefined
      if (!plan?.token) return
      if (plan.ambiguous?.length) throw new Error(`附件存在歧义引用，无法删除：${plan.ambiguous.join('、')}`)
      const referenceText = plan.references?.length ? `\n引用记录：${plan.references.join('、')}` : '\n当前没有已索引引用。'
      if (!window.confirm(`确认删除附件“${item.name}”？${referenceText}`)) return
      await window.sciLoom.attachments?.confirmDelete({ token: plan.token, confirmation: '确认删除附件' })
      const owner = recordType === '通用试剂' ? await window.sciLoom.reagents?.get(recordId) : await window.sciLoom.reagentInventory?.get({ recordType, recordId })
      onSaved(owner?.hash)
      onNotify({ kind: 'success', text: '附件及引用已删除' })
      await load()
    } catch (error) { onNotify({ kind: 'error', text: (error as Error).message }) }
  }
  return <section className="detail-section"><div className="section-title"><div><span className="eyebrow">ATTACHMENTS</span><h3>附件</h3></div><div><button className="button secondary" disabled={disabled} title={disabled ? '保存当前修改后可导入附件' : undefined} onClick={() => void importFiles()}><Upload size={15} />导入附件</button>{disabled && <small className="field-hint">保存当前修改后可导入附件</small>}</div></div>{loading ? <div className="attachment-skeleton" role="status">正在加载附件…</div> : items.length ? <div className="attachment-list">{items.map((item) => <div className="attachment-row" key={item.path}><span><b>{item.name}</b><small>{item.extension.toUpperCase()} · {Math.ceil(item.size / 1024)} KB · 全库引用 {item.references}</small></span><span><button className="link-button" onClick={() => void window.sciLoom.attachments?.open(item.path)}>打开</button><button className="link-button danger-text" disabled={disabled} onClick={() => void remove(item)}>删除</button></span></div>)}</div> : <p className="empty-inline">暂无附件。</p>}</section>
}

function ReagentInventoryCreateDialog({ mode, reagentId, reagentName, onCancel, onCreated, onNotify }: { mode: 'commercial' | 'prepared'; reagentId: string; reagentName: string; onCancel: () => void; onCreated: () => Promise<void>; onNotify: (notice: Notice) => void }): JSX.Element {
  const [name, setName] = useState(reagentName)
  const [manufacturer, setManufacturer] = useState('')
  const [catalogNumber, setCatalogNumber] = useState('')
  const [batch, setBatch] = useState('')
  const [date, setDate] = useState(localDateValue())
  const [volume, setVolume] = useState('1')
  const [volumeUnit, setVolumeUnit] = useState<'µL' | 'mL' | 'L'>('mL')
  const [location, setLocation] = useState('')
  const [expiry, setExpiry] = useState('')
  const [saving, setSaving] = useState(false)
  const submit = async (): Promise<void> => {
    setSaving(true)
    try {
      if (mode === 'commercial') await window.sciLoom.reagentInventory?.createCommercial({ reagentId, name, manufacturer, catalogNumber, batch, location, expiry })
      else await window.sciLoom.reagentInventory?.createPrepared({ reagentId, name, date, volume: Number(volume), volumeUnit, location, expiry })
      onNotify({ kind: 'success', text: (mode === 'commercial' ? '商业库存' : '自配库存') + '已创建' })
      await onCreated()
      onCancel()
    } catch (error) { onNotify({ kind: 'error', text: error instanceof Error ? error.message : String(error) }) } finally { setSaving(false) }
  }
  return <div className="dialog-backdrop" role="presentation"><section className="create-dialog inventory-dialog" role="dialog" aria-modal="true" aria-labelledby="inventory-create-title"><header><div><span className="eyebrow">STOCK</span><h2 id="inventory-create-title">新建{mode === 'commercial' ? '商业库存' : '自配库存'}</h2></div><button className="icon-button" aria-label="关闭库存弹窗" onClick={onCancel}><X size={17} /></button></header><div className="create-form"><label>库存名称<input autoFocus value={name} onChange={(event) => setName(event.target.value)} /></label>{mode === 'commercial' ? <><label>厂家<input value={manufacturer} onChange={(event) => setManufacturer(event.target.value)} /></label><label>货号<input value={catalogNumber} onChange={(event) => setCatalogNumber(event.target.value)} /></label><label>批号<input value={batch} onChange={(event) => setBatch(event.target.value)} /></label></> : <><label>配制日期<input type="date" value={date} onChange={(event) => setDate(event.target.value)} /></label><div className="form-grid"><label>体积<input type="number" min="0" step="any" value={volume} onChange={(event) => setVolume(event.target.value)} /></label><label>体积单位<select value={volumeUnit} onChange={(event) => setVolumeUnit(event.target.value as 'µL' | 'mL' | 'L')}><option>µL</option><option>mL</option><option>L</option></select></label></div></>}<div className="form-grid"><label>位置<input value={location} onChange={(event) => setLocation(event.target.value)} /></label><label>有效期<input type="date" value={expiry} onChange={(event) => setExpiry(event.target.value)} /></label></div></div><footer><button className="button secondary" onClick={onCancel}>取消</button><button className="button primary" disabled={saving} onClick={() => void submit()}>{saving ? '保存中…' : '创建库存'}</button></footer></section></div>
}

function ReagentInventoryEditor({ detail, onNotify, onSaved, onDeleted }: { detail: Detail; onNotify: (notice: Notice) => void; onSaved: (detail: Detail) => Promise<void>; onDeleted: () => Promise<void> }): JSX.Element {
  const [envelope, setEnvelope] = useState(detail)
  const recordType = String(detail.record.记录类型) as '商品试剂' | '配制记录'
  const recordId = String(detail.record.产品编号 ?? detail.record.配制编号 ?? '')
  const [values, setValues] = useState<Record<string, unknown>>({ 名称: detail.record.名称 ?? '', 厂家: detail.record.厂家 ?? '', 货号: detail.record.货号 ?? '', 批号: detail.record.批号 ?? '', 日期: detail.record.日期 ?? '', 体积: detail.record.体积 ?? 1, 体积单位: detail.record.体积单位 ?? 'mL', 位置: detail.record.位置 ?? '', 有效期: detail.record.有效期 ?? '', 状态: detail.record.状态 ?? '可用', 备注: detail.record.备注 ?? '', 正文: detail.body })
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const update = (key: string, value: unknown): void => { setValues((current) => ({ ...current, [key]: value })); setDirty(true) }
  const save = async (): Promise<void> => {
    setSaving(true)
    try {
      const result = await window.sciLoom.reagentInventory?.saveSections({ recordType, recordId, values, expectedHash: envelope.hash }) as (Detail & { conflict?: boolean }) | undefined
      if (!result || result.conflict) throw new Error('库存保存冲突，请重新载入后再试')
      setEnvelope(result); setDirty(false); await onSaved(result); onNotify({ kind: 'success', text: '库存已保存' })
    } catch (error) { onNotify({ kind: 'error', text: error instanceof Error ? error.message : String(error) }) } finally { setSaving(false) }
  }
  const trash = async (): Promise<void> => {
    if (!window.confirm('确定移入回收站：' + String(detail.record.名称 ?? recordId) + '？')) return
    try {
      const plan = await window.sciLoom.reagentInventory?.prepareTrash({ recordType, recordId, expectedHash: envelope.hash }) as { token: string } | undefined
      if (!plan) return
      await window.sciLoom.reagentInventory?.confirmTrash({ token: plan.token })
      onNotify({ kind: 'success', text: '库存已移入回收站' }); await onDeleted()
    } catch (error) { onNotify({ kind: 'error', text: error instanceof Error ? error.message : String(error) }) }
  }
  const changedHash = (nextHash?: string): void => { if (nextHash) setEnvelope((current) => ({ ...current, hash: nextHash })) }
  return <div className="inventory-editor"><div className="section-title"><div><span className="eyebrow">{recordType === '商品试剂' ? 'COMMERCIAL' : 'PREPARED'}</span><h3>{String(detail.record.名称 ?? recordId)}</h3></div><button className="button danger" disabled={dirty || saving} title={dirty ? '保存当前修改后可回收库存' : undefined} onClick={() => void trash()}><Trash2 size={14} />移入回收站</button></div><div className="form-grid"><label>名称<input value={String(values.名称 ?? '')} onChange={(event) => update('名称', event.target.value)} /></label>{recordType === '商品试剂' ? <><label>厂家<input value={String(values.厂家 ?? '')} onChange={(event) => update('厂家', event.target.value)} /></label><label>货号<input value={String(values.货号 ?? '')} onChange={(event) => update('货号', event.target.value)} /></label><label>批号<input value={String(values.批号 ?? '')} onChange={(event) => update('批号', event.target.value)} /></label></> : <><label>配制日期<input type="date" value={String(values.日期 ?? '')} readOnly /><span className="field-hint">配制日期与编号绑定，创建后不可修改。</span></label><label>体积<input type="number" min="0" step="any" value={String(values.体积 ?? '')} onChange={(event) => update('体积', Number(event.target.value))} /></label><label>体积单位<select value={String(values.体积单位 ?? 'mL')} onChange={(event) => update('体积单位', event.target.value)}><option>µL</option><option>mL</option><option>L</option></select></label><label>备注<textarea value={String(values.备注 ?? '')} onChange={(event) => update('备注', event.target.value)} /></label></>}<label>状态<select value={String(values.状态 ?? '可用')} onChange={(event) => update('状态', event.target.value)}><option>可用</option><option>废弃</option></select></label><label>位置<input value={String(values.位置 ?? '')} onChange={(event) => update('位置', event.target.value)} /></label><label>有效期<input type="date" value={String(values.有效期 ?? '')} onChange={(event) => update('有效期', event.target.value)} /></label></div>{recordType === '配制记录' && <div className="readonly-snapshot"><span>配方快照</span><pre>{String(detail.record.配方快照 ?? '（创建时为空）')}</pre></div>}<label>正文<Suspense fallback={<div role="status">正在加载编辑器…</div>}><MarkdownEditor value={String(values.正文 ?? '')} baseline={envelope.body} ariaLabel="库存正文" onChange={(next) => update('正文', next)} /></Suspense></label><div className="inventory-editor-actions"><button className="button primary" disabled={!dirty || saving} onClick={() => void save()}>{saving ? '保存中…' : '保存库存'}</button></div><ReagentAttachments recordType={recordType} recordId={recordId} expectedHash={envelope.hash} onNotify={onNotify} onSaved={changedHash} disabled={dirty || saving} /></div>
}

function ReagentDetail({ detail, initialInventoryId, onClose, onNotify, onDirtyChange, registerSave, onRefresh, onOpenRelated }: { detail: Detail; initialInventoryId?: string; onClose: () => void; onNotify: (notice: Notice) => void; onDirtyChange: (dirty: boolean, sections?: string[]) => void; registerSave: (save: () => Promise<boolean>) => void; onRefresh: () => Promise<void>; onOpenRelated?: (row: Row, inventoryId?: string) => Promise<void> }): JSX.Element {
  const [envelope, setEnvelope] = useState(detail)
  const [record, setRecord] = useState(detail.record)
  const [body, setBody] = useState(detail.body)
  const [active, setActive] = useState<'info' | 'inventory' | 'attachments' | 'relations'>('info')
  const [inventory, setInventory] = useState<ReagentInventoryRow[]>([])
  const [selectedInventory, setSelectedInventory] = useState<Detail | null>(null)
  const [inventoryMode, setInventoryMode] = useState<'commercial' | 'prepared'>('commercial')
  const [inventoryFilter, setInventoryFilter] = useState<'all' | 'commercial' | 'prepared'>('all')
  const [inventoryDialog, setInventoryDialog] = useState(false)
  const [saving, setSaving] = useState(false)
  const [dirtySections, setDirtySections] = useState<string[]>([])
  const [relations, setRelations] = useState<Array<{ direction?: string; sourcePath?: string; sourceRecordId?: string; target: string; field: string; kind: string }>>([])
  const initialInventoryKey = initialInventoryId ?? ''
  const initialInventoryOpened = useRef(false)
  const reagentId = String(record.试剂编号 ?? '')
  const tags = Array.isArray(record.标签) ? record.标签.map(String) : []
  const update = (key: string, value: unknown): void => { setRecord((current) => ({ ...current, [key]: value })); setDirtySections((current) => [...new Set([...current, key === '配方与组分' ? '配方与组分' : '基本信息'])]) }
  const loadInventory = useCallback(async (): Promise<void> => { try { setInventory((await window.sciLoom.reagentInventory?.list({ reagentId })) as ReagentInventoryRow[] ?? []) } catch (error) { onNotify({ kind: 'error', text: (error as Error).message }) } }, [onNotify, reagentId])
  const visibleInventory = inventory.filter((item) => inventoryFilter === 'all' || item.inventoryType === inventoryFilter)
  useEffect(() => { void loadInventory() }, [loadInventory, reagentId])
  useEffect(() => { void Promise.all([window.sciLoom.reagents?.relations({ recordType: '通用试剂', recordId: reagentId }) ?? Promise.resolve([]), window.sciLoom.reagents?.backlinks({ recordType: '通用试剂', recordId: reagentId }) ?? Promise.resolve([])]).then(([forward, backlinks]) => setRelations([...(forward ?? []), ...(backlinks ?? [])] as typeof relations)).catch(() => undefined) }, [reagentId, inventory.length])
  const save = useCallback(async (): Promise<boolean> => {
    if (!dirtySections.length) return true
    setSaving(true)
    try {
      const sections: Array<'basic' | 'formula' | 'body'> = []
      const values: Record<string, unknown> = {}
      if (dirtySections.includes('基本信息')) { sections.push('basic'); values.basic = { 名称: record.名称, 用途: record.用途, 标签: record.标签 } }
      if (dirtySections.includes('配方与组分')) { sections.push('formula'); values.formula = String(record.配方与组分 ?? '') }
      if (dirtySections.includes('正文')) { sections.push('body'); values.body = body }
      const result = await window.sciLoom.reagents?.saveSections({ reagentId, sections, values, expectedHash: envelope.hash }) as Detail & { indexState?: string } | undefined
      if (!result) return false
      setEnvelope(result); setRecord(result.record); setBody(result.body); setDirtySections([]); onDirtyChange(false, []); onNotify({ kind: 'success', text: result.indexState === 'queued' ? '试剂已保存，索引排队重建' : '试剂已保存' }); await loadInventory(); return true
    } catch (error) { onNotify({ kind: 'error', text: (error as Error).message }); return false } finally { setSaving(false) }
  }, [body, dirtySections, envelope.hash, loadInventory, onDirtyChange, onNotify, reagentId, record])
  useEffect(() => { onDirtyChange(dirtySections.length > 0, dirtySections); registerSave(save) }, [dirtySections, onDirtyChange, registerSave, save])
  const createInventory = (): void => setInventoryDialog(true)
  const trash = async (): Promise<void> => {
    try { const plan = await window.sciLoom.reagents?.prepareTrash({ reagentId, expectedHash: envelope.hash }) as { token: string } | undefined; if (!plan) return; await window.sciLoom.reagents?.confirmTrash({ token: plan.token }); onNotify({ kind: 'success', text: '试剂已移入回收站' }); onClose(); await onRefresh() } catch (error) { onNotify({ kind: 'error', text: (error as Error).message }) }
  }
  const openRelation = async (item: { direction?: string; sourcePath?: string; sourceRecordId?: string; target: string }): Promise<void> => {
    const id = item.direction === 'backlink' ? item.sourceRecordId : item.target
    if (!id || !onOpenRelated) return
    try {
      const inventoryType = id.startsWith('PRD-') ? '商品试剂' : id.startsWith('PREP-') ? '配制记录' : undefined
      if (inventoryType && window.sciLoom.reagentInventory?.get && window.sciLoom.reagents?.get) {
        const inventoryDetail = await window.sciLoom.reagentInventory.get({ recordType: inventoryType, recordId: id })
        const relation = Array.isArray(inventoryDetail.record.对应试剂) ? inventoryDetail.record.对应试剂[0] : inventoryDetail.record.对应试剂
        const parentId = String(relation ?? '').match(/REA-\d{3}/)?.[0]
        if (!parentId) throw new Error('库存记录缺少有效的父级试剂关系')
        const parent = await window.sciLoom.reagents.get(parentId)
        await onOpenRelated({ path: parent.path, title: String(parent.record.名称 ?? parentId), recordType: '通用试剂', id: parentId }, id)
        return
      }
      if (!window.sciLoom.records?.get) return
      const next = await window.sciLoom.records.get(id)
      await onOpenRelated({ path: next.path, title: String(next.record.title ?? next.record.标题 ?? next.record.名称 ?? id), recordType: String(next.record.记录类型 ?? ''), id })
    } catch (error) { onNotify({ kind: 'error', text: error instanceof Error ? error.message : String(error) }) }
  }
  const mutateTag = async (mode: 'rename' | 'merge'): Promise<void> => {
    const from = window.prompt(mode === 'rename' ? '输入要批量改名的标签' : '输入要合并的源标签', '')?.trim()
    if (!from) return
    const to = window.prompt(mode === 'rename' ? '输入新的标签名' : '输入目标标签名', '')?.trim()
    if (!to) return
    try {
      const result = mode === 'rename' ? await window.sciLoom.reagents?.renameTag({ from, to }) : await window.sciLoom.reagents?.mergeTag({ from, to })
      onNotify({ kind: 'success', text: `${mode === 'rename' ? '标签已批量改名' : '标签已合并'}，影响 ${Number((result as { changed?: number } | undefined)?.changed ?? 0)} 条试剂` })
      const next = await window.sciLoom.reagents?.get(reagentId)
      if (next) { setEnvelope(next as Detail); setRecord((next as Detail).record); setBody((next as Detail).body) }
      await onRefresh()
    } catch (error) { onNotify({ kind: 'error', text: error instanceof Error ? error.message : String(error) }) }
  }
  const openInventory = async (item: ReagentInventoryRow): Promise<void> => {
    try {
      const next = await window.sciLoom.reagentInventory?.get({ recordType: item.recordType, recordId: item.id })
      if (next) setSelectedInventory(next as Detail)
      await window.sciLoom.reagentInventory?.rememberRecent({ reagentId, recordType: item.recordType, inventoryId: item.id })
    } catch (error) { onNotify({ kind: 'error', text: error instanceof Error ? error.message : String(error) }) }
  }
  useEffect(() => {
    if (!initialInventoryKey || selectedInventory || initialInventoryOpened.current) return
    const target = inventory.find((item) => item.id === initialInventoryKey)
    if (target) { initialInventoryOpened.current = true; setActive('inventory'); void openInventory(target) }
  }, [initialInventoryKey, inventory, selectedInventory])
  return <><section className="surface detail-panel reagent-detail"><header className="detail-header"><div><span className="eyebrow">试剂品类 · {reagentId}</span><h2>{String(record.名称 ?? reagentId)}</h2><p>{String(record.用途 ?? '未填写用途')}</p></div><div className="detail-actions"><button className="button danger" disabled={dirtySections.length > 0 || saving} title={dirtySections.length > 0 ? '保存当前修改后可回收试剂' : undefined} onClick={() => void trash()}><Trash2 size={15} />移入回收站</button><button className="icon-button" aria-label="关闭详情" onClick={onClose}><X size={17} /></button></div></header><nav className="detail-tabs" aria-label="试剂详情分区"><button className={active === 'info' ? 'active' : ''} onClick={() => setActive('info')}>信息与配方</button><button className={active === 'inventory' ? 'active' : ''} onClick={() => setActive('inventory')}>库存 <span className="count-badge">{inventory.length}</span></button><button className={active === 'attachments' ? 'active' : ''} onClick={() => setActive('attachments')}>附件</button><button className={active === 'relations' ? 'active' : ''} onClick={() => setActive('relations')}>关系</button></nav>{active === 'info' && <div className="detail-content"><div className="form-grid"><label>名称<input value={String(record.名称 ?? '')} onChange={(event) => update('名称', event.target.value)} /></label><label>用途<textarea value={String(record.用途 ?? '')} onChange={(event) => update('用途', event.target.value)} /></label></div><label>标签<ReagentTagInput value={tags} onChange={(next) => update('标签', next)} onSuggest={(prefix) => window.sciLoom.reagents?.tagSuggestions(prefix) ?? Promise.resolve([])} /></label><div className="sample-tag-management"><button type="button" className="link-button" disabled={dirtySections.length > 0} onClick={() => void mutateTag('rename')}>批量改名</button><button type="button" className="link-button" disabled={dirtySections.length > 0} onClick={() => void mutateTag('merge')}>合并标签</button></div><label>配方与组分<textarea className="formula-editor" value={String(record.配方与组分 ?? '')} onChange={(event) => update('配方与组分', event.target.value)} placeholder="自由填写配方、组分、比例、步骤和注意事项" /></label><label>正文<Suspense fallback={<div role="status">正在加载编辑器…</div>}><MarkdownEditor value={body} baseline={envelope.body} ariaLabel="试剂正文" onChange={(next) => { setBody(next); setDirtySections((current) => [...new Set([...current, '正文'])]) }} /></Suspense></label><button className="button primary" disabled={saving || !dirtySections.length} onClick={() => void save()}>{saving ? '保存中…' : '保存全部'}</button></div>}{active === 'inventory' && <div className="detail-content"><div className="section-title"><div><span className="eyebrow">STOCK</span><h3>库存登记</h3></div><div><button className={inventoryFilter === 'all' ? 'button primary' : 'button secondary'} onClick={() => setInventoryFilter('all')}>全部</button><button className={inventoryFilter === 'commercial' ? 'button primary' : 'button secondary'} onClick={() => { setInventoryFilter('commercial'); setInventoryMode('commercial') }}>商用</button><button className={inventoryFilter === 'prepared' ? 'button primary' : 'button secondary'} onClick={() => { setInventoryFilter('prepared'); setInventoryMode('prepared') }}>自配</button><button className="button secondary" disabled={dirtySections.length > 0} onClick={() => void createInventory()}><Plus size={15} />新增库存</button></div></div>{visibleInventory.length ? <div className="inventory-list">{visibleInventory.map((item) => <button className="inventory-row" key={item.id} onClick={() => void openInventory(item)}><span><b>{item.title}</b><small>{item.id} · {item.inventoryType === 'commercial' ? '商用' : '自配'} · {item.expiryState}</small></span><span className="status-chip">{item.status}</span></button>)}</div> : <EmptyState text="当前试剂还没有库存记录。" />}{selectedInventory && <div className="inventory-inspector"><div className="section-title"><button className="icon-button" onClick={() => setSelectedInventory(null)} aria-label="关闭库存详情"><X size={16} /></button></div><ReagentInventoryEditor detail={selectedInventory} onNotify={onNotify} onSaved={async (next) => { setSelectedInventory(next); await loadInventory(); await onRefresh() }} onDeleted={async () => { setSelectedInventory(null); await loadInventory(); await onRefresh() }} /></div>}</div>}{active === 'attachments' && <div className="detail-content"><ReagentAttachments recordType="通用试剂" recordId={reagentId} expectedHash={envelope.hash} onNotify={onNotify} onSaved={(nextHash) => { if (nextHash) setEnvelope((current) => ({ ...current, hash: nextHash })) }} disabled={dirtySections.length > 0 || saving} /></div>}{active === 'relations' && <div className="detail-content"><div className="relation-list">{relations.length ? relations.map((item, index) => <div className="relation-row" key={`${item.target}-${index}`}><span>{item.direction === 'backlink' ? '引用本试剂' : '本试剂引用'}</span><button className="link-button" onClick={() => void openRelation(item)}>{item.direction === 'backlink' ? item.sourceRecordId ?? item.target : item.target}</button><small>{item.field} · {item.kind}</small></div>) : <p className="empty-inline">暂无关系。</p>}</div></div>}</section>{inventoryDialog && <ReagentInventoryCreateDialog mode={inventoryMode} reagentId={reagentId} reagentName={String(record.名称 ?? '')} onCancel={() => setInventoryDialog(false)} onCreated={async () => { await loadInventory(); await onRefresh() }} onNotify={onNotify} />}</>
}

function SampleDetailV2({ detail, onClose, onNotify, onDirtyChange, registerSave, onOpenRelated, onRefresh }: { detail: Detail; onClose: () => void; onNotify: (notice: Notice) => void; onDirtyChange: (dirty: boolean, sections?: string[]) => void; registerSave: (save: () => Promise<boolean>) => void; onOpenRelated?: (row: Row) => Promise<void>; onRefresh: () => Promise<void> }): JSX.Element {
  const [envelope, setEnvelope] = useState(detail)
  const [record, setRecord] = useState<Record<string, unknown>>(detail.record)
  const [body, setBody] = useState(detail.body)
  const [active, setActive] = useState<'basic' | 'attachments' | 'events'>('basic')
  const [attachments, setAttachments] = useState<SampleAttachmentItem[]>([])
  const [relations, setRelations] = useState<Array<{ direction?: string; sourcePath: string; sourceRecordId?: string; target: string; field: string; kind: string }>>([])
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [attachmentBusy, setAttachmentBusy] = useState(false)
  const [nameError, setNameError] = useState('')
  const [nameCandidates, setNameCandidates] = useState<Array<{ id: string; title: string; path: string }>>([])
  const [tagDraft, setTagDraft] = useState('')
  const [tagComposing, setTagComposing] = useState(false)
  const [tagSuggestions, setTagSuggestions] = useState<string[]>([])
  const [experimentOptions, setExperimentOptions] = useState<Row[]>([])
  const [attachmentsLoading, setAttachmentsLoading] = useState(false)
  const [dirtySections, setDirtySections] = useState<Set<'basic' | 'body' | 'preparationEvents'>>(new Set())
  const markDirty = (section: 'basic' | 'body' | 'preparationEvents'): void => { setDirtySections((current) => new Set(current).add(section)); setDirty(true) }
  const clearDirty = (): void => { setDirtySections(new Set()); setDirty(false) }
  const methodRef = useRef<HTMLTextAreaElement>(null)
  const [focusEventGuid, setFocusEventGuid] = useState<string | null>(null)
  const [numericDrafts, setNumericDrafts] = useState<Record<string, string>>({})
  const [numericErrors, setNumericErrors] = useState<Record<string, string>>({})
  const attachmentRequestRef = useRef(0)
  const type = String(record.记录类型 ?? '') as SampleType
  const id = sampleId(record)
  const events = (Array.isArray(record.制备事件) ? record.制备事件 : []) as SampleEvent[]
  const formFields = v1RecordDefinitions[type]?.form.fields ?? []
  const valueFor = (key: string): unknown => record[key] ?? (key === '标签' ? [] : key === '状态' ? '可用' : '')
  const inputValue = (value: unknown): string => Array.isArray(value) ? value.map(String).join('、') : String(value ?? '')
  const refresh = async (expectedHash = envelope.hash): Promise<void> => {
    const requestId = ++attachmentRequestRef.current
    const ownerKey = `${type}:${id}`
    setAttachmentsLoading(true)
    setAttachments([])
    setRelations([])
    try {
      const [result, linked] = await Promise.all([
      window.sciLoom.attachments?.listForRecord({ recordType: type, recordId: id }),
      Promise.all([window.sciLoom.samples?.relations({ recordType: type, recordId: id }) ?? Promise.resolve([]), window.sciLoom.samples?.backlinks({ recordType: type, recordId: id }) ?? Promise.resolve([])]).then(([forward, backlinks]) => [...(forward ?? []), ...(backlinks ?? [])])
      ])
      if (requestId !== attachmentRequestRef.current || `${type}:${id}` !== ownerKey) return
      const attachmentResult = result as { ownerKey?: string; recordHash?: string; items?: SampleAttachmentItem[] } | undefined
      if (!attachmentResult || attachmentResult.ownerKey !== ownerKey || attachmentResult.recordHash !== expectedHash) return
      setAttachments(attachmentResult.items ?? [])
      setRelations((linked ?? []) as typeof relations)
    } finally {
      if (requestId === attachmentRequestRef.current) setAttachmentsLoading(false)
    }
  }
  useEffect(() => { setEnvelope(detail); setRecord(detail.record); setBody(detail.body); clearDirty(); setNameError(''); setNameCandidates([]); setNumericDrafts({}); setNumericErrors({}); setAttachments([]); setRelations([]); void refresh(detail.hash).catch((error: unknown) => onNotify({ kind: 'error', text: error instanceof Error ? error.message : String(error) })) }, [detail.path, detail.hash, detail.body, detail.record])
  useEffect(() => { onDirtyChange(dirty, [...dirtySections].map((section) => section === 'preparationEvents' ? '制备事件' : section === 'body' ? '正文' : '基本信息')) }, [dirty, dirtySections, onDirtyChange])
  useEffect(() => { void window.sciLoom.records?.list('实验记录').then((values) => setExperimentOptions(values as Row[])).catch(() => undefined) }, [])
  useEffect(() => {
    if (!tagDraft.trim()) { setTagSuggestions([]); return }
    let active = true
    void window.sciLoom.samples?.tagSuggestions?.(tagDraft.trim()).then((values) => { if (active) setTagSuggestions(values.slice(0, 8)) }).catch(() => undefined)
    return () => { active = false }
  }, [tagDraft])
  const updateField = (key: string, value: unknown): void => { setRecord((current) => ({ ...current, [key]: value })); markDirty('basic') }
  const updateInput = (key: string, value: string, original: unknown, control?: string): void => {
    if (control === 'number' || typeof original === 'number') {
      setNumericDrafts((current) => ({ ...current, [key]: value }))
      if (value.trim() === '') { setNumericErrors((current) => { const next = { ...current }; delete next[key]; return next }); updateField(key, undefined); return }
      const parsed = Number(value)
       if (!Number.isFinite(parsed)) { setNumericErrors((current) => ({ ...current, [key]: `${key}必须为有限数字` })); markDirty('basic'); return }
      setNumericErrors((current) => { const next = { ...current }; delete next[key]; return next })
      updateField(key, parsed)
      return
    }
    if (Array.isArray(original)) updateField(key, value.split(/[,，、]/).map((item) => item.trim()).filter(Boolean)); else updateField(key, value)
  }
  const checkName = async (): Promise<{ available: boolean; candidates: Array<{ id: string; title: string; path: string }> }> => { const name = String(record.名称 ?? '').trim(); const result = await (window.sciLoom.samples?.checkName?.({ type, name, excludeId: id }) ?? window.sciLoom.samples?.checkName?.({ type, name, excludeId: id })); const next = result ?? { available: Boolean(name), candidates: [] }; setNameCandidates(next.candidates); setNameError(next.available ? '' : '同类型样品名称已存在，请选择其他名称'); return next }
  type SampleSectionName = 'basic' | 'body' | 'preparationEvents'
  const clearSections = (sections: SampleSectionName[]): void => {
    setDirtySections((current) => {
      const next = new Set(current)
      for (const section of sections) next.delete(section)
      setDirty(next.size > 0)
      return next
    })
  }
  const save = async (requestedSections: SampleSectionName[] = ['basic', 'body', 'preparationEvents']): Promise<boolean> => {
    setSaving(true)
    try {
      const check = await checkName(); if (!check.available) return false
      if (Object.keys(numericErrors).length) { onNotify({ kind: 'error', text: `请修正数字字段：${Object.keys(numericErrors).join('、')}` }); return false }
      const name = String(record.名称 ?? '').trim()
      const values: Record<string, unknown> = {}
      if (requestedSections.includes('basic')) values.basic = { ...record, 名称: name, title: name }
      if (requestedSections.includes('body')) values.body = body
      if (requestedSections.includes('preparationEvents')) values.preparationEvents = events
      const result = await (window.sciLoom.samples?.saveSections?.({ sampleId: id, sections: requestedSections, values, expectedHash: envelope.hash }) ?? window.sciLoom.records?.saveSection({ recordType: type as V1RecordType, recordId: id, section: 'record', value: { record: { ...record, 名称: name, title: name }, body }, expectedHash: envelope.hash })) as SaveResult | SaveConflict
       if ('conflict' in result && result.conflict) { setEnvelope(result.current); setRecord(result.current.record); setBody(result.current.body); clearDirty(); onNotify({ kind: 'error', text: '外部修改已载入，本地未保存内容已替换' }); return false }
       setEnvelope(result); setRecord(result.record); setBody(result.body); clearSections(requestedSections); setNameError(''); await refresh(); onNotify({ kind: 'success', text: result.indexState === 'queued' ? '样品已保存，索引排队中' : '样品已保存' }); return true
    } catch (error) { onNotify({ kind: 'error', text: error instanceof Error ? error.message : String(error) }); return false } finally { setSaving(false) }
  }
  useEffect(() => { registerSave(() => save()) }, [registerSave, save])
  useEffect(() => {
    const listener = (event: globalThis.KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's') return
      event.preventDefault()
      const sections: SampleSectionName[] = event.shiftKey ? ['basic', 'body', 'preparationEvents'] : active === 'events' ? ['preparationEvents'] : ['basic', 'body']
      void save(sections)
    }
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [active, save])
  const importFor = async (role: 'general' | 'sequence', eventGuid?: string): Promise<void> => {
    if (dirty) { onNotify({ kind: 'error', text: '保存当前修改后可导入附件' }); return }
    setAttachmentBusy(true)
    try {
      const chosen = await window.sciLoom.attachments?.chooseMany() ?? []
      if (!chosen.length) return
      const target = eventGuid ? { owner: 'samplePreparationEvent', recordType: type, recordId: id, eventGuid } : { owner: 'sample', recordType: type, recordId: id, role }
      const result = await window.sciLoom.attachments?.importMany({ sourceTokens: chosen.map((item) => item.token), target, expectedHash: envelope.hash }) as { envelope: Detail; indexState?: string } | undefined
      if (!result?.envelope) return
      setEnvelope(result.envelope); setRecord(result.envelope.record); setBody(result.envelope.body); clearDirty(); await refresh(); onNotify({ kind: 'success', text: result.indexState === 'queued' ? `已处理 ${chosen.length} 个附件，索引排队中` : `已处理 ${chosen.length} 个附件` })
    } catch (error) { onNotify({ kind: 'error', text: error instanceof Error ? error.message : String(error) }) } finally { setAttachmentBusy(false) }
  }
  const deleteAttachment = async (item: SampleAttachmentItem): Promise<void> => {
    try {
       const plan = await window.sciLoom.attachments?.prepareDelete({ path: item.path, expectedHash: item.hash }) as { token?: string; references?: string[]; ambiguous?: string[] } | undefined
      if (plan?.token) { if (plan.ambiguous?.length) { onNotify({ kind: 'error', text: `存在歧义引用，无法删除：${plan.ambiguous.join('、')}` }); return }; if (!window.confirm(`删除“${item.name}”？\n全库引用：${plan.references?.join('、') || '无'}`)) return; await window.sciLoom.attachments?.confirmDelete({ token: plan.token, confirmation: '确认删除附件' }) }
      else { if (!window.confirm(`删除“${item.name}”？`)) return; await window.sciLoom.attachments?.delete({ path: item.path, expectedHash: item.hash }) }
      const latest = await window.sciLoom.records?.get(envelope.path); if (latest) { setEnvelope(latest); setRecord(latest.record); setBody(latest.body); clearDirty() }; await refresh(); onNotify({ kind: 'success', text: '附件已删除，引用已替换为文件名' })
    } catch (error) { onNotify({ kind: 'error', text: error instanceof Error ? error.message : String(error) }) }
  }
  const updateEvent = (eventGuid: string, key: string, value: unknown): void => { setRecord((current) => ({ ...current, 制备事件: events.map((event) => event.事件GUID === eventGuid ? { ...event, [key]: value } : event) })); markDirty('preparationEvents') }
  const addEvent = (): void => { const event: SampleEvent = { 事件GUID: globalThis.crypto.randomUUID(), 日期: localDateValue(), 方法: '', 来源实验: '', 结果: '', 浓度或初始量: '', 位置: '', 备注: '', 附件: [] }; setRecord((current) => ({ ...current, 制备事件: [event, ...events] })); markDirty('preparationEvents'); setFocusEventGuid(event.事件GUID); setActive('events') }
  const removeEvent = async (eventGuid: string): Promise<void> => {
    if (!window.confirm('删除此制备事件？事件附件将转为样品普通附件。')) return
    if (dirty) { onNotify({ kind: 'error', text: '请先保存当前修改，再删除制备事件' }); return }
    if (window.sciLoom.samples?.removePreparationEvent) { try { const result = await window.sciLoom.samples.removePreparationEvent({ recordType: type, recordId: id, eventGuid, expectedHash: envelope.hash }) as Detail; setEnvelope(result); setRecord(result.record); setBody(result.body); await refresh(); onNotify({ kind: 'success', text: '制备事件已删除，事件附件已转为普通附件' }); return } catch (error) { onNotify({ kind: 'error', text: error instanceof Error ? error.message : String(error) }); return } }
    onNotify({ kind: 'error', text: '当前版本不支持安全删除制备事件' })
  }
  const updateDescription = (item: SampleAttachmentItem, value: string): void => { const updateRefs = (refs: unknown): unknown[] => sampleReferenceList(refs).map((ref) => ref.路径 === item.path ? { ...ref, 说明: value } : ref); setRecord((current) => ({ ...current, 附件: updateRefs(current.附件), 制备事件: Array.isArray(current.制备事件) ? (current.制备事件 as SampleEvent[]).map((event) => ({ ...event, 附件: updateRefs(event.附件) })) : current.制备事件 })); markDirty('basic') }
  const addTag = (): void => { const tag = tagDraft.trim(); if (!tag) return; updateField('标签', [...new Set([...(Array.isArray(record.标签) ? record.标签.map(String) : []), tag])]); setTagDraft('') }
  const mutateTag = async (mode: 'rename' | 'merge'): Promise<void> => { const from = window.prompt(mode === 'rename' ? '请输入要改名的标签' : '请输入要合并的标签')?.trim(); if (!from) return; const to = window.prompt(mode === 'rename' ? '请输入新标签' : '请输入合并目标标签')?.trim(); if (!to) return; try { const result = (mode === 'rename' ? await window.sciLoom.samples?.renameTag({ from, to }) : await window.sciLoom.samples?.mergeTag({ from, to })) as { changed?: number } | undefined; onNotify({ kind: 'success', text: `${mode === 'rename' ? '标签已改名' : '标签已合并'}，影响 ${result?.changed ?? 0} 条样品` }); await refresh() } catch (error) { onNotify({ kind: 'error', text: error instanceof Error ? error.message : String(error) }) } }
  const moveToTrash = async (): Promise<void> => {
    if (deleting) return
    if (dirty) { onNotify({ kind: 'error', text: '请先保存当前修改后再移入回收站' }); return }
    if (!window.confirm(`将样品“${String(record.名称 ?? id)}”移入回收站？附件目录会保留。`)) return
    setDeleting(true)
    try {
      const plan = await window.sciLoom.samples?.prepareTrash?.({ sampleId: id, expectedHash: envelope.hash }) as { token: string; relations?: unknown[] } | undefined
      if (!plan?.token) throw new Error('回收准备失败')
      if (!window.confirm(`将同步保留 ${plan.relations?.length ?? 0} 条关系快照，确认移入回收站？`)) return
      const result = await window.sciLoom.samples?.confirmTrash?.({ token: plan.token }) as { status?: string; indexState?: string } | undefined
      await onRefresh()
      onNotify({ kind: 'success', text: result?.status === 'alreadyTrashed' ? '样品已在回收站' : result?.indexState === 'queued' ? '样品已移入回收站，索引排队中' : '样品已移入回收站' })
      onClose()
    } catch (error) { onNotify({ kind: 'error', text: error instanceof Error ? error.message : String(error) }) } finally { setDeleting(false) }
  }
  const renderField = (field: (typeof formFields)[number]): JSX.Element => { const key = String(field.key); const value = valueFor(key); if (key === '名称') return <div className="detail-field" key={key}><dt>{field.label}</dt><dd><input aria-label={field.label} value={inputValue(value)} onBlur={() => void checkName()} onChange={(event) => { setNameError(''); setNameCandidates([]); updateInput(key, event.target.value, value, field.control) }} />{nameError && <small className="field-error" role="alert">{nameError}</small>}{nameCandidates.length > 0 && <ul className="field-candidates" aria-label="重名候选">{nameCandidates.map((candidate) => <li key={candidate.id}>{candidate.id} · {candidate.title}</li>)}</ul>}</dd></div>; if (field.control === 'tags') { const tags = Array.isArray(value) ? value.map(String) : []; return <div className="detail-field" key={key}><dt>{field.label}</dt><dd><div className="sample-tag-chips">{tags.map((tag) => <button type="button" className="tag-chip" key={tag} aria-label={`删除标签${tag}`} onClick={() => updateField('标签', tags.filter((item) => item !== tag))}>{tag} ×</button>)}</div><div className="tag-entry"><input aria-label={field.label} value={tagDraft} list={`sample-tags-${id}`} placeholder="输入标签后按 Enter" onChange={(event) => setTagDraft(event.target.value)} onCompositionStart={() => setTagComposing(true)} onCompositionEnd={() => setTagComposing(false)} onKeyDown={(event) => { if (event.key === 'Enter' && !tagComposing && !event.nativeEvent.isComposing) { event.preventDefault(); addTag() } }} /><button type="button" className="button secondary" onClick={addTag}>添加</button></div><datalist id={`sample-tags-${id}`}>{tagSuggestions.map((tag) => <option key={tag} value={tag} />)}</datalist>{tagSuggestions.length > 0 && <small className="field-hint">可用建议：{tagSuggestions.join('、')}</small>}<div className="sample-tag-management"><button type="button" className="link-button" onClick={() => void mutateTag('rename')}>批量改名</button><button type="button" className="link-button" onClick={() => void mutateTag('merge')}>合并标签</button></div></dd></div> }; const displayValue = field.control === 'number' ? numericDrafts[key] ?? inputValue(value) : inputValue(value); return <div className="detail-field" key={key}><dt>{field.label}</dt><dd>{field.control === 'textarea' ? <textarea aria-label={field.label} value={displayValue} onChange={(event) => updateInput(key, event.target.value, value, field.control)} /> : field.control === 'select' ? <select aria-label={field.label} value={displayValue} onChange={(event) => updateInput(key, event.target.value, value, field.control)}>{(field.options ?? []).map((option) => <option key={option}>{option}</option>)}</select> : <input aria-label={field.label} type={field.control === 'number' ? 'text' : 'text'} inputMode={field.control === 'number' ? 'decimal' : undefined} value={displayValue} onChange={(event) => updateInput(key, event.target.value, value, field.control)} />}{numericErrors[key] && <small className="field-error" role="alert">{numericErrors[key]}</small>}</dd></div> }
  const renderAttachment = (item: SampleAttachmentItem): JSX.Element => <div className="sample-attachment-row" key={item.path}><span className="sample-attachment-icon"><Paperclip size={15} /></span><span className="sample-attachment-copy"><b>{item.name}</b><small>{item.extension.toUpperCase()} · {Math.ceil(item.size / 1024)} KB · {item.references} 个全库引用</small><input aria-label={`${item.name}说明`} value={item.description ?? ''} onChange={(event) => updateDescription(item, event.target.value)} placeholder="附件说明（可选）" />{item.referenceDetails?.length ? <details className="attachment-reference-details"><summary>查看引用位置</summary><ul>{item.referenceDetails.map((reference) => <li key={`${reference.sourcePath}-${reference.section}-${reference.eventGuid ?? ''}`}>{reference.sourcePath} · {reference.section}{reference.eventGuid ? ` · ${reference.eventGuid}` : ''} · {reference.form}</li>)}</ul></details> : null}</span><span className="sample-attachment-actions"><button className="icon-button" aria-label={`打开${item.name}`} onClick={() => void window.sciLoom.attachments?.open(item.path)}><ExternalLink size={15} /></button><button className="icon-button danger" aria-label={`删除${item.name}`} onClick={() => void deleteAttachment(item)}><Trash2 size={15} /></button></span></div>
  useEffect(() => { if (!focusEventGuid) return; const timer = window.setTimeout(() => { methodRef.current?.focus(); setFocusEventGuid(null) }, 0); return () => window.clearTimeout(timer) }, [focusEventGuid])
  const sortedEvents = [...events].sort((left, right) => right.日期.localeCompare(left.日期))
  const openRelation = async (relation: typeof relations[number]): Promise<void> => {
    try {
      const target = relation.direction === 'backlink' ? relation.sourcePath : relation.target
      const next = await window.sciLoom.records?.get(target)
      if (!next) return
      await onOpenRelated?.({ path: next.path, title: String(next.record.title ?? next.record.标题 ?? next.record.名称 ?? next.path), recordType: String(next.record.记录类型 ?? ''), id: String(next.record.样品编号 ?? next.record.实验编号 ?? next.record.计划编号 ?? next.record.方案编号 ?? relation.target) })
    } catch (error) { onNotify({ kind: 'error', text: error instanceof Error ? error.message : String(error) }) }
  }
  const tabs: Array<'basic' | 'attachments' | 'events'> = ['basic', 'attachments', 'events']
  return <aside className="surface record-detail sample-detail" aria-label="样品详情"><header className="detail-header"><div><span className="eyebrow">{type}</span><h2>{String(record.名称 ?? record.title ?? envelope.path)}</h2><small>{id} · {envelope.path}</small></div><div className="detail-header-actions"><button className="button danger" disabled={deleting} onClick={() => void moveToTrash()}><Trash2 size={14} />{deleting ? '处理中…' : '移入回收站'}</button><button className="icon-button" aria-label="关闭详情" onClick={onClose}><X size={17} /></button></div></header><div className="sample-section-tabs" role="tablist" aria-label="样品详情分区">{tabs.map((tab, index) => <button key={tab} role="tab" tabIndex={active === tab ? 0 : -1} aria-selected={active === tab} className={active === tab ? 'active' : ''} onClick={() => setActive(tab)} onKeyDown={(event) => { if (event.key === 'ArrowRight' || event.key === 'ArrowDown') { event.preventDefault(); setActive(tabs[(index + 1) % tabs.length]) } if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') { event.preventDefault(); setActive(tabs[(index + tabs.length - 1) % tabs.length]) } }}>{tab === 'basic' ? '基本信息' : tab === 'attachments' ? <>附件 <span>{attachments.length}</span></> : <>制备事件 <span>{events.length}</span></>}</button>)}</div><div className="detail-scroll">{active === 'basic' && <><div className="detail-fields sample-form-fields">{formFields.map(renderField)}</div><div className="body-field"><div className="body-field-heading"><span>正文</span><span className="field-hint">保存后可导入附件</span></div><Suspense fallback={<div className="editor-loading" role="status">正在加载 Markdown 编辑器…</div>}><MarkdownEditor value={body} baseline={envelope.body} ariaLabel="样品正文" onChange={(next) => { setBody(next); markDirty('body') }} onError={(message) => onNotify({ kind: 'error', text: `Markdown 解析失败：${message}` })} /></Suspense></div>{relations.length > 0 && <section className="sample-relations-section" aria-labelledby="sample-relations-title"><h3 id="sample-relations-title">关系与反向链接</h3>{(['forward', 'backlink'] as const).map((direction) => { const items = relations.filter((relation) => relation.direction === direction); if (!items.length) return null; return <div key={direction}><h4>{direction === 'forward' ? '正向关系 / 来源实验' : '反向链接'}</h4><ul>{items.map((relation) => <li key={`${relation.sourcePath}-${relation.field}-${relation.target}`}><span>{relation.field}</span><button type="button" className="link-button" onClick={() => void openRelation(relation)}>{direction === 'backlink' ? relation.sourceRecordId ?? relation.sourcePath : relation.target}</button></li>)}</ul></div>})}</section>}</>}{active === 'attachments' && <section className="sample-attachment-section" aria-labelledby="sample-attachments-title"><div className="sample-section-heading"><div><span className="eyebrow">ATTACHMENTS</span><h3 id="sample-attachments-title">样品附件</h3><p>附件复制到样品编号目录，并同步写入记录引用。</p></div><div className="sample-attachment-buttons">{['质粒', '引物', '蛋白'].includes(type) && <button className="button secondary" disabled={attachmentBusy || dirty} onClick={() => void importFor('sequence')}><Upload size={15} />导入序列文件</button>}<button className="button primary" disabled={attachmentBusy || dirty} onClick={() => void importFor('general')}><Upload size={15} />导入附件</button></div></div>{dirty && <div className="sample-inline-hint" role="status">保存当前修改后可导入附件。</div>}{attachmentBusy && <div className="sample-inline-hint" role="status" aria-live="polite">正在处理附件，请稍候…</div>}{attachmentsLoading && <div className="sample-empty-state" role="status">正在载入附件…</div>}{!attachmentsLoading && (attachments.filter((item) => item.roles.some((role) => role === 'general' || role === 'sequence')).length ? attachments.filter((item) => item.roles.some((role) => role === 'general' || role === 'sequence')).map(renderAttachment) : <div className="sample-empty-state"><FileText size={20} /><span>尚未导入样品附件。</span></div>)}</section>}{active === 'events' && <section className="sample-events-section" aria-labelledby="sample-events-title"><div className="sample-section-heading"><div><span className="eyebrow">PREPARATION TIMELINE</span><h3 id="sample-events-title">制备事件</h3><p>按日期倒序记录样品来源、结果和位置。</p></div><button className="button primary" onClick={addEvent}><Plus size={15} />新增事件</button></div>{sortedEvents.length ? sortedEvents.map((event) => <article className="sample-event-card" key={event.事件GUID}><header><div><CalendarDays size={15} /><strong>{event.日期}</strong><small>{event.事件GUID}</small></div><button className="icon-button danger" aria-label="删除制备事件" onClick={() => void removeEvent(event.事件GUID)}><Trash2 size={15} /></button></header><div className="sample-event-fields"><label>日期<input type="date" value={event.日期} onChange={(input) => updateEvent(event.事件GUID, '日期', input.target.value)} /></label><label>方法<textarea ref={event.事件GUID === focusEventGuid ? methodRef : undefined} autoFocus={event.事件GUID === focusEventGuid} value={event.方法 ?? ''} onChange={(input) => updateEvent(event.事件GUID, '方法', input.target.value)} /></label><label>来源实验<input list={`sample-experiments-${id}`} value={event.来源实验 ?? ''} onChange={(input) => updateEvent(event.事件GUID, '来源实验', input.target.value)} onBlur={() => { const raw = String(event.来源实验 ?? '').trim(); const match = experimentOptions.find((option) => option.id === raw); if (match) updateEvent(event.事件GUID, '来源实验', `[[${match.id}]]`) }} /><datalist id={`sample-experiments-${id}`}>{experimentOptions.map((option) => <option key={option.id} value={option.id}>{option.title}</option>)}</datalist></label><label>结果<textarea value={event.结果 ?? ''} onChange={(input) => updateEvent(event.事件GUID, '结果', input.target.value)} /></label><label>浓度或初始量<input value={String(event.浓度或初始量 ?? '')} onChange={(input) => updateEvent(event.事件GUID, '浓度或初始量', input.target.value)} /></label><label>位置<input value={event.位置 ?? ''} onChange={(input) => updateEvent(event.事件GUID, '位置', input.target.value)} /></label><label>备注<textarea value={event.备注 ?? ''} onChange={(input) => updateEvent(event.事件GUID, '备注', input.target.value)} /></label></div><div className="sample-event-attachments"><div className="sample-section-heading"><span>事件附件</span><button className="button secondary" disabled={attachmentBusy || dirty} onClick={() => void importFor('general', event.事件GUID)}><Paperclip size={14} />导入</button></div>{attachments.filter((item) => item.eventGuids.includes(event.事件GUID)).map(renderAttachment)}</div></article>) : <div className="sample-empty-state"><CalendarDays size={20} /><span>尚未记录制备事件。</span></div>}</section>}</div><footer className="detail-footer"><span aria-live="polite">{dirty ? '有未保存修改' : `SHA-256 ${envelope.hash.slice(0, 10)}…`}</span><div className="detail-actions"><button className="button primary" disabled={!dirty || saving || Boolean(nameError)} onClick={() => void save()}>{saving ? '保存中…' : '保存样品'}</button></div></footer></aside>
}

function RecordDetail({ detail, onClose, onNotify, onDirtyChange, registerSave }: { detail: Detail; onClose: () => void; onNotify: (notice: Notice) => void; onDirtyChange: (dirty: boolean) => void; registerSave: (save: () => Promise<boolean>) => void }): JSX.Element {
  const [envelope, setEnvelope] = useState(detail)
  const [record, setRecord] = useState(envelope.record)
  const [body, setBody] = useState(envelope.body)
  const [bodyMode, setBodyMode] = useState<'edit' | 'read'>('edit')
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const readOnly = /\/01_正式版本\/|\/03_历史版本\/|\/03_配方历史\//.test(detail.path.replace(/\\/g, '/')) || (String(detail.record.记录类型 ?? '') === '实验配方' && !detail.path.replace(/\\/g, '/').includes('/草稿_'))
  useEffect(() => { setEnvelope(detail); setRecord(detail.record); setBody(detail.body); setBodyMode(readOnly ? 'read' : 'edit'); setDirty(false); onDirtyChange(false) }, [detail.path, detail.hash, detail.body, detail.record, readOnly])
  useEffect(() => { if (readOnly && bodyMode !== 'read') setBodyMode('read') }, [readOnly, bodyMode])
  useEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])
  const save = async (): Promise<boolean> => {
    if (readOnly) return false
    if (!window.sciLoom.records) { onNotify({ kind: 'error', text: 'V1 记录接口未加载' }); return false }
    setSaving(true)
    try {
      const recordId = String(record.方案编号 ?? record.计划编号 ?? record.实验编号 ?? record.样品编号 ?? record.试剂编号 ?? record.产品编号 ?? record.配方版本编号 ?? record.配制编号 ?? record.文献编号 ?? record.精读编号 ?? record.汇报编号 ?? record.总结编号 ?? record.任务编号 ?? record.便笺编号 ?? record.事件编号 ?? '')
      const result = await window.sciLoom.records.saveSection({ recordType: String(record.记录类型 ?? '') as V1RecordType, recordId, section: 'record', value: { record, body }, expectedHash: envelope.hash })
      if (result?.conflict && result.current) { setEnvelope(result.current); setRecord(result.current.record); setBody(result.current.body); setDirty(false); onNotify({ kind: 'error', text: '外部修改已载入，本地未保存内容已替换' }); return false }
      if ('conflict' in result && result.conflict) return false
      setEnvelope(result); setRecord(result.record); setBody(result.body); setDirty(false); onNotify({ kind: 'success', text: '记录已保存' }); return true
    } catch (error) { onNotify({ kind: 'error', text: (error as Error).message }); return false } finally { setSaving(false) }
  }
  useEffect(() => { registerSave(save) })
  const recordType = String(record.记录类型 ?? '') as V1RecordType
  const formFields = v1RecordDefinitions[recordType]?.form.fields.map((field) => field.key) ?? []
  const fieldKeys = [...new Set([...formFields, ...Object.keys(record)])]
  const editable = readOnly ? [] : fieldKeys.filter((key) => !['记录类型', '模式版本', 'id', 'title', '最后更新', '创建日期'].includes(key) && key in record).map((key) => [key, record[key]] as [string, unknown]).slice(0, 20)
  const parseInput = (original: unknown, value: string): unknown => {
    if (Array.isArray(original)) return value.split(/[,，]/).map((item) => item.trim()).filter(Boolean)
    if (typeof original === 'number') { const parsed = Number(value); return Number.isFinite(parsed) ? parsed : value }
    if (typeof original === 'boolean') return value === 'true' || value === '是'
    return value
  }
  const controlFor = (key: string, value: unknown): 'textarea' | 'date' | 'number' | 'text' | 'select' | 'tags' | 'relation' => {
    const definition = v1RecordDefinitions[recordType]?.form.fields.find((field) => field.key === key)
    if (definition?.control === 'textarea' || definition?.control === 'select' || definition?.control === 'tags' || definition?.control === 'relation') return definition.control
    if (definition?.control === 'date' || /日期|时间|有效期/.test(key)) return 'date'
    if (typeof value === 'number') return 'number'
    return 'text'
  }
  const exportProtocol = async (format: 'json' | 'markdown' | 'pdf'): Promise<void> => {
    try {
      const result = await window.sciLoom.protocolV1?.export(envelope.record.方案编号 as string, format)
      if (!result?.supported) throw new Error(result?.message ?? '当前导出格式不可用')
      if (result.path) { onNotify({ kind: 'success', text: `PDF 已导出：${result.path}` }); return }
      if (result.content) {
        const blob = new Blob([result.content], { type: format === 'json' ? 'application/json;charset=utf-8' : 'text/markdown;charset=utf-8' })
        const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = result.filename; link.click(); URL.revokeObjectURL(link.href)
        onNotify({ kind: 'success', text: `${format === 'json' ? 'JSON' : 'Markdown'} 已导出` })
      }
    } catch (error) { onNotify({ kind: 'error', text: (error as Error).message }) }
  }
  const isProtocol = recordType === '实验方案' && Boolean(record.方案编号)
  const openReaderLink = (target: string, kind: 'wikilink' | 'embed'): void => {
    if (kind === 'embed') { void window.sciLoom.attachments?.open(target).catch((error: unknown) => onNotify({ kind: 'error', text: error instanceof Error ? error.message : String(error) })); return }
    void window.sciLoom.records?.get(target).then((next) => { setEnvelope(next); setRecord(next.record); setBody(next.body); setDirty(false) }).catch((error: unknown) => onNotify({ kind: 'error', text: error instanceof Error ? error.message : String(error) }))
  }
  return <aside data-read-only={readOnly || undefined} className="surface record-detail" aria-label="记录详情"><header className="detail-header"><div><span className="eyebrow">{String(record.记录类型 ?? '记录')}</span><h2>{String(record.title ?? record.标题 ?? record.名称 ?? envelope.path)}</h2><small>{envelope.path}</small></div><button className="icon-button" aria-label="关闭详情" onClick={onClose}><X size={17} /></button></header><div className="detail-scroll"><dl className="detail-fields">{editable.map(([key, value]) => { const control = controlFor(key, value); const definition = v1RecordDefinitions[recordType]?.form.fields.find((field) => field.key === key); return <div className="detail-field" key={key}><dt>{fieldLabel(key)}</dt><dd>{control === 'textarea' ? <textarea aria-label={fieldLabel(key)} value={displayValue(value)} onChange={(event) => { setRecord((current) => ({ ...current, [key]: parseInput(value, event.target.value) })); setDirty(true) }} /> : control === 'select' ? <select aria-label={fieldLabel(key)} value={displayValue(value)} onChange={(event) => { setRecord((current) => ({ ...current, [key]: event.target.value })); setDirty(true) }}>{(definition?.options ?? []).map((option) => <option key={option}>{option}</option>)}</select> : <input aria-label={fieldLabel(key)} type={control === 'tags' || control === 'relation' ? 'text' : control} value={displayValue(value)} onChange={(event) => { setRecord((current) => ({ ...current, [key]: parseInput(value, event.target.value) })); setDirty(true) }} />}</dd></div> })}</dl><div className="body-field"><div className="body-field-heading"><span>正文</span><div className="body-mode-toggle" role="group" aria-label="正文显示模式"><button type="button" className={bodyMode === 'read' ? 'editor-mode active' : 'editor-mode'} onClick={() => setBodyMode('read')}>阅读预览</button><button type="button" className={bodyMode === 'edit' ? 'editor-mode active' : 'editor-mode'} onClick={() => setBodyMode('edit')}>编辑正文</button></div></div>{bodyMode === 'read' ? <Suspense fallback={<div className="editor-loading" role="status">正在加载 Markdown 阅读器…</div>}><MarkdownReader value={body} ariaLabel="正文阅读预览" onOpenExternal={(url) => void window.sciLoom.workspace.openExternal(url)} onOpenLink={openReaderLink} /></Suspense> : <Suspense fallback={<div className="editor-loading" role="status">正在加载 Markdown 编辑器…</div>}><MarkdownEditor value={body} baseline={envelope.body} ariaLabel="正文" onChange={(next) => { setBody(next); setDirty(true) }} onError={(message) => onNotify({ kind: 'error', text: `Markdown 解析失败：${message}` })} /></Suspense>}</div></div><footer className="detail-footer"><span>{dirty ? '有未保存修改' : `SHA-256 ${envelope.hash.slice(0, 10)}…`}</span><div className="detail-actions">{isProtocol && <><button className="button secondary" onClick={() => void exportProtocol('markdown')}>导出 Markdown</button><button className="button secondary" onClick={() => void exportProtocol('json')}>导出 JSON</button><button className="button secondary" onClick={() => void exportProtocol('pdf')}>导出 PDF</button></>}<button className="button primary" disabled={!dirty || saving} onClick={() => void save()}>{saving ? '保存中…' : '保存分区'}</button></div></footer></aside>
}

function Settings({ metrics, onRefresh }: { metrics: Metrics; onRefresh: () => Promise<void> }): JSX.Element {
  const [quality, setQuality] = useState<Array<{ path: string; severity: string; category: string; message: string }>>([])
  const [attachments, setAttachments] = useState<Array<{ name: string; size: number; hash: string }>>([])
  const [git, setGit] = useState<{ available: boolean; branch?: string; changed?: string[]; message?: string }>({ available: false })
  const [gitFiles, setGitFiles] = useState<string[]>([])
  const [migrationToken, setMigrationToken] = useState<string | null>(null)
  const [migration, setMigration] = useState<{ files?: Array<{ recordId?: string; recordType?: string; sourcePath?: string }>; reviewRequired?: Array<{ recordId: string; recordType: string }>; blockers?: string[]; ready?: boolean; recipeCount?: number; recipeCountExpected?: number; recipeCountDiscrepancy?: string; remainingReviewIds?: string[]; inventoryMappings?: Array<{ recordType: string; oldId: string; newId: string; sourcePath: string }>; inventoryCandidates?: Array<{ oldId: string; newId: string; sourcePath: string; manufacturerRaw: string; catalogNumberRaw: string; batchRaw: string; expiryRaw: string }>; inventoryBlockers?: string[]; literatureMappings?: Array<{ kind: string; oldId: string; newId: string; sourcePath: string; targetPath: string }>; literatureBlockers?: string[]; literatureWarnings?: string[]; literatureMissingAttachments?: Array<{ recordId: string; reference: string; sourcePath: string; normalizedReference: string; candidateBasename: string }>; protocolReviewReports?: Array<{ oldId: string; newId: string; sourcePath: string; targetPath: string; sourceHash: string; convertedHash: string; title: string; sections: string[]; materialCount: number; stepCount: number; sourceRelations: string[]; targetRelations: string[]; attachmentRefs: string[]; changes: string[] }> } | null>(null)
  const [productOverrides, setProductOverrides] = useState<Record<string, { manufacturer: string; catalogNumber: string; batch: string; expiry?: string }>>({})
  const [missingAttachmentDecisions, setMissingAttachmentDecisions] = useState<Record<string, { confirmed: boolean; note: string }>>({})
  const [recipeCountConfirmed, setRecipeCountConfirmed] = useState(false)
  const [inventoryMappingConfirmed, setInventoryMappingConfirmed] = useState(false)
  const mappingFileInput = useRef<HTMLInputElement>(null)
  const [migrationExecution, setMigrationExecution] = useState<{ executionId: string; copiedFiles: number } | null>(null)
  const [settingsMessage, setSettingsMessage] = useState('')
  const [trashItems, setTrashItems] = useState<Array<{ trashId: string; recordType: string; recordId: string; originalPath: string; deletedAt: string }>>([])
  useEffect(() => {
    void window.sciLoom.workspace.qualityList?.().then(setQuality).catch(() => undefined)
    void window.sciLoom.workspace.attachmentsList?.(20).then(setAttachments).catch(() => undefined)
    void window.sciLoom.gitSnapshot?.status().then((value) => setGit(value as typeof git)).catch(() => undefined)
    void window.sciLoom.gitSnapshot?.prepare().then((value) => setGitFiles(((value as { files?: string[] }).files ?? []))).catch(() => undefined)
    void window.sciLoom.records?.listTrash?.().then((value) => setTrashItems(value as typeof trashItems)).catch(() => undefined)
  }, [metrics.indexState, metrics.totalRecords])
  const chooseMigration = async (): Promise<void> => {
    const grant = await window.sciLoom.migrationV1?.grantSource() as { token?: string } | null | undefined
    if (!grant?.token) return
    setMigrationToken(grant.token)
    const report = await window.sciLoom.migrationV1?.preflight(grant.token)
    setMigration(report as typeof migration)
    setProductOverrides({})
    setMissingAttachmentDecisions({})
    setRecipeCountConfirmed(false)
    setInventoryMappingConfirmed(false)
    setSettingsMessage('迁移源已完成只读预检，请逐项审阅后执行。')
  }
  const reviewMigration = async (): Promise<void> => {
    if (!migrationToken || !migration) return
    const hasProductMappings = (migration.inventoryMappings ?? []).some((item) => item.recordType === '商品试剂')
    const missingAttachmentItems = migration.literatureMissingAttachments ?? []
    const unresolvedMissingAttachments = missingAttachmentItems.filter((item) => !missingAttachmentDecisions[`${item.recordId}\u0000${item.reference}`]?.confirmed || !missingAttachmentDecisions[`${item.recordId}\u0000${item.reference}`]?.note.trim())
    if ((migration.recipeCountDiscrepancy && !recipeCountConfirmed) || (hasProductMappings && !inventoryMappingConfirmed) || unresolvedMissingAttachments.length) {
      setSettingsMessage(unresolvedMissingAttachments.length ? '请先逐项确认缺失附件的处理决定并填写说明。' : '请先确认配方数量差异和商品字段逐项核对结果。')
      return
    }
    const ids = (migration.reviewRequired ?? []).map((item) => item.recordId)
    const attachmentDecisions = missingAttachmentItems.map((item) => ({ recordId: item.recordId, reference: item.reference, action: 'keepText' as const, note: missingAttachmentDecisions[`${item.recordId}\u0000${item.reference}`].note.trim() }))
    const result = await window.sciLoom.migrationV1?.review(migrationToken, { reviewedRecordIds: ids, recipeCountConfirmed: recipeCountConfirmed || !migration.recipeCountDiscrepancy, inventoryMappingConfirmed: inventoryMappingConfirmed || !hasProductMappings, productOverrides, missingAttachmentDecisions: attachmentDecisions })
    setMigration((current) => ({ ...current, ...(result as Partial<NonNullable<typeof migration>>) }))
    const next = result as { ready?: boolean; blockers?: string[]; inventoryBlockers?: string[] }
    setSettingsMessage(next.ready ? '迁移审阅已通过，可以执行整批迁移。' : `迁移审阅已提交，仍有 ${next.inventoryBlockers?.length ?? next.blockers?.length ?? 0} 项阻断。`)
  }
  const exportProductTemplate = async (): Promise<void> => {
    if (!migrationToken || !window.sciLoom.migrationV1?.exportProductTemplate) return
    const content = await window.sciLoom.migrationV1.exportProductTemplate(migrationToken)
    downloadText('SciLoom商品字段映射模板.csv', content, 'text/csv;charset=utf-8')
    setSettingsMessage('商品字段映射模板已下载。')
  }
  const importProductTemplate = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    try {
      const rows = parseMigrationCsv(await file.text())
      const headers = rows.shift()?.map((header) => header.trim()) ?? []
      const indexOf = (name: string): number => headers.indexOf(name)
      const oldIndex = indexOf('旧编号')
      const manufacturerIndex = indexOf('厂家')
      const catalogIndex = indexOf('货号')
      const batchIndex = indexOf('批号')
      const expiryIndex = indexOf('有效期')
      if (oldIndex < 0 || manufacturerIndex < 0 || catalogIndex < 0 || batchIndex < 0) throw new Error('模板缺少旧编号、厂家、货号或批号列')
      if (!migration) throw new Error('请先完成旧库预检')
      const productIds = new Set((migration.inventoryMappings ?? []).filter((item) => item.recordType === '商品试剂').map((item) => item.oldId))
      const next: Record<string, { manufacturer: string; catalogNumber: string; batch: string; expiry?: string }> = {}
      const duplicateIds = new Set<string>()
      for (const row of rows) {
        const oldId = row[oldIndex]?.trim()
        if (!oldId) continue
        if (!productIds.has(oldId)) throw new Error(`模板包含未知商品编号：${oldId}`)
        if (next[oldId]) duplicateIds.add(oldId)
        const manufacturer = row[manufacturerIndex]?.trim() ?? ''
        const catalogNumber = row[catalogIndex]?.trim() ?? ''
        const batch = row[batchIndex]?.trim() ?? ''
        if (!manufacturer || !catalogNumber || !batch || /需确认|按实际|按来源/.test(`${manufacturer} ${catalogNumber} ${batch}`)) throw new Error(`${oldId} 的厂家、货号或批号仍为空或带有待确认标记`)
        next[oldId] = { manufacturer, catalogNumber, batch, expiry: expiryIndex >= 0 ? row[expiryIndex]?.trim() ?? '' : '' }
      }
      if (duplicateIds.size) throw new Error(`模板包含重复商品编号：${[...duplicateIds].join('、')}`)
      const missingIds = [...productIds].filter((id) => !next[id])
      if (missingIds.length) throw new Error(`模板缺少商品编号：${missingIds.join('、')}`)
      setProductOverrides(next)
      setSettingsMessage(`已载入 ${Object.keys(next).length} 份商品字段映射，请提交审阅。`)
    } catch (error) { setSettingsMessage(`映射模板载入失败：${(error as Error).message}`) }
  }
  const executeMigration = async (): Promise<void> => {
    if (!migrationToken || !migration?.ready) return
    const result = await window.sciLoom.migrationV1?.execute(migrationToken) as { executionId: string; copiedFiles: number }
    setMigrationExecution(result)
    setSettingsMessage(`迁移已完成：复制 ${result.copiedFiles} 个文件。`)
  }
  const confirmGit = async (): Promise<void> => {
    const result = await window.sciLoom.gitSnapshot?.confirm({ files: gitFiles }) as { staged?: boolean; files?: string[] }
    setSettingsMessage(result?.staged ? `已暂存 ${result.files?.length ?? 0} 个 V1 Markdown/YAML 文件。` : 'Git 快照未暂存。')
    const status = await window.sciLoom.gitSnapshot?.status()
    if (status) setGit(status as typeof git)
  }
  const restoreTrashItem = async (trashId: string): Promise<void> => {
    try {
      await window.sciLoom.records?.restoreTrash?.(trashId)
      setTrashItems((current) => current.filter((item) => item.trashId !== trashId))
      await onRefresh()
      setSettingsMessage('记录已恢复，附件关系将在索引刷新后重新激活。')
    } catch (error) { setSettingsMessage('恢复失败：' + (error instanceof Error ? error.message : String(error))) }
  }
  const logicalTrashItems = [...new Map(trashItems.map((item) => [`${item.recordType}:${item.recordId}`, item])).values()]
  return <section className="page settings-page" aria-labelledby="settings-heading">
    <header className="page-heading"><div><span className="eyebrow">PREFERENCES</span><h1 id="settings-heading">设置</h1><p>管理离线数据库、显示密度、质量、迁移与本地快照。</p></div></header>
    <div className="settings-grid">
      <section className="surface settings-card"><h2>常规</h2><dl><div><dt>业务数据目录</dt><dd>{metrics.dataRoot ?? '正在读取'}</dd></div><div><dt>索引状态</dt><dd><span className="status-chip">{metrics.indexState}</span></dd></div><div><dt>记录总数</dt><dd>{metrics.totalRecords}</dd></div></dl><button className="button secondary" onClick={() => void onRefresh()}><RefreshCw size={16} />重新载入数据库</button></section>
      <section className="surface settings-card"><h2>质量中心</h2><p>{quality.length ? `发现 ${quality.length} 个索引问题。` : '当前索引没有质量问题。'}</p>{quality.slice(0, 5).map((issue) => <div className="quality-row" key={`${issue.path}-${issue.category}`}><span className={issue.severity === 'error' ? 'quality-dot error' : 'quality-dot'} /><span><b>{issue.category}</b><small>{issue.message}</small></span></div>)}<h3>附件元数据</h3><p>{attachments.length ? `最近索引 ${attachments.length} 个附件。` : '暂无附件元数据。'}</p></section>
      <section className="surface settings-card migration-card">
        <h2>迁移向导</h2><p>旧库只读预检，完成方案审阅、商品字段映射和配方数量确认后才能执行。</p><button className="button secondary" onClick={() => void chooseMigration()}>选择旧库并预检</button>
        {migration && <>
          <p className="settings-note">文件 {migration.files?.length ?? 0} 项 · 待审阅方案 {migration.reviewRequired?.length ?? 0} 项 · 方案差异报告 {migration.protocolReviewReports?.length ?? 0} 份 · 商品候选 {migration.inventoryCandidates?.length ?? 0} 项 · 文献/总结映射 {migration.literatureMappings?.length ?? 0} 项</p>
          {migration.protocolReviewReports?.map((report) => <details key={report.newId} className="migration-report"><summary>{report.newId} · {report.title}</summary><small>旧编号：{report.oldId} · 源 SHA-256：{report.sourceHash.slice(0, 12)}… · 转换 SHA-256：{report.convertedHash.slice(0, 12)}…</small><small>章节 {report.sections.length} · 材料行 {report.materialCount} · 步骤 {report.stepCount} · 关系 {report.sourceRelations.length} · 附件 {report.attachmentRefs.length}</small><small>目标路径：{report.targetPath}</small></details>)}
          {migration.recipeCountDiscrepancy && <p className="quality-row"><span className="quality-dot" /><span>{migration.recipeCountDiscrepancy}</span></p>}
          {migration.literatureWarnings?.map((item) => <small key={item} className="settings-note">兼容提示：{item}</small>)}
          {migration.literatureMissingAttachments?.map((item) => { const key = `${item.recordId}\u0000${item.reference}`; const decision = missingAttachmentDecisions[key] ?? { confirmed: false, note: '' }; return <div key={`${item.recordId}-${item.reference}`} className="migration-missing-attachment" role="alert"><strong>文献附件阻断 · {item.recordId}</strong><span>{item.reference}</span><small>原始记录：{item.sourcePath}</small><small>待核对文件名：{item.candidateBasename}</small><label className="migration-confirmation"><input type="checkbox" checked={decision.confirmed} onChange={(event) => setMissingAttachmentDecisions((current) => ({ ...current, [key]: { ...decision, confirmed: event.target.checked } }))} />确认缺失文件已核对，并将原引用保留为纯文件名文本</label><label>处理说明<input aria-label={`${item.recordId} 缺失附件处理说明`} value={decision.note} onChange={(event) => setMissingAttachmentDecisions((current) => ({ ...current, [key]: { ...decision, note: event.target.value } }))} /></label></div> })}
          <div className="migration-tools"><button className="button secondary" disabled={!migrationToken} onClick={() => void exportProductTemplate()}>下载商品映射模板</button><button className="button secondary" disabled={!migrationToken} onClick={() => mappingFileInput.current?.click()}>载入已填写模板</button><input ref={mappingFileInput} className="sr-only" type="file" accept=".csv,text/csv" onChange={(event) => void importProductTemplate(event)} /></div>
          {migration.inventoryMappings?.filter((item) => item.recordType === '商品试剂').map((item) => {
            const candidate = migration.inventoryCandidates?.find((value) => value.oldId === item.oldId)
            const override = productOverrides[item.oldId] ?? { manufacturer: confirmedCandidateValue(candidate?.manufacturerRaw), catalogNumber: confirmedCandidateValue(candidate?.catalogNumberRaw), batch: confirmedCandidateValue(candidate?.batchRaw), expiry: candidateDateValue(candidate?.expiryRaw) }
            const blocker = migration.inventoryBlockers?.find((value) => value.includes(item.oldId))
            return <div className="migration-product" key={item.oldId}>
              <div className="migration-product-id"><b>{item.oldId} → {item.newId}</b><small>{item.sourcePath}</small>{candidate && <span className="candidate-note">原始候选：厂家「{candidate.manufacturerRaw || '空'}」· 货号「{candidate.catalogNumberRaw || '空'}」· 批号「{candidate.batchRaw || '空'}」· 有效期「{candidate.expiryRaw || '空'}」</span>}{blocker ? <span className="candidate-blocker">{blocker}</span> : <span className="candidate-ready">来源必填字段已具备，仍需人工核对</span>}</div>
              <label>厂家<input aria-label={`${item.oldId} 厂家`} value={override.manufacturer} onChange={(event) => setProductOverrides((current) => ({ ...current, [item.oldId]: { ...override, manufacturer: event.target.value } }))} /></label>
              <label>货号<input aria-label={`${item.oldId} 货号`} value={override.catalogNumber} onChange={(event) => setProductOverrides((current) => ({ ...current, [item.oldId]: { ...override, catalogNumber: event.target.value } }))} /></label>
              <label>批号<input aria-label={`${item.oldId} 批号`} value={override.batch} onChange={(event) => setProductOverrides((current) => ({ ...current, [item.oldId]: { ...override, batch: event.target.value } }))} /></label>
              <label>有效期<input aria-label={`${item.oldId} 有效期`} type="date" value={override.expiry ?? ''} onChange={(event) => setProductOverrides((current) => ({ ...current, [item.oldId]: { ...override, expiry: event.target.value } }))} /></label>
            </div>
          })}
          {migration.recipeCountDiscrepancy && <label className="migration-confirmation"><input type="checkbox" checked={recipeCountConfirmed} onChange={(event) => setRecipeCountConfirmed(event.target.checked)} />我已核对配方清单，确认当前识别数量与需求数量差异，并保留人工对账记录。</label>}
          {(migration.inventoryMappings?.some((item) => item.recordType === '商品试剂')) && <label className="migration-confirmation"><input type="checkbox" checked={inventoryMappingConfirmed} onChange={(event) => setInventoryMappingConfirmed(event.target.checked)} />我已逐项核对商品厂家、货号、批号和有效期；字段来源与人工确认结果一致。</label>}
          {migration.blockers?.map((item) => <small key={item} className="settings-note">{item}</small>)}
          <div className="migration-actions"><button className="button secondary" disabled={!migrationToken} onClick={() => void reviewMigration()}>提交人工审阅与字段映射</button><button className="button primary" disabled={!migration.ready || Boolean(migration.remainingReviewIds?.length)} onClick={() => void executeMigration()}>执行整批迁移</button></div>
        </>}
        {migrationExecution && <button className="button danger" onClick={() => void window.sciLoom.migrationV1?.rollback(migrationExecution.executionId).then(() => { setMigrationExecution(null); setSettingsMessage('迁移目标已按哈希清单回滚。') })}>回滚本次迁移</button>}
      </section>
      <section className="surface settings-card"><h2>Git 本地快照</h2><p>{git.available ? `分支：${git.branch || '未命名'} · V1 变更 ${gitFiles.length} 个` : (git.message ?? '当前目录未启用 Git。')}</p><button className="button secondary" disabled={!git.available || !gitFiles.length} onClick={() => void confirmGit()}>暂存 V1 Markdown/YAML</button><h2>显示</h2><p>V1 使用浅色主题、紧凑密度和系统字体。</p><div className="settings-note">键盘：Ctrl/Cmd+K 聚焦搜索 · Esc 关闭弹层 · Enter 打开记录</div></section>
      <section className="surface settings-card"><h2>回收站</h2>{logicalTrashItems.length ? logicalTrashItems.map((item) => <div className="quality-row" key={`${item.recordType}:${item.recordId}`}><span><b>{item.recordType} · {item.recordId}</b><small>{item.originalPath}</small></span><button className="link-button" onClick={() => void restoreTrashItem(item.trashId)}>恢复</button></div>) : <p>回收站为空。</p>}</section>
    </div>
    {settingsMessage && <div className="toast success" role="status">{settingsMessage}</div>}
  </section>
}
function EmptyState({ text }: { text: string }): JSX.Element { return <div className="empty-state"><span>{text}</span></div> }
