import { useEffect, useMemo, useRef, useState, type JSX } from 'react'
import { flexRender, getCoreRowModel, getSortedRowModel, useReactTable, type ColumnDef, type SortingState } from '@tanstack/react-table'
import { useVirtualizer } from '@tanstack/react-virtual'

export interface VirtualRecordRow { path: string; title: string; recordType: string; id: string; status?: string; updatedAt?: string; location?: string; tags?: string[]; use?: string; commercialCount?: number; preparedCount?: number; expiringCount?: number }

type SavedDefinition = { sorting?: SortingState; hidden?: Record<string, boolean>; filter?: string; scrollTop?: number; externalFilters?: Record<string, string> }
type SavedView = { viewId: string; moduleId: string; name: string; definition: SavedDefinition }

export function VirtualRecordTable({ rows, selectedPath, onOpen, viewId, showFilter = true, externalFilters, onExternalFiltersChange }: { rows: VirtualRecordRow[]; selectedPath?: string; onOpen: (row: VirtualRecordRow) => void; viewId?: string; showFilter?: boolean; externalFilters?: Record<string, string>; onExternalFiltersChange?: (filters: Record<string, string>) => void }): JSX.Element {
  const moduleNamespace = rows.some((row) => ['质粒', '引物', '蛋白', '菌株', '细胞', '其他样品'].includes(row.recordType)) ? 'samples'
    : rows.some((row) => ['实验计划', '实验记录'].includes(row.recordType)) ? 'experiments'
      : rows.some((row) => ['通用试剂', '商品试剂', '实验配方', '配制记录'].includes(row.recordType)) ? 'reagents'
        : rows.some((row) => ['文献条目', '文献精读', '主题汇报'].includes(row.recordType)) ? 'literature'
          : rows.length ? `module-${rows[0].recordType}` : 'records'
  const resolvedViewId = viewId ?? moduleNamespace
  const [sorting, setSorting] = useState<SortingState>([])
  const [hidden, setHidden] = useState<Record<string, boolean>>({})
  const [filter, setFilter] = useState('')
  const [savedViews, setSavedViews] = useState<SavedView[]>([])
  const [selectedViewId, setSelectedViewId] = useState('view-' + resolvedViewId)
  const [viewName, setViewName] = useState('')
  const parentRef = useRef<HTMLDivElement>(null)
  const filteredRows = useMemo(() => {
    const needle = filter.trim().toLocaleLowerCase()
    return needle ? rows.filter((row) => `${row.title} ${row.recordType} ${row.id} ${row.status ?? ''} ${row.location ?? ''} ${(row.tags ?? []).join(' ')}`.toLocaleLowerCase().includes(needle)) : rows
  }, [filter, rows])
  const applyView = (view: SavedView): void => {
    setSelectedViewId(view.viewId)
    if (view.definition.sorting) setSorting(view.definition.sorting)
    if (view.definition.hidden) setHidden(view.definition.hidden)
    setFilter(view.definition.filter ?? '')
    if (view.definition.externalFilters && onExternalFiltersChange) onExternalFiltersChange(view.definition.externalFilters)
    if (typeof view.definition.scrollTop === 'number' && parentRef.current) parentRef.current.scrollTop = view.definition.scrollTop
  }
  const saveNamedView = async (): Promise<void> => {
    if (!window.sciLoom?.workspace.saveSavedView) return
    const enteredName = viewName.trim()
    const name = enteredName || '默认视图'
    const viewId = enteredName && selectedViewId === 'view-' + resolvedViewId ? 'view-' + resolvedViewId + '-' + Date.now() : selectedViewId || ('view-' + resolvedViewId + '-' + Date.now())
    const saved = await window.sciLoom.workspace.saveSavedView({ viewId, moduleId: resolvedViewId, name, definition: { sorting, hidden, filter, externalFilters, scrollTop: parentRef.current?.scrollTop ?? 0 } }) as SavedView
    setSelectedViewId(saved.viewId)
    setViewName(enteredName ? saved.name : '')
    setSavedViews((current) => [saved, ...current.filter((item) => item.viewId !== saved.viewId)])
  }
  const deleteView = async (): Promise<void> => {
    if (!selectedViewId || selectedViewId === 'view-' + resolvedViewId || !window.sciLoom?.workspace.deleteSavedView) return
    await window.sciLoom.workspace.deleteSavedView(selectedViewId)
    setSavedViews((current) => current.filter((item) => item.viewId !== selectedViewId))
    setSelectedViewId('view-' + resolvedViewId)
    setViewName('')
  }
  useEffect(() => {
    if (typeof window === 'undefined' || !window.sciLoom?.workspace.listSavedViews) return
    void window.sciLoom.workspace.listSavedViews(resolvedViewId).then((views) => setSavedViews(views as SavedView[])).catch(() => undefined)
  }, [resolvedViewId])
  useEffect(() => {
    if (typeof window === 'undefined' || !window.sciLoom?.workspace.getSavedView) return
    void window.sciLoom.workspace.getSavedView(`view-${resolvedViewId}`).then((saved) => {
      const definition = (saved as { definition?: SavedDefinition } | null)?.definition
      if (definition?.sorting) setSorting(definition.sorting)
      if (definition?.hidden) setHidden(definition.hidden)
      if (typeof definition?.filter === 'string') setFilter(definition.filter)
      if (definition?.externalFilters && onExternalFiltersChange) onExternalFiltersChange(definition.externalFilters)
      if (typeof definition?.scrollTop === 'number' && parentRef.current) parentRef.current.scrollTop = definition.scrollTop
    }).catch(() => undefined)
  }, [resolvedViewId])
  const columns = useMemo<ColumnDef<VirtualRecordRow>[]>(() => [
    { accessorKey: 'recordType', header: '类型', enableSorting: true, cell: (info) => <span className="record-type">{String(info.getValue())}</span> },
    { accessorKey: 'title', header: '标题', enableSorting: true, cell: (info) => <b>{String(info.getValue())}</b> },
    { accessorKey: 'id', header: '编号', enableSorting: true },
    ...(resolvedViewId === 'reagents' ? [
      { accessorKey: 'use', header: '用途', enableSorting: true, cell: (info) => <span>{String(info.getValue() ?? '—')}</span> },
      { accessorKey: 'commercialCount', header: '商业库存', enableSorting: true, cell: (info) => <span>{String(info.getValue() ?? 0)}</span> },
      { accessorKey: 'preparedCount', header: '自配库存', enableSorting: true, cell: (info) => <span>{String(info.getValue() ?? 0)}</span> },
      { accessorKey: 'expiringCount', header: '七日到期', enableSorting: true, cell: (info) => <span>{String(info.getValue() ?? 0)}</span> }
    ] as ColumnDef<VirtualRecordRow>[] : []),
    { accessorKey: 'status', header: '状态', enableSorting: true, cell: (info) => <span className="status-chip">{String(info.getValue() ?? '可用')}</span> },
    { accessorKey: 'location', header: '位置', enableSorting: true, cell: (info) => <span>{String(info.getValue() ?? '—')}</span> },
    { accessorKey: 'updatedAt', header: '更新时间', enableSorting: true, cell: (info) => <small>{String(info.getValue() ?? '—')}</small> },
  ], [])
  const table = useReactTable({ data: filteredRows, columns, state: { sorting, columnVisibility: hidden }, onSortingChange: setSorting, onColumnVisibilityChange: setHidden, getCoreRowModel: getCoreRowModel(), getSortedRowModel: getSortedRowModel() })
  const virtualizer = useVirtualizer({ count: table.getRowModel().rows.length, getScrollElement: () => parentRef.current, estimateSize: () => 36, overscan: 12, getItemKey: (index) => table.getRowModel().rows[index]?.id ?? index })
  const virtualRows = virtualizer.getVirtualItems()
  const visibleRows = virtualRows.length ? virtualRows : table.getRowModel().rows.slice(0, 100).map((row, index) => ({ index, start: index * 36, size: 36, end: (index + 1) * 36, key: row.id }))
  return <div className="virtual-table-wrap" ref={parentRef} role="region" aria-label="记录表格" tabIndex={0}>
    <div className="table-options" aria-label="表格视图选项">{showFilter && <label>筛选<input aria-label="表格筛选" value={filter} onChange={(event) => setFilter(event.target.value)} /></label>}{table.getAllLeafColumns().map((column) => <label key={column.id}><input type="checkbox" checked={column.getIsVisible()} onChange={column.getToggleVisibilityHandler()} />{String(column.columnDef.header)}</label>)}<label>已保存视图<select aria-label="已保存视图" value={selectedViewId} onChange={(event) => { const selected = savedViews.find((item) => item.viewId === event.target.value); if (selected) applyView(selected); else setSelectedViewId(event.target.value) }}><option value={'view-' + resolvedViewId}>默认视图</option>{savedViews.filter((item) => item.viewId !== 'view-' + resolvedViewId).map((item) => <option key={item.viewId} value={item.viewId}>{item.name}</option>)}</select></label><input aria-label="视图名称" placeholder="新视图名称" value={viewName} onChange={(event) => setViewName(event.target.value)} /><button className="link-button" onClick={() => void saveNamedView()}>保存视图</button><button className="link-button" disabled={selectedViewId === 'view-' + resolvedViewId} onClick={() => void deleteView()}>删除视图</button></div>
    <table className="virtual-record-table"><thead><tr>{table.getHeaderGroups()[0]?.headers.map((header) => <th key={header.id} scope="col" aria-sort={header.column.getIsSorted() === 'asc' ? 'ascending' : header.column.getIsSorted() === 'desc' ? 'descending' : 'none'}><button className="table-sort" onClick={header.column.getToggleSortingHandler()} aria-label={`按${String(header.column.columnDef.header)}排序`}>{flexRender(header.column.columnDef.header, header.getContext())}{header.column.getIsSorted() === 'asc' ? ' ↑' : header.column.getIsSorted() === 'desc' ? ' ↓' : ''}</button></th>)}</tr></thead>
      <tbody style={{ height: `${virtualizer.getTotalSize()}px`, position: 'relative' }}>{visibleRows.map((virtualRow) => { const row = table.getRowModel().rows[virtualRow.index]; if (!row) return null; return <tr key={row.id} className={selectedPath === row.original.path ? 'selected' : undefined} style={{ position: 'absolute', transform: `translateY(${virtualRow.start}px)`, width: '100%' }} onClick={() => onOpen(row.original)} tabIndex={0} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onOpen(row.original) } }}>{row.getVisibleCells().map((cell) => <td key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>)}</tr> })}</tbody>
    </table>
  </div>
}
