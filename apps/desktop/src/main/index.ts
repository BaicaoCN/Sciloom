import { app, BrowserWindow, dialog, ipcMain, Menu, screen, shell } from 'electron'
import { randomUUID } from 'node:crypto'
import { join, resolve } from 'node:path'
import { readFile, writeFile, mkdir, cp, access } from 'node:fs/promises'
import { is } from '@electron-toolkit/utils'
import { applicationModules, AttachmentService, ExportService, findResearchVaultRoot, isResearchVaultRoot, isV1BusinessRecordPath, V1WorkspaceService, VaultConflictError, VaultIndexer, VaultRepository, TrashService, InventoryService, ReagentService, ProtocolV1Service, ExperimentV1Service, LiteratureV1Service, MigrationV1Service, GitSnapshotService, WorkbenchV1Service, WindowRegistry, type AuxiliaryWindowKind } from '@sciloom/core'
import { attachmentDeleteConfirmSchema, attachmentDeletePrepareSchema, attachmentPathSchema, attachmentSourceTokenSchema, boundedLimitSchema, closeDecisionSchema, commercialInventoryCreateSchema, confirmationTokenSchema, deleteAttachmentCommandSchema, experimentInputSchema, experimentPlanInputSchema, exportFormatSchema, externalUrlSchema, gitSnapshotConfirmInputSchema, importantEventInputSchema, importAttachmentsCommandSchema, inventorySaveSectionsCommandSchema, inventoryTrashPrepareSchema, listRecordAttachmentsRequestSchema, migrationExecutionIdSchema, migrationGrantTokenSchema, migrationReviewArtifactInputSchema, migrationReviewInputSchema, openDraftRequestSchema, openReaderRequestSchema, preparedInventoryCreateSchema, protocolCopyStepsInputSchema, protocolCreateV1Schema, protocolDraftSaveInputSchema, protocolScaleInputSchema, reagentCsvImportSchema, reagentInputSchema, reagentNameCheckSchema, reagentRecordTypeSchema, reagentRecentInventorySchema, reagentRelationRequestSchema, reagentSaveSectionsCommandSchema, reagentTrashConfirmSchema, reagentTrashPrepareSchema, recordCreateInputSchema, recordIdInputSchema, recordLookupSchema, sampleCsvImportSchema, sampleInputSchema, sampleNameCheckSchema, sampleRecordTypeSchema, sampleRelationRequestSchema, sampleRemovePreparationEventSchema, sampleSaveSectionsCommandSchema, sampleTagMutationSchema, sampleTrashConfirmSchema, sampleTrashPrepareSchema, saveSectionCommandSchema, savedViewInputSchema, searchQuerySchema, trashRecordInputSchema, v1RecordDefinitions, v1RecordSchemas, v1RecordTypeSchema } from '@sciloom/schemas'

interface DesktopUiState { sidebarCollapsed: boolean; sampleSplitRatio: number; lastNormalBounds?: { x: number; y: number; width: number; height: number } }
interface WorkspaceSettings { vaultRoot?: string; ui?: DesktopUiState; recentInventory?: Record<string, string[]> }

let mainWindow: BrowserWindow | null = null
let vault: VaultRepository
let indexer: VaultIndexer
let v1: V1WorkspaceService
let trash: TrashService
let inventory: InventoryService
let reagents: ReagentService
let protocolV1: ProtocolV1Service
let experimentV1: ExperimentV1Service
let literatureV1: LiteratureV1Service
let workbenchV1: WorkbenchV1Service
let attachmentsV1: AttachmentService
let migrationV1: MigrationV1Service
let gitSnapshot: GitSnapshotService
let exportService: ExportService
let closeApproved = false
let boundsSaveTimer: ReturnType<typeof setTimeout> | undefined
const auxiliaryWindows = new WindowRegistry<BrowserWindow>()
const auxiliaryKinds = new Map<number, AuxiliaryWindowKind>()
const auxiliaryCloseApproved = new Set<number>()
// Confirmation tokens are also bound to the main window that prepared them.
// The domain services validate the baseline and expiry; this map enforces the
// renderer-window ownership at the IPC boundary.
const officialUpdateOwners = new Map<string, number>()
type SampleTrashPlan = { ownerWindowId: number; expiresAt: number; sampleId: string; originalPath: string; recordType: string; originalHash: string; relations: Array<{ target: string; field: string; kind: string }> }
const sampleTrashPlans = new Map<string, SampleTrashPlan>()
const sampleTrashTokens = new Map<string, string>()
const completedSampleTrashTokens = new Map<string, { status: 'alreadyTrashed'; trashId: string }>()
const sampleRecordTypes = new Set<string>(sampleRecordTypeSchema.options)
type ReagentTrashPlan = { ownerWindowId: number; expiresAt: number; recordType: '通用试剂' | '商品试剂' | '配制记录'; recordId: string; originalPath: string; originalHash: string; relations: Array<{ target: string; field: string; kind: string }> }
const reagentTrashPlans = new Map<string, ReagentTrashPlan>()
const completedReagentTrashTokens = new Map<string, { status: 'alreadyTrashed'; trashId: string }>()

const settingsPath = () => join(app.getPath('userData'), 'settings.json')
const defaultUiState: DesktopUiState = { sidebarCollapsed: false, sampleSplitRatio: 0.42 }

function requireWritableWindow(event: Electron.IpcMainInvokeEvent): BrowserWindow {
  const source = BrowserWindow.fromWebContents(event.sender)
  if (!source) throw new Error('找不到 IPC 来源窗口')
  if (source === mainWindow || auxiliaryKinds.get(source.webContents.id) === 'draft') return source
  throw new Error('正式阅读窗口为只读模式，不允许写入操作')
}

async function pathExists(path: string): Promise<boolean> {
  try { await access(path); return true } catch { return false }
}

async function migrateLegacyUserData(): Promise<void> {
  const userData = app.getPath('userData')
  const legacy = join(app.getPath('appData'), 'research-workbench')
  if (await pathExists(settingsPath()) || !await pathExists(legacy)) return
  await mkdir(userData, { recursive: true })
  for (const entry of ['settings.json', 'transactions']) {
    const source = join(legacy, entry)
    if (await pathExists(source)) await cp(source, join(userData, entry), { recursive: true, force: false, errorOnExist: false })
  }
}

async function readSettings(): Promise<WorkspaceSettings> {
  try { return JSON.parse(await readFile(settingsPath(), 'utf8')) as WorkspaceSettings } catch { return {} }
}

async function saveSettings(settings: WorkspaceSettings): Promise<void> {
  await mkdir(app.getPath('userData'), { recursive: true })
  await writeFile(settingsPath(), JSON.stringify(settings, null, 2), 'utf8')
}

async function pruneRecentInventory(reagentId: string, rows: Array<{ id: string; status?: string }>): Promise<void> {
  const settings = await readSettings()
  const current = settings.recentInventory?.[reagentId]
  if (!current) return
  const valid = current.filter((id) => rows.some((row) => row.id === id && row.status === '可用'))
  if (valid.length === current.length && valid.every((id, index) => id === current[index])) return
  await saveSettings({ ...settings, recentInventory: { ...(settings.recentInventory ?? {}), [reagentId]: valid } })
}

function rememberCompletedSampleTrashToken(token: string, result: { status: 'alreadyTrashed'; trashId: string }): void {
  completedSampleTrashTokens.set(token, result)
  while (completedSampleTrashTokens.size > 128) {
    const oldest = completedSampleTrashTokens.keys().next().value
    if (!oldest) break
    completedSampleTrashTokens.delete(oldest)
  }
}

function rememberCompletedReagentTrashToken(token: string, result: { status: 'alreadyTrashed'; trashId: string }): void {
  completedReagentTrashTokens.set(token, result)
  while (completedReagentTrashTokens.size > 128) {
    const oldest = completedReagentTrashTokens.keys().next().value
    if (!oldest) break
    completedReagentTrashTokens.delete(oldest)
  }
}

function clampWindowBounds(bounds: { x: number; y: number; width: number; height: number }): { x: number; y: number; width: number; height: number } | null {
  const values = [bounds.x, bounds.y, bounds.width, bounds.height]
  if (!values.every((value) => Number.isFinite(value))) return null
  const display = screen.getDisplayMatching(bounds)
  const area = display.workArea
  const width = Math.min(Math.max(Math.round(bounds.width), 900), area.width)
  const height = Math.min(Math.max(Math.round(bounds.height), 640), area.height)
  const x = Math.min(Math.max(Math.round(bounds.x), area.x), area.x + area.width - width)
  const y = Math.min(Math.max(Math.round(bounds.y), area.y), area.y + area.height - height)
  return { x, y, width, height }
}

async function findSampleDetail(sampleId: string) {
  const matches = (await v1.listRecords()).filter((row) => sampleRecordTypes.has(row.recordType) && row.id === sampleId)
  if (matches.length !== 1) throw new Error(`样品编号不存在或重复：${sampleId}`)
  const detail = await v1.getRecord(matches[0].path)
  if (!sampleRecordTypes.has(String(detail.record.记录类型))) throw new Error('请求的记录不是样品')
  return detail
}

async function rebuildIndexState(): Promise<'updated' | 'queued'> {
  try { await indexer.rebuild(vault); return 'updated' }
  catch (error) { console.error('V1 index update queued:', error); return 'queued' }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>'\"]/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '\"': '&quot;' }[character] ?? character))
}

function markdownForPdf(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  const html: string[] = []
  let inCode = false
  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      html.push(inCode ? '</code></pre>' : '<pre><code>')
      inCode = !inCode
      continue
    }
    if (inCode) { html.push(escapeHtml(line) + '\n'); continue }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading) { html.push(`<h${heading[1].length}>${escapeHtml(heading[2])}</h${heading[1].length}>`); continue }
    if (/^\s*[-*+]\s+/.test(line)) { html.push(`<li>${escapeHtml(line.replace(/^\s*[-*+]\s+/, ''))}</li>`); continue }
    if (!line.trim()) { html.push('<div class="spacer"></div>'); continue }
    html.push(`<p>${escapeHtml(line).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')}</p>`)
  }
  if (inCode) html.push('</code></pre>')
  return html.join('\n')
}

async function exportProtocolPdf(id: string): Promise<{ format: 'pdf'; filename: string; path?: string; supported: boolean; message?: string }> {
  const markdown = await protocolV1.exportMarkdown(id)
  const filename = `${id}.pdf`
  const saveOptions = {
    title: '导出方案 PDF',
    defaultPath: join(app.getPath('downloads'), filename),
    filters: [{ name: 'PDF 文件', extensions: ['pdf'] }]
  }
  const destination = mainWindow ? await dialog.showSaveDialog(mainWindow, saveOptions) : await dialog.showSaveDialog(saveOptions)
  if (destination.canceled || !destination.filePath) return { format: 'pdf', filename, supported: true, message: '已取消 PDF 导出' }
  const printWindow = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } })
  try {
    const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
      @page { size: A4; margin: 18mm; } body { font-family: "Microsoft YaHei", "Segoe UI", sans-serif; color: #0f172a; line-height: 1.55; font-size: 11pt; }
      h1 { color: #1e3a5f; font-size: 22pt; border-bottom: 2px solid #2563eb; padding-bottom: 6pt; } h2 { color: #1e3a5f; font-size: 16pt; margin-top: 18pt; }
      h3 { color: #334155; font-size: 13pt; margin-top: 12pt; } p { margin: 4pt 0; } li { margin: 2pt 0; } .spacer { height: 5pt; }
      pre { white-space: pre-wrap; background: #f1f5f9; padding: 8pt; border-radius: 4pt; }
    </style></head><body>${markdownForPdf(markdown)}</body></html>`
    await printWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
    const pdf = await printWindow.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true })
    await writeFile(destination.filePath, pdf)
    return { format: 'pdf', filename, path: destination.filePath, supported: true }
  } finally {
    if (!printWindow.isDestroyed()) printWindow.destroy()
  }
}

async function configureWorkspace(root: string): Promise<string> {
  const vaultRoot = resolve(root)
  if (!await isResearchVaultRoot(vaultRoot)) throw new Error('所选目录不是有效的科研数据库根目录')
  vault = new VaultRepository(vaultRoot, { transactionRoot: join(app.getPath('userData'), 'transactions') })
  await vault.recoverPendingTransactions()
  v1 = new V1WorkspaceService(vault)
  trash = new TrashService(vault)
  inventory = new InventoryService(v1)
  reagents = new ReagentService(v1, vault)
  protocolV1 = new ProtocolV1Service(vault)
  experimentV1 = new ExperimentV1Service(vault, v1)
  literatureV1 = new LiteratureV1Service(v1, vault)
  workbenchV1 = new WorkbenchV1Service(v1, vault)
  attachmentsV1 = new AttachmentService(vault, v1)
  migrationV1 = new MigrationV1Service(vault)
  gitSnapshot = new GitSnapshotService(vault)
  exportService = new ExportService(vault, protocolV1)
  await v1.ensureStructure()
  indexer?.close()
  indexer = new VaultIndexer(join(app.getPath('userData'), 'index.sqlite'))
  await indexer.open()
  // Open the cached SQLite index before starting the background scan so the shell
  // can render immediately while external changes are reconciled.
  void indexer.rebuild(vault).catch((error) => console.error('V1 background index rebuild failed:', error))
  await saveSettings({ vaultRoot })
  return vaultRoot
}

async function selectWorkspace(): Promise<string | null> {
  while (true) {
    const result = await dialog.showOpenDialog({ title: '首次启动：选择科研数据库根目录', properties: ['openDirectory'] })
    if (result.canceled || !result.filePaths[0]) return null
    try {
      return await configureWorkspace(result.filePaths[0])
    } catch (error) {
      await dialog.showMessageBox({ type: 'error', title: '科研数据库目录无效', message: (error as Error).message, detail: '请选择同时包含 AGENTS.md、00_工作台、01_正式知识库和80_系统规则与模板的目录。' })
    }
  }
}

async function initializeWorkspace(): Promise<string | null> {
  const configuredDevelopmentRoot = process.env.RESEARCH_VAULT_ROOT
  if (configuredDevelopmentRoot && await isResearchVaultRoot(configuredDevelopmentRoot)) return configureWorkspace(configuredDevelopmentRoot)
  const settings = await readSettings()
  if (settings.vaultRoot && await isResearchVaultRoot(settings.vaultRoot)) return configureWorkspace(settings.vaultRoot)
  if (!app.isPackaged) {
    const developmentRoot = await findResearchVaultRoot(app.getAppPath())
    if (developmentRoot) return configureWorkspace(developmentRoot)
  }
  return selectWorkspace()
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 640,
    title: 'SciLoom',
    icon: join(app.getAppPath(), 'build', 'app-icon-rounded.png'),
    frame: false,
    transparent: false,
    backgroundColor: '#eef2f7',
    hasShadow: false,
    thickFrame: true,
    roundedCorners: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  })
  const sendMaximizedState = (): void => mainWindow?.webContents.send('window:maximized-changed', mainWindow.isMaximized())
  mainWindow.on('maximize', sendMaximizedState)
  mainWindow.on('unmaximize', sendMaximizedState)
  const persistNormalBounds = (): void => {
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMaximized() || mainWindow.isMinimized()) return
    if (boundsSaveTimer) clearTimeout(boundsSaveTimer)
    boundsSaveTimer = setTimeout(() => {
      const bounds = mainWindow?.getBounds()
      if (!bounds) return
      void readSettings().then((settings) => saveSettings({ ...settings, ui: { ...(settings.ui ?? defaultUiState), lastNormalBounds: bounds } })).catch(() => undefined)
    }, 250)
  }
  mainWindow.on('resize', persistNormalBounds)
  mainWindow.on('move', persistNormalBounds)
  void readSettings().then((settings) => {
    const bounds = settings.ui?.lastNormalBounds
    if (!bounds || !mainWindow || mainWindow.isDestroyed()) return
    const safeBounds = bounds.width >= 900 && bounds.height >= 640 ? clampWindowBounds(bounds) : null
    if (safeBounds) mainWindow.setBounds(safeBounds)
  }).catch(() => undefined)
  mainWindow.once('closed', () => { closeApproved = false; mainWindow = null })
  mainWindow.on('close', (event) => {
    if (closeApproved) return
    event.preventDefault()
    mainWindow?.webContents.send('window:close-request')
  })
  if (is.dev && process.env.ELECTRON_RENDERER_URL) mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  else mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
}

function openAuxiliaryWindow(kind: AuxiliaryWindowKind, recordId: string, query: string): BrowserWindow {
  const existing = kind === 'draft' ? auxiliaryWindows.find(kind, recordId) : undefined
  if (existing) { existing.window.show(); existing.window.focus(); return existing.window }
  const child = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: kind === 'reader' ? `SciLoom 阅读 · ${recordId}` : `SciLoom 编辑 · ${recordId}`,
    parent: mainWindow ?? undefined,
    webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true, sandbox: true, nodeIntegration: false }
  })
  auxiliaryWindows.register(kind, recordId, child)
  auxiliaryKinds.set(child.webContents.id, kind)
  child.once('closed', () => { auxiliaryWindows.unregisterWindow(child); auxiliaryKinds.delete(child.webContents.id); auxiliaryCloseApproved.delete(child.id) })
  if (kind === 'draft') child.on('close', (event) => {
    if (auxiliaryCloseApproved.has(child.id)) { auxiliaryCloseApproved.delete(child.id); return }
    event.preventDefault()
    child.webContents.send('window:close-request')
  })
  const suffix = `?${query}`
  if (is.dev && process.env.ELECTRON_RENDERER_URL) void child.loadURL(`${process.env.ELECTRON_RENDERER_URL}${suffix}`)
  else void child.loadFile(join(__dirname, '../renderer/index.html'), { search: suffix.slice(1) })
  return child
}

app.whenReady().then(async () => {
  app.setAppUserModelId('io.sciloom.desktop')
  try {
    await migrateLegacyUserData()
  } catch (error) {
    await dialog.showMessageBox({ type: 'warning', title: 'SciLoom 数据迁移提示', message: '旧版本地设置未能自动迁移，将重新选择科研数据库目录。', detail: error instanceof Error ? error.message : String(error) })
  }
  const configured = await initializeWorkspace()
  if (!configured) {
    app.quit()
    return
  }
  if (process.env.SCILOOM_MIGRATE_ONLY === '1') {
    app.quit()
    return
  }
  Menu.setApplicationMenu(null)
  ipcMain.handle('workspace:state', () => ({ vaultRoot: vault.root, modules: applicationModules }))
  ipcMain.handle('workspace:chooseVault', () => selectWorkspace())
  ipcMain.handle('workspace:rebuildIndex', () => indexer.rebuild(vault))
  ipcMain.handle('workspace:indexState', () => indexer.state())
  ipcMain.on('workspace:indexState:subscribe', (event) => {
    const unsubscribe = indexer.onState((state) => event.sender.send('workspace:indexState', state))
    event.sender.once('destroyed', unsubscribe)
  })
  ipcMain.handle('workspace:search', (_event, query: string) => indexer.search(searchQuerySchema.parse(query)))
  ipcMain.handle('uiState:get', async () => (await readSettings()).ui ?? defaultUiState)
  ipcMain.handle('uiState:update', async (_event, input: unknown) => {
    const value = input && typeof input === 'object' ? input as Partial<DesktopUiState> : {}
    const current = (await readSettings()).ui ?? defaultUiState
    const next: DesktopUiState = {
      sidebarCollapsed: typeof value.sidebarCollapsed === 'boolean' ? value.sidebarCollapsed : current.sidebarCollapsed,
      sampleSplitRatio: typeof value.sampleSplitRatio === 'number' && Number.isFinite(value.sampleSplitRatio) ? Math.min(.65, Math.max(.35, value.sampleSplitRatio)) : current.sampleSplitRatio,
      ...(value.lastNormalBounds && typeof value.lastNormalBounds === 'object' ? { lastNormalBounds: value.lastNormalBounds } : current.lastNormalBounds ? { lastNormalBounds: current.lastNormalBounds } : {})
    }
    await saveSettings({ ...(await readSettings()), ui: next })
    return next
  })
  ipcMain.handle('quality:list', (_event, limit?: number) => indexer.listQualityIssues(Math.min(boundedLimitSchema.parse(limit) ?? 200, 1000)))
  ipcMain.handle('quality:indexRuns', (_event, limit?: number) => indexer.listIndexRuns(Math.min(boundedLimitSchema.parse(limit) ?? 20, 100)))
  ipcMain.handle('attachments:list', (_event, limit?: number) => indexer.listAttachments(boundedLimitSchema.parse(limit) ?? 500))
  ipcMain.handle('attachments:inbox', (_event, limit?: number) => indexer.listAttachmentInbox(boundedLimitSchema.parse(limit) ?? 500))
  ipcMain.handle('attachments:references', (_event, path: string) => indexer.listAttachmentReferences(recordLookupSchema.parse(path)))
  ipcMain.handle('externalPaths:list', (_event, limit?: number) => indexer.listExternalPaths(boundedLimitSchema.parse(limit) ?? 500))
  ipcMain.handle('workspace:view:get', (_event, viewId: string) => indexer.getSavedView(recordIdInputSchema.parse(viewId)))
  ipcMain.handle('workspace:view:list', (_event, moduleId: string) => indexer.listSavedViews(recordIdInputSchema.parse(moduleId)))
  ipcMain.handle('workspace:view:delete', (_event, viewId: string) => { requireWritableWindow(_event); indexer.deleteSavedView(recordIdInputSchema.parse(viewId)); return true })
  ipcMain.handle('workspace:view:save', (_event, input) => {
    return indexer.saveSavedView(savedViewInputSchema.parse(input))
  })
  ipcMain.handle('attachments:choose', async (event) => {
    requireWritableWindow(event)
    const selection = await dialog.showOpenDialog({ title: '选择实验附件', properties: ['openFile'] })
    if (selection.canceled || !selection.filePaths[0]) return null
    const token = attachmentsV1.issueSourceToken(selection.filePaths[0])
    return { token, metadata: await attachmentsV1.inspect(token) }
  })
  ipcMain.handle('attachments:chooseMany', async (event) => {
    requireWritableWindow(event)
    const selection = await dialog.showOpenDialog({ title: '选择样品附件', properties: ['openFile', 'multiSelections'] })
    if (selection.canceled || !selection.filePaths.length) return []
    return Promise.all(selection.filePaths.map(async (sourcePath) => {
      const token = attachmentsV1.issueSourceToken(sourcePath)
      return { token, metadata: await attachmentsV1.inspect(token) }
    }))
  })
  ipcMain.handle('attachments:import', (event, token: string, experimentId: string) => { requireWritableWindow(event); return attachmentsV1.import(attachmentSourceTokenSchema.parse(token), recordIdInputSchema.parse(experimentId)) })
  ipcMain.handle('attachments:importMany', async (event, input) => {
    requireWritableWindow(event)
    const result = await attachmentsV1.importMany(importAttachmentsCommandSchema.parse(input))
    try { await indexer.rebuild(vault); return { ...result, indexState: 'updated' as const } }
    catch (error) { console.error('V1 index update queued after sample attachment import:', error); return { ...result, indexState: 'queued' as const } }
  })
  ipcMain.handle('attachments:listForRecord', (_event, input) => {
    const parsed = listRecordAttachmentsRequestSchema.parse(input)
    const load = parsed.recordType === '通用试剂'
      ? () => reagents.get(parsed.recordId)
      : parsed.recordType === '商品试剂' || parsed.recordType === '配制记录'
        ? () => reagents.getInventory(parsed.recordType as '商品试剂' | '配制记录', parsed.recordId)
        : () => findSampleDetail(parsed.recordId)
    return load().then(async (detail) => {
      if (detail.record.记录类型 !== parsed.recordType) throw new Error('附件目标样品类型与记录不匹配')
      return {
      ownerKey: `${parsed.recordType}:${parsed.recordId}`,
      recordHash: detail.hash,
      items: await attachmentsV1.listForRecord(parsed.recordType, parsed.recordId)
      }
    })
  })
  ipcMain.handle('attachments:delete', async (event, input: unknown) => {
    requireWritableWindow(event)
    const parsed = deleteAttachmentCommandSchema.parse(typeof input === 'string' ? { path: input } : input)
    const result = await attachmentsV1.deleteAttachment(parsed.path, parsed.expectedHash)
    try { await indexer.rebuild(vault); return { ...result, indexState: 'updated' as const } } catch (error) { console.error('V1 index update queued after attachment delete:', error); return { ...result, indexState: 'queued' as const } }
  })
  ipcMain.handle('attachments:prepareDelete', async (event, input: unknown) => {
    requireWritableWindow(event)
    const parsed = attachmentDeletePrepareSchema.parse(input)
    return attachmentsV1.prepareDelete(parsed.path, parsed.expectedHash)
  })
  ipcMain.handle('attachments:confirmDelete', async (event, input: unknown) => {
    requireWritableWindow(event)
    const parsed = attachmentDeleteConfirmSchema.parse(input)
    const result = await attachmentsV1.confirmDelete(parsed.token, parsed.confirmation)
    try { await indexer.rebuild(vault); return { ...result, indexState: 'updated' as const } } catch { return { ...result, indexState: 'queued' as const } }
  })
  ipcMain.handle('samples:removePreparationEvent', async (event, input) => {
    requireWritableWindow(event)
    const parsed = sampleRemovePreparationEventSchema.parse(input)
    const result = await attachmentsV1.removePreparationEvent(parsed.recordType, parsed.recordId, parsed.eventGuid, parsed.expectedHash)
    try { await indexer.rebuild(vault); return { ...result, indexState: 'updated' as const } } catch { return { ...result, indexState: 'queued' as const } }
  })
  ipcMain.handle('attachments:open', async (_event, path: string) => {
    const error = await shell.openPath(vault.resolvePath(attachmentPathSchema.parse(path)))
    if (error) throw new Error(error)
    return true
  })
  ipcMain.handle('relationships:list', (_event, target?: string) => indexer.listRelations(target ? recordIdInputSchema.parse(target) : undefined))
  ipcMain.handle('workspace:v1State', async () => ({ ...v1.state(), ...(await v1.metrics()) }))
  ipcMain.handle('workbench:completeTask', (event, taskId: string) => { requireWritableWindow(event); return workbenchV1.completeTask(recordIdInputSchema.parse(taskId)) })
  ipcMain.handle('workbench:createImportantEvent', (event, input) => { requireWritableWindow(event); return workbenchV1.createImportantEvent(importantEventInputSchema.parse(input)) })
  ipcMain.handle('workspace:v1Reload', async () => { await v1.ensureStructure(); const count = await indexer.rebuild(vault); return { count, ...(await v1.metrics()) } })
  ipcMain.handle('records:list', (_event, recordType?: string) => v1.listRecords(recordType ? v1RecordTypeSchema.parse(recordType) : undefined))
  ipcMain.handle('records:get', (_event, pathOrId: string) => v1.getRecord(recordLookupSchema.parse(pathOrId)))
  ipcMain.handle('records:create', async (event, recordType: string, input) => {
    requireWritableWindow(event)
    const parsedType = v1RecordTypeSchema.parse(recordType)
    if (parsedType === '通用试剂' || parsedType === '商品试剂' || parsedType === '配制记录' || parsedType === '实验配方') throw new Error('试剂品类和库存必须通过类型化试剂接口创建；实验配方仅保留迁移期只读解析')
    const result = await v1.createRecord(parsedType, recordCreateInputSchema.parse(input))
    try { await indexer.rebuild(vault); return { ...result, indexState: 'updated' as const } }
    catch (error) { console.error('V1 index update queued after create:', error); return { ...result, indexState: 'queued' as const } }
  })
  ipcMain.handle('records:saveSection', async (event, command) => {
    requireWritableWindow(event)
    const parsed = saveSectionCommandSchema.parse(command)
    try {
      const result = await v1.saveSection(parsed)
      try { await indexer.rebuild(vault); return { ...result, indexState: 'updated' as const } }
      catch (indexError) { console.error('V1 index update queued after save:', indexError); return { ...result, indexState: 'queued' as const } }
    }
    catch (error) {
      if (error instanceof VaultConflictError) return { conflict: true, current: await v1.getRecord(parsed.recordId), changedPaths: [] }
      throw error
    }
  })
  ipcMain.handle('records:trash', async (event, input) => {
    requireWritableWindow(event)
    const parsed = trashRecordInputSchema.parse(input)
    if (v1RecordDefinitions[parsed.recordType].deletionPolicy === 'protected') throw new Error('该记录类型受保护，不能移入回收站')
    const detail = await v1.getRecord(parsed.recordId)
    const canonicalPath = parsed.originalPath.replace(/\\/g, '/')
    const expectedDirectory = `60_SciLoom数据/${v1RecordSchemas[parsed.recordType].directory}/`
    if (detail.record.记录类型 !== parsed.recordType || detail.path.replace(/\\/g, '/') !== canonicalPath || !canonicalPath.startsWith(expectedDirectory) || !isV1BusinessRecordPath(canonicalPath, parsed.recordType)) {
      throw new Error('回收目标与注册表记录不匹配')
    }
    return trash.moveToTrash({ ...parsed, originalPath: canonicalPath, relations: parsed.relations ?? [] })
  })
  ipcMain.handle('records:listTrash', () => trash.list())
  ipcMain.handle('records:restoreTrash', async (event, trashId: string) => { requireWritableWindow(event); const manifest = await trash.restore(recordIdInputSchema.parse(trashId)); return { manifest, indexState: await rebuildIndexState() } })
  ipcMain.handle('samples:restore', async (event, trashId: string) => { requireWritableWindow(event); const manifest = await trash.restore(recordIdInputSchema.parse(trashId)); return { manifest, indexState: await rebuildIndexState() } })
  ipcMain.handle('samples:prepareTrash', async (event, input) => {
    const owner = requireWritableWindow(event)
    const parsed = sampleTrashPrepareSchema.parse(input)
    const detail = await findSampleDetail(parsed.sampleId)
    if (detail.hash !== parsed.expectedHash) throw new Error('样品在回收前已发生外部修改')
    const previousToken = sampleTrashTokens.get(parsed.sampleId)
    if (previousToken) {
      const previous = sampleTrashPlans.get(previousToken)
      if (previous && previous.expiresAt >= Date.now() && previous.originalHash === detail.hash) return { token: previousToken, sampleId: previous.sampleId, originalPath: previous.originalPath, originalHash: previous.originalHash, relations: previous.relations }
      sampleTrashPlans.delete(previousToken)
      sampleTrashTokens.delete(parsed.sampleId)
    }
    const relations = [...indexer.listForwardRelations(detail.path), ...indexer.listBacklinks(parsed.sampleId)].map((item) => ({ sourcePath: item.sourcePath, target: item.target, field: item.field, kind: item.kind }))
    const token = randomUUID()
    const plan: SampleTrashPlan = { ownerWindowId: owner.webContents.id, expiresAt: Date.now() + 5 * 60_000, sampleId: parsed.sampleId, originalPath: detail.path, recordType: String(detail.record.记录类型), originalHash: detail.hash, relations }
    sampleTrashPlans.set(token, plan)
    sampleTrashTokens.set(parsed.sampleId, token)
    return { token, sampleId: parsed.sampleId, originalPath: detail.path, originalHash: detail.hash, relations }
  })
  ipcMain.handle('samples:confirmTrash', async (event, input) => {
    const owner = requireWritableWindow(event)
    const parsed = sampleTrashConfirmSchema.parse(input)
    const plan = sampleTrashPlans.get(parsed.token)
    sampleTrashPlans.delete(parsed.token)
    if (plan) sampleTrashTokens.delete(plan.sampleId)
    if (!plan || plan.ownerWindowId !== owner.webContents.id || plan.expiresAt < Date.now()) {
      const completed = completedSampleTrashTokens.get(parsed.token)
      if (completed) return completed
      throw new Error('回收确认已过期或无效')
    }
    const detail = await findSampleDetail(plan.sampleId)
    if (detail.hash !== plan.originalHash || detail.path !== plan.originalPath) throw new Error('样品在确认回收前已发生外部修改')
    const manifest = await trash.moveToTrash({ trashId: `TRASH-${randomUUID()}`, originalPath: plan.originalPath, recordType: plan.recordType, recordId: plan.sampleId, originalHash: plan.originalHash, relations: plan.relations })
    rememberCompletedSampleTrashToken(parsed.token, { status: 'alreadyTrashed', trashId: manifest.trashId })
    return { status: 'trashed' as const, manifest, trashId: manifest.trashId, changedPaths: [manifest.originalPath, manifest.archivePath], indexState: await rebuildIndexState() }
  })
  ipcMain.handle('samples:list', () => v1.listRecords().then((rows) => rows.filter((row) => ['质粒', '引物', '蛋白', '菌株', '细胞', '其他样品'].includes(row.recordType))))
  ipcMain.handle('samples:get', async (_event, id: string) => {
    const sampleId = recordIdInputSchema.parse(id)
    const matches = (await v1.listRecords()).filter((row) => ['质粒', '引物', '蛋白', '菌株', '细胞', '其他样品'].includes(row.recordType) && row.id === sampleId)
    if (matches.length !== 1) throw new Error(`样品编号不存在或重复：${sampleId}`)
    return v1.getRecord(matches[0].path)
  })
  ipcMain.handle('samples:create', async (event, input) => { requireWritableWindow(event); const result = await inventory.createSample(sampleInputSchema.parse(input)); try { await indexer.rebuild(vault); return { ...result, indexState: 'updated' as const } } catch { return { ...result, indexState: 'queued' as const } } })
  ipcMain.handle('samples:checkName', (_event, input) => { const parsed = sampleNameCheckSchema.parse(input); return inventory.checkSampleName(parsed.type, parsed.name, parsed.excludeId) })
  ipcMain.handle('samples:saveSections', async (event, input) => {
    requireWritableWindow(event)
    const parsed = sampleSaveSectionsCommandSchema.parse(input)
    try {
      const result = await v1.saveSampleSections(parsed)
      try { await indexer.rebuild(vault); return { ...result, indexState: 'updated' as const } } catch { return { ...result, indexState: 'queued' as const } }
    } catch (error) {
      if (error instanceof VaultConflictError) return { conflict: true, current: await v1.getRecord(parsed.sampleId), changedPaths: [] }
      throw error
    }
  })
  ipcMain.handle('samples:relations', async (_event, input) => {
    const parsed = sampleRelationRequestSchema.parse(input)
    const detail = await findSampleDetail(parsed.recordId)
    return indexer.listForwardRelations(detail.path).filter((item) => indexer.hasRecordId(item.target)).map((item) => ({ direction: 'forward' as const, sourcePath: item.sourcePath, sourceRecordId: indexer.recordIdForPath(item.sourcePath) ?? parsed.recordId, target: item.target, field: item.field, kind: item.kind }))
  })
  ipcMain.handle('samples:backlinks', (_event, input) => {
    const parsed = sampleRelationRequestSchema.parse(input)
    return indexer.listBacklinks(parsed.recordId).filter((item) => indexer.recordIdForPath(item.sourcePath)).map((item) => ({ direction: 'backlink' as const, sourcePath: item.sourcePath, sourceRecordId: indexer.recordIdForPath(item.sourcePath) ?? '', target: item.target, field: item.field, kind: item.kind }))
  })
  ipcMain.handle('samples:csvTemplate', () => inventory.sampleCsvTemplate())
  ipcMain.handle('samples:importCsv', async (event, text: string) => { requireWritableWindow(event); const result = await inventory.importSamplesCsv(sampleCsvImportSchema.parse(text)); return { ...result, indexState: await rebuildIndexState() } })
  ipcMain.handle('sampleTags:suggest', (_event, prefix?: string) => inventory.suggestSampleTags(typeof prefix === 'string' ? prefix : ''))
  ipcMain.handle('sampleTags:rename', async (event, input) => { requireWritableWindow(event); const parsed = sampleTagMutationSchema.parse(input); const result = await inventory.mutateSampleTags(parsed.from, parsed.to); return { ...result, indexState: await rebuildIndexState() } })
  ipcMain.handle('sampleTags:merge', async (event, input) => { requireWritableWindow(event); const parsed = sampleTagMutationSchema.parse(input); if (!parsed.to) throw new Error('合并标签需要目标标签'); const result = await inventory.mutateSampleTags(parsed.from, parsed.to); return { ...result, indexState: await rebuildIndexState() } })
  ipcMain.handle('reagents:list', () => reagents.list())
  ipcMain.handle('reagents:get', (_event, id: string) => reagents.get(recordIdInputSchema.parse(id)))
  ipcMain.handle('reagents:checkName', (_event, input) => { const parsed = reagentNameCheckSchema.parse(input); return reagents.checkName(parsed.name, parsed.excludeId) })
  ipcMain.handle('reagents:create', async (event, input) => {
    requireWritableWindow(event)
    const parsed = reagentInputSchema.parse(input)
    const result = await reagents.create({ name: parsed.name, use: typeof parsed.fields?.用途 === 'string' ? parsed.fields.用途 : '', tags: Array.isArray(parsed.fields?.标签) ? parsed.fields.标签.map(String) : [], formula: typeof parsed.fields?.配方与组分 === 'string' ? parsed.fields.配方与组分 : '', body: parsed.body })
    return { ...result, indexState: await rebuildIndexState() }
  })
  ipcMain.handle('reagents:saveSections', async (event, input) => {
    requireWritableWindow(event)
    const parsed = reagentSaveSectionsCommandSchema.parse(input)
    try { return { ...(await reagents.saveSections(parsed)), indexState: await rebuildIndexState() } }
    catch (error) { if (error instanceof VaultConflictError) return { conflict: true, current: await reagents.get(parsed.reagentId), changedPaths: [] }; throw error }
  })
  ipcMain.handle('reagents:relations', async (_event, input) => {
    const parsed = reagentRelationRequestSchema.parse(input)
    const detail = parsed.recordType === '通用试剂' ? await reagents.get(parsed.recordId) : await reagents.getInventory(parsed.recordType as '商品试剂' | '配制记录', parsed.recordId)
    return indexer.listForwardRelations(detail.path).map((item) => ({ direction: 'forward' as const, sourcePath: item.sourcePath, sourceRecordId: indexer.recordIdForPath(item.sourcePath) ?? parsed.recordId, target: item.target, field: item.field, kind: item.kind }))
  })
  ipcMain.handle('reagents:backlinks', (_event, input) => {
    const parsed = reagentRelationRequestSchema.parse(input)
    return indexer.listBacklinks(parsed.recordId).map((item) => ({ direction: 'backlink' as const, sourcePath: item.sourcePath, sourceRecordId: indexer.recordIdForPath(item.sourcePath) ?? '', target: item.target, field: item.field, kind: item.kind }))
  })
  ipcMain.handle('reagentInventory:list', (_event, input: unknown) => {
    const value = input && typeof input === 'object' ? input as { reagentId?: string } : {}
    const reagentId = value.reagentId ? recordIdInputSchema.parse(value.reagentId) : undefined
    return reagents.listInventory(reagentId).then(async (rows) => { if (reagentId) await pruneRecentInventory(reagentId, rows); return rows })
  })
  ipcMain.handle('reagentInventory:get', (_event, input: unknown) => {
    const value = input && typeof input === 'object' ? input as { recordType?: string; recordId?: string } : {}
    if (value.recordType !== '商品试剂' && value.recordType !== '配制记录') throw new Error('库存记录类型无效')
    return reagents.getInventory(value.recordType, recordIdInputSchema.parse(value.recordId))
  })
  ipcMain.handle('reagentInventory:createCommercial', async (event, input) => { requireWritableWindow(event); const parsed = commercialInventoryCreateSchema.parse(input); return { ...(await reagents.createCommercial(parsed)), indexState: await rebuildIndexState() } })
  ipcMain.handle('reagentInventory:createPrepared', async (event, input) => { requireWritableWindow(event); const parsed = preparedInventoryCreateSchema.parse(input); return { ...(await reagents.createPrepared(parsed)), indexState: await rebuildIndexState() } })
  ipcMain.handle('reagentInventory:saveSections', async (event, input) => { requireWritableWindow(event); const parsed = inventorySaveSectionsCommandSchema.parse(input); try { return { ...(await reagents.saveInventory(parsed.recordType, parsed.recordId, parsed.values, parsed.expectedHash)), indexState: await rebuildIndexState() } } catch (error) { if (error instanceof VaultConflictError) return { conflict: true, current: await reagents.getInventory(parsed.recordType, parsed.recordId), changedPaths: [] }; throw error } })
  ipcMain.handle('reagentInventory:selectable', async (_event, input: unknown) => {
    const value = input && typeof input === 'object' ? input as { reagentId?: string; includeDiscarded?: boolean } : {}
    const rows = await reagents.inventoryFor(recordIdInputSchema.parse(value.reagentId))
    return value.includeDiscarded ? rows : rows.filter((row) => row.status === '可用')
  })
  ipcMain.handle('reagentInventory:rememberRecent', async (event, input) => {
    requireWritableWindow(event)
    const parsed = reagentRecentInventorySchema.parse(input)
    const rows = await reagents.inventoryFor(parsed.reagentId)
    const selected = rows.find((row) => row.id === parsed.inventoryId && ((parsed.recordType === '商品试剂' && row.inventoryType === 'commercial') || (parsed.recordType === '配制记录' && row.inventoryType === 'prepared')) && row.status === '可用')
    if (!selected) throw new Error('只能记住存在且可用的库存记录')
    const settings = await readSettings()
    const current = settings.recentInventory ?? {}
    const recent = [parsed.inventoryId, ...(current[parsed.reagentId] ?? []).filter((id) => id !== parsed.inventoryId)].filter((id) => rows.some((row) => row.id === id && row.status === '可用')).slice(0, 10)
    await saveSettings({ ...settings, recentInventory: { ...current, [parsed.reagentId]: recent } })
    return recent
  })
  ipcMain.handle('reagents:csvTemplate', () => reagents.csvTemplate())
  ipcMain.handle('reagents:importCsv', async (event, text: string) => { requireWritableWindow(event); const result = await reagents.importCsv(reagentCsvImportSchema.parse(text)); return { ...result, indexState: await rebuildIndexState() } })
  ipcMain.handle('reagentTags:suggest', (_event, prefix?: string) => reagents.suggestTags(typeof prefix === 'string' ? prefix : ''))
  ipcMain.handle('reagentTags:rename', async (event, input) => { requireWritableWindow(event); const parsed = sampleTagMutationSchema.parse(input); return { ...(await reagents.mutateTags(parsed.from, parsed.to)), indexState: await rebuildIndexState() } })
  ipcMain.handle('reagentTags:merge', async (event, input) => { requireWritableWindow(event); const parsed = sampleTagMutationSchema.parse(input); if (!parsed.to) throw new Error('合并标签需要目标标签'); return { ...(await reagents.mutateTags(parsed.from, parsed.to)), indexState: await rebuildIndexState() } })
  ipcMain.handle('reagents:prepareTrash', async (event, input) => {
    const owner = requireWritableWindow(event)
    const parsed = reagentTrashPrepareSchema.parse(input)
    const detail = await reagents.get(parsed.reagentId)
    if (detail.hash !== parsed.expectedHash) throw new Error('试剂品类在回收前已发生外部修改')
    const children = await reagents.inventoryFor(parsed.reagentId)
    if (children.length) throw new Error(`请先处理该试剂下的库存记录：${children.map((item) => item.id).join('、')}`)
    const relations = indexer.listForwardRelations(detail.path).map((item) => ({ target: item.target, field: item.field, kind: item.kind }))
    const token = randomUUID()
    reagentTrashPlans.set(token, { ownerWindowId: owner.webContents.id, expiresAt: Date.now() + 5 * 60_000, recordType: '通用试剂', recordId: parsed.reagentId, originalPath: detail.path, originalHash: detail.hash, relations })
    return { token, recordId: parsed.reagentId, originalPath: detail.path, originalHash: detail.hash, relations }
  })
  ipcMain.handle('reagents:confirmTrash', async (event, input) => {
    const owner = requireWritableWindow(event)
    const parsed = reagentTrashConfirmSchema.parse(input)
    const plan = reagentTrashPlans.get(parsed.token)
    reagentTrashPlans.delete(parsed.token)
    if (!plan || plan.ownerWindowId !== owner.webContents.id || plan.expiresAt < Date.now()) {
      const completed = completedReagentTrashTokens.get(parsed.token)
      if (completed) return completed
      throw new Error('回收确认已过期或无效')
    }
    const detail = await reagents.get(plan.recordId)
    if (detail.hash !== plan.originalHash || detail.path !== plan.originalPath) throw new Error('试剂品类在确认回收前已发生外部修改')
    const manifest = await trash.moveToTrash({ trashId: `TRASH-${randomUUID()}`, originalPath: plan.originalPath, recordType: plan.recordType, recordId: plan.recordId, originalHash: plan.originalHash, relations: plan.relations })
    rememberCompletedReagentTrashToken(parsed.token, { status: 'alreadyTrashed', trashId: manifest.trashId })
    return { status: 'trashed' as const, manifest, trashId: manifest.trashId, changedPaths: [manifest.originalPath, manifest.archivePath], indexState: await rebuildIndexState() }
  })
  ipcMain.handle('reagentInventory:prepareTrash', async (event, input) => {
    const owner = requireWritableWindow(event)
    const parsed = inventoryTrashPrepareSchema.parse(input)
    const detail = await reagents.getInventory(parsed.recordType, parsed.recordId)
    if (detail.hash !== parsed.expectedHash) throw new Error('库存记录在回收前已发生外部修改')
    const relations = indexer.listForwardRelations(detail.path).map((item) => ({ target: item.target, field: item.field, kind: item.kind }))
    const token = randomUUID()
    reagentTrashPlans.set(token, { ownerWindowId: owner.webContents.id, expiresAt: Date.now() + 5 * 60_000, recordType: parsed.recordType, recordId: parsed.recordId, originalPath: detail.path, originalHash: detail.hash, relations })
    return { token, recordId: parsed.recordId, originalPath: detail.path, originalHash: detail.hash, relations }
  })
  ipcMain.handle('reagentInventory:confirmTrash', async (event, input) => {
    const owner = requireWritableWindow(event)
    const parsed = reagentTrashConfirmSchema.parse(input)
    const plan = reagentTrashPlans.get(parsed.token)
    reagentTrashPlans.delete(parsed.token)
    if (!plan || plan.ownerWindowId !== owner.webContents.id || plan.expiresAt < Date.now()) {
      const completed = completedReagentTrashTokens.get(parsed.token)
      if (completed) return completed
      throw new Error('回收确认已过期或无效')
    }
    const detail = await reagents.getInventory(plan.recordType as '商品试剂' | '配制记录', plan.recordId)
    if (detail.hash !== plan.originalHash || detail.path !== plan.originalPath) throw new Error('库存记录在确认回收前已发生外部修改')
    const manifest = await trash.moveToTrash({ trashId: `TRASH-${randomUUID()}`, originalPath: plan.originalPath, recordType: plan.recordType, recordId: plan.recordId, originalHash: plan.originalHash, relations: plan.relations })
    rememberCompletedReagentTrashToken(parsed.token, { status: 'alreadyTrashed', trashId: manifest.trashId })
    return { status: 'trashed' as const, manifest, trashId: manifest.trashId, changedPaths: [manifest.originalPath, manifest.archivePath], indexState: await rebuildIndexState() }
  })
  ipcMain.handle('reagents:restore', async (event, trashId: string) => { requireWritableWindow(event); return { manifest: await trash.restore(recordIdInputSchema.parse(trashId)), indexState: await rebuildIndexState() } })
  ipcMain.handle('reagentInventory:restore', async (event, trashId: string) => { requireWritableWindow(event); return { manifest: await trash.restore(recordIdInputSchema.parse(trashId)), indexState: await rebuildIndexState() } })
  ipcMain.handle('protocolV1:list', () => protocolV1.list())
  ipcMain.handle('protocolV1:create', (event, input) => { requireWritableWindow(event); const parsed = protocolCreateV1Schema.parse(input); return protocolV1.create(parsed.title, parsed.tags) })
  ipcMain.handle('protocolV1:get', (_event, id: string) => protocolV1.get(recordIdInputSchema.parse(id)))
  ipcMain.handle('protocolV1:getOfficial', (_event, input) => {
    const request = openReaderRequestSchema.parse(input)
    if (request.recordType !== '实验方案') throw new Error('正式阅读器只支持实验方案快照')
    return protocolV1.getOfficial(request.familyId, request.version)
  })
  ipcMain.handle('protocolV1:exportOfficialMarkdown', (_event, input) => {
    const request = openReaderRequestSchema.parse(input)
    return protocolV1.exportOfficialMarkdown(request.familyId, request.version)
  })
  ipcMain.handle('protocolV1:saveDraft', (event, id: string, input) => { requireWritableWindow(event); return protocolV1.saveDraft(recordIdInputSchema.parse(id), protocolDraftSaveInputSchema.parse(input)) })
  ipcMain.handle('protocolV1:aggregateMaterials', (_event, id: string) => protocolV1.aggregateMaterials(recordIdInputSchema.parse(id)))
  ipcMain.handle('protocolV1:scaleSteps', (event, id: string, factor: number) => { requireWritableWindow(event); return protocolV1.scaleSteps(recordIdInputSchema.parse(id), protocolScaleInputSchema.parse(factor)) })
  ipcMain.handle('protocolV1:copySteps', (event, sourceId: string, targetId: string, stepGuids?: string[]) => { requireWritableWindow(event); return protocolV1.copySteps(recordIdInputSchema.parse(sourceId), recordIdInputSchema.parse(targetId), protocolCopyStepsInputSchema.parse(stepGuids)) })
  ipcMain.handle('protocolV1:prepareOfficialUpdate', async (event, id: string) => {
    if (!mainWindow || BrowserWindow.fromWebContents(event.sender) !== mainWindow) throw new Error('正式更新准备只接受主窗口操作')
    const preparation = await protocolV1.prepareOfficialUpdate(recordIdInputSchema.parse(id))
    officialUpdateOwners.set(preparation.token, mainWindow.id)
    return preparation
  })
  ipcMain.handle('protocolV1:confirmOfficialUpdate', async (event, token: string) => {
    if (!mainWindow || BrowserWindow.fromWebContents(event.sender) !== mainWindow) throw new Error('正式更新确认只接受主窗口操作')
    const parsedToken = confirmationTokenSchema.parse(token)
    if (officialUpdateOwners.get(parsedToken) !== mainWindow.id) throw new Error('正式更新确认令牌不属于当前主窗口')
    officialUpdateOwners.delete(parsedToken)
    return protocolV1.confirmOfficialUpdate(parsedToken)
  })
  ipcMain.handle('protocolV1:exportJson', (_event, id: string) => protocolV1.exportJson(recordIdInputSchema.parse(id)))
  ipcMain.handle('protocolV1:exportMarkdown', (_event, id: string) => protocolV1.exportMarkdown(recordIdInputSchema.parse(id)))
  ipcMain.handle('protocolV1:export', (_event, id: string, format: string) => {
    const parsedId = recordIdInputSchema.parse(id)
    const parsedFormat = exportFormatSchema.parse(format)
    if (parsedFormat === 'pdf') return exportProtocolPdf(parsedId)
    return exportService.exportProtocol(parsedId, parsedFormat)
  })
  ipcMain.handle('experimentV1:createPlan', (event, input) => { requireWritableWindow(event); return experimentV1.createPlan(experimentPlanInputSchema.parse(input)) })
  ipcMain.handle('experimentV1:getPlan', (_event, id: string) => experimentV1.getPlan(recordIdInputSchema.parse(id)))
  ipcMain.handle('experimentV1:createExperiment', (event, input) => { requireWritableWindow(event); return experimentV1.createExperiment(experimentInputSchema.parse(input)) })
  ipcMain.handle('experimentV1:freezePlan', (event, id: string) => { requireWritableWindow(event); return experimentV1.freezePlan(recordIdInputSchema.parse(id)) })
  ipcMain.handle('literatureV1:readingGate', (_event, id: string) => literatureV1.readingGate(recordIdInputSchema.parse(id)))
  ipcMain.handle('literatureV1:createWeeklySnapshot', (event) => { requireWritableWindow(event); return literatureV1.createWeeklySnapshot() })
  ipcMain.handle('literatureV1:createMonthlySnapshot', (event) => { requireWritableWindow(event); return literatureV1.createMonthlySnapshot() })
  ipcMain.handle('literatureV1:createYearlySnapshot', (event) => { requireWritableWindow(event); return literatureV1.createYearlySnapshot() })
  ipcMain.handle('migrationV1:grantSource', async (_event) => {
    if (!mainWindow || BrowserWindow.fromWebContents(_event.sender) !== mainWindow) throw new Error('迁移源授权只接受主窗口操作')
    const selection = await dialog.showOpenDialog(mainWindow, { title: '选择旧科研库只读源目录', properties: ['openDirectory'] })
    if (selection.canceled || !selection.filePaths[0]) return null
    return migrationV1.grantSource(selection.filePaths[0])
  })
  ipcMain.handle('migrationV1:preflight', (_event, token: string) => migrationV1.preflight(migrationGrantTokenSchema.parse(token)))
  ipcMain.handle('migrationV1:exportProductTemplate', (_event, token: string) => migrationV1.exportProductMappingTemplate(migrationGrantTokenSchema.parse(token)))
  ipcMain.handle('migrationV1:review', (event, token: string, input) => { requireWritableWindow(event); return migrationV1.review(migrationGrantTokenSchema.parse(token), migrationReviewInputSchema.parse(input)) })
  ipcMain.handle('migrationV1:applyReviewArtifacts', (event, token: string, input) => { requireWritableWindow(event); return migrationV1.applyReviewArtifacts(migrationGrantTokenSchema.parse(token), migrationReviewArtifactInputSchema.parse(input)) })
  ipcMain.handle('migrationV1:execute', (_event, token: string) => {
    if (!mainWindow || BrowserWindow.fromWebContents(_event.sender) !== mainWindow) throw new Error('迁移执行只接受主窗口操作')
    return migrationV1.execute(migrationGrantTokenSchema.parse(token))
  })
  ipcMain.handle('migrationV1:rollback', (_event, executionId: string) => {
    if (!mainWindow || BrowserWindow.fromWebContents(_event.sender) !== mainWindow) throw new Error('迁移回滚只接受主窗口操作')
    return migrationV1.rollback(migrationExecutionIdSchema.parse(executionId))
  })
  ipcMain.handle('gitSnapshot:status', () => gitSnapshot.status())
  ipcMain.handle('gitSnapshot:prepare', () => gitSnapshot.prepareSnapshot())
  ipcMain.handle('gitSnapshot:confirm', (_event, input) => {
    if (!mainWindow || BrowserWindow.fromWebContents(_event.sender) !== mainWindow) throw new Error('Git 快照确认只接受主窗口操作')
    return gitSnapshot.confirmSnapshot(gitSnapshotConfirmInputSchema.parse(input).files)
  })
  ipcMain.handle('workspace:openExternal', async (_event, value: string) => {
    await shell.openExternal(externalUrlSchema.parse(value))
  })
  ipcMain.handle('window:minimize', (event) => BrowserWindow.fromWebContents(event.sender)?.minimize())
  ipcMain.handle('window:toggleMaximize', (event) => {
    const source = BrowserWindow.fromWebContents(event.sender)
    if (!source) return false
    if (source.isMaximized()) source.unmaximize()
    else source.maximize()
    return source.isMaximized()
  })
  ipcMain.handle('window:close', (event) => BrowserWindow.fromWebContents(event.sender)?.close())
  ipcMain.handle('window:close-response', (event, decision: 'save' | 'discard' | 'cancel') => {
    decision = closeDecisionSchema.parse(decision)
    const source = BrowserWindow.fromWebContents(event.sender)
    if (!source || source !== mainWindow) throw new Error('关闭确认只接受主窗口响应')
    if (decision === 'cancel') return false
    closeApproved = true
    source.close()
    return true
  })
  ipcMain.handle('window:isMaximized', (event) => BrowserWindow.fromWebContents(event.sender)?.isMaximized() ?? false)
  ipcMain.handle('window:openReader', (_event, input) => {
    const request = openReaderRequestSchema.parse(input)
    const key = `${request.recordType}:${request.familyId}:v${request.version}`
    const query = `window=reader&recordType=${encodeURIComponent(request.recordType)}&familyId=${encodeURIComponent(request.familyId)}&version=${encodeURIComponent(request.version)}`
    return Boolean(openAuxiliaryWindow('reader', key, query))
  })
  ipcMain.handle('window:openDraft', (_event, input) => {
    const request = openDraftRequestSchema.parse(input)
    const query = `window=draft&draftId=${encodeURIComponent(request.draftId)}`
    return Boolean(openAuxiliaryWindow('draft', request.draftId, query))
  })
  ipcMain.handle('window:closeGuard', (event, decision: 'save' | 'discard' | 'cancel') => {
    decision = closeDecisionSchema.parse(decision)
    const source = BrowserWindow.fromWebContents(event.sender)
    if (!source) throw new Error('关闭保护找不到来源窗口')
    if (decision === 'cancel') return false
    if (source !== mainWindow && auxiliaryKinds.get(source.webContents.id) === 'draft') auxiliaryCloseApproved.add(source.id)
    source.close()
    return true
  })
  createWindow()
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow() })
})

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
app.on('before-quit', () => indexer?.close())
