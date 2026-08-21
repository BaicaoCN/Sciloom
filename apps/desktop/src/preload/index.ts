import { contextBridge, ipcRenderer } from 'electron'

const api = {
  windowControls: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    toggleMaximize: () => ipcRenderer.invoke('window:toggleMaximize'),
    close: () => ipcRenderer.invoke('window:close'),
    respondClose: (decision: 'save' | 'discard' | 'cancel') => ipcRenderer.invoke('window:close-response', decision),
    closeGuard: (decision: 'save' | 'discard' | 'cancel') => ipcRenderer.invoke('window:closeGuard', decision),
    openReader: (input: unknown) => ipcRenderer.invoke('window:openReader', input),
    openDraft: (input: unknown) => ipcRenderer.invoke('window:openDraft', input),
    onCloseRequest: (callback: () => void) => {
      const listener = (): void => callback()
      ipcRenderer.on('window:close-request', listener)
      return () => ipcRenderer.removeListener('window:close-request', listener)
    },
    isMaximized: () => ipcRenderer.invoke('window:isMaximized'),
    onMaximizedChange: (callback: (maximized: boolean) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, maximized: boolean): void => callback(maximized)
      ipcRenderer.on('window:maximized-changed', listener)
      return () => ipcRenderer.removeListener('window:maximized-changed', listener)
    }
  },
  workspace: {
    state: () => ipcRenderer.invoke('workspace:state'),
    chooseVault: () => ipcRenderer.invoke('workspace:chooseVault'),
    rebuildIndex: () => ipcRenderer.invoke('workspace:rebuildIndex'),
    indexState: () => ipcRenderer.invoke('workspace:indexState'),
    onIndexState: (callback: (state: unknown) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, state: unknown): void => callback(state)
      ipcRenderer.on('workspace:indexState', listener)
      ipcRenderer.send('workspace:indexState:subscribe')
      return () => ipcRenderer.removeListener('workspace:indexState', listener)
    },
    search: (query: string) => ipcRenderer.invoke('workspace:search', query),
    openExternal: (url: string) => ipcRenderer.invoke('workspace:openExternal', url),
    v1State: () => ipcRenderer.invoke('workspace:v1State'),
    v1Reload: () => ipcRenderer.invoke('workspace:v1Reload')
    ,completeTask: (taskId: string) => ipcRenderer.invoke('workbench:completeTask', taskId)
    ,createImportantEvent: (input: unknown) => ipcRenderer.invoke('workbench:createImportantEvent', input)
    ,qualityList: (limit?: number) => ipcRenderer.invoke('quality:list', limit)
    ,indexRuns: (limit?: number) => ipcRenderer.invoke('quality:indexRuns', limit)
    ,attachmentsList: (limit?: number) => ipcRenderer.invoke('attachments:list', limit)
    ,attachmentsInbox: (limit?: number) => ipcRenderer.invoke('attachments:inbox', limit)
    ,attachmentReferences: (path: string) => ipcRenderer.invoke('attachments:references', path)
    ,externalPathsList: (limit?: number) => ipcRenderer.invoke('externalPaths:list', limit)
    ,getSavedView: (viewId: string) => ipcRenderer.invoke('workspace:view:get', viewId)
    ,listSavedViews: (moduleId: string) => ipcRenderer.invoke('workspace:view:list', moduleId)
    ,deleteSavedView: (viewId: string) => ipcRenderer.invoke('workspace:view:delete', viewId)
    ,saveSavedView: (input: unknown) => ipcRenderer.invoke('workspace:view:save', input)
    ,relationsList: (target?: string) => ipcRenderer.invoke('relationships:list', target)
  },
  uiState: {
    get: () => ipcRenderer.invoke('uiState:get'),
    update: (input: unknown) => ipcRenderer.invoke('uiState:update', input)
  },
  attachments: {
    chooseMany: () => ipcRenderer.invoke('attachments:chooseMany'),
    importMany: (input: unknown) => ipcRenderer.invoke('attachments:importMany', input),
    listForRecord: (input: unknown) => ipcRenderer.invoke('attachments:listForRecord', input),
    delete: (input: unknown) => ipcRenderer.invoke('attachments:delete', input),
    prepareDelete: (input: unknown) => ipcRenderer.invoke('attachments:prepareDelete', input),
    confirmDelete: (input: unknown) => ipcRenderer.invoke('attachments:confirmDelete', input),
    open: (path: string) => ipcRenderer.invoke('attachments:open', path)
  },
  records: {
    list: (recordType?: string) => ipcRenderer.invoke('records:list', recordType),
    get: (pathOrId: string) => ipcRenderer.invoke('records:get', pathOrId),
    create: (recordType: string, input: unknown) => ipcRenderer.invoke('records:create', recordType, input),
    saveSection: (command: unknown) => ipcRenderer.invoke('records:saveSection', command)
    ,trash: (input: unknown) => ipcRenderer.invoke('records:trash', input)
    ,listTrash: () => ipcRenderer.invoke('records:listTrash')
    ,restoreTrash: (trashId: string) => ipcRenderer.invoke('records:restoreTrash', trashId)
  },
  samples: {
    list: () => ipcRenderer.invoke('samples:list'),
    get: (id: string) => ipcRenderer.invoke('samples:get', id),
    create: (input: unknown) => ipcRenderer.invoke('samples:create', input),
    checkName: (input: unknown) => ipcRenderer.invoke('samples:checkName', input),
    saveSections: (input: unknown) => ipcRenderer.invoke('samples:saveSections', input),
    removePreparationEvent: (input: unknown) => ipcRenderer.invoke('samples:removePreparationEvent', input),
    prepareTrash: (input: unknown) => ipcRenderer.invoke('samples:prepareTrash', input),
    confirmTrash: (input: unknown) => ipcRenderer.invoke('samples:confirmTrash', input),
    restore: (trashId: string) => ipcRenderer.invoke('samples:restore', trashId),
    relations: (input: unknown) => ipcRenderer.invoke('samples:relations', input),
    backlinks: (input: unknown) => ipcRenderer.invoke('samples:backlinks', input),
    csvTemplate: () => ipcRenderer.invoke('samples:csvTemplate'),
    importCsv: (text: string) => ipcRenderer.invoke('samples:importCsv', text),
    tagSuggestions: (prefix?: string) => ipcRenderer.invoke('sampleTags:suggest', prefix),
    renameTag: (input: unknown) => ipcRenderer.invoke('sampleTags:rename', input),
    mergeTag: (input: unknown) => ipcRenderer.invoke('sampleTags:merge', input)
  },
  reagents: {
    list: () => ipcRenderer.invoke('reagents:list'),
    get: (id: string) => ipcRenderer.invoke('reagents:get', id),
    create: (input: unknown) => ipcRenderer.invoke('reagents:create', input),
    checkName: (input: unknown) => ipcRenderer.invoke('reagents:checkName', input),
    saveSections: (input: unknown) => ipcRenderer.invoke('reagents:saveSections', input),
    relations: (input: unknown) => ipcRenderer.invoke('reagents:relations', input),
    backlinks: (input: unknown) => ipcRenderer.invoke('reagents:backlinks', input),
    prepareTrash: (input: unknown) => ipcRenderer.invoke('reagents:prepareTrash', input),
    confirmTrash: (input: unknown) => ipcRenderer.invoke('reagents:confirmTrash', input),
    restore: (trashId: string) => ipcRenderer.invoke('reagents:restore', trashId),
    csvTemplate: () => ipcRenderer.invoke('reagents:csvTemplate'),
    importCsv: (text: string) => ipcRenderer.invoke('reagents:importCsv', text),
    tagSuggestions: (prefix?: string) => ipcRenderer.invoke('reagentTags:suggest', prefix),
    renameTag: (input: unknown) => ipcRenderer.invoke('reagentTags:rename', input),
    mergeTag: (input: unknown) => ipcRenderer.invoke('reagentTags:merge', input)
  },
  reagentInventory: {
    list: (input?: unknown) => ipcRenderer.invoke('reagentInventory:list', input),
    get: (input: unknown) => ipcRenderer.invoke('reagentInventory:get', input),
    createCommercial: (input: unknown) => ipcRenderer.invoke('reagentInventory:createCommercial', input),
    createPrepared: (input: unknown) => ipcRenderer.invoke('reagentInventory:createPrepared', input),
    saveSections: (input: unknown) => ipcRenderer.invoke('reagentInventory:saveSections', input),
    selectable: (input: unknown) => ipcRenderer.invoke('reagentInventory:selectable', input),
    rememberRecent: (input: unknown) => ipcRenderer.invoke('reagentInventory:rememberRecent', input),
    prepareTrash: (input: unknown) => ipcRenderer.invoke('reagentInventory:prepareTrash', input),
    confirmTrash: (input: unknown) => ipcRenderer.invoke('reagentInventory:confirmTrash', input),
    restore: (trashId: string) => ipcRenderer.invoke('reagentInventory:restore', trashId)
  },
  protocolV1: {
    list: () => ipcRenderer.invoke('protocolV1:list'),
    create: (title: string, tags?: string[]) => ipcRenderer.invoke('protocolV1:create', { title, tags }),
    get: (id: string) => ipcRenderer.invoke('protocolV1:get', id),
    getOfficial: (input: unknown) => ipcRenderer.invoke('protocolV1:getOfficial', input),
    exportOfficialMarkdown: (input: unknown) => ipcRenderer.invoke('protocolV1:exportOfficialMarkdown', input),
    saveDraft: (id: string, input: unknown) => ipcRenderer.invoke('protocolV1:saveDraft', id, input),
    aggregateMaterials: (id: string) => ipcRenderer.invoke('protocolV1:aggregateMaterials', id),
    scaleSteps: (id: string, factor: number) => ipcRenderer.invoke('protocolV1:scaleSteps', id, factor),
    copySteps: (sourceId: string, targetId: string, stepGuids?: string[]) => ipcRenderer.invoke('protocolV1:copySteps', sourceId, targetId, stepGuids),
    prepareOfficialUpdate: (id: string) => ipcRenderer.invoke('protocolV1:prepareOfficialUpdate', id),
    confirmOfficialUpdate: (token: string) => ipcRenderer.invoke('protocolV1:confirmOfficialUpdate', token),
    exportJson: (id: string) => ipcRenderer.invoke('protocolV1:exportJson', id)
    ,exportMarkdown: (id: string) => ipcRenderer.invoke('protocolV1:exportMarkdown', id)
    ,export: (id: string, format: 'json' | 'markdown' | 'pdf') => ipcRenderer.invoke('protocolV1:export', id, format)
  },
  experimentV1: {
    createPlan: (input: unknown) => ipcRenderer.invoke('experimentV1:createPlan', input),
    getPlan: (id: string) => ipcRenderer.invoke('experimentV1:getPlan', id),
    createExperiment: (input: unknown) => ipcRenderer.invoke('experimentV1:createExperiment', input),
    freezePlan: (id: string) => ipcRenderer.invoke('experimentV1:freezePlan', id)
  },
  literatureV1: {
    readingGate: (id: string) => ipcRenderer.invoke('literatureV1:readingGate', id),
    createWeeklySnapshot: () => ipcRenderer.invoke('literatureV1:createWeeklySnapshot'),
    createMonthlySnapshot: () => ipcRenderer.invoke('literatureV1:createMonthlySnapshot'),
    createYearlySnapshot: () => ipcRenderer.invoke('literatureV1:createYearlySnapshot')
  },
  migrationV1: {
    grantSource: () => ipcRenderer.invoke('migrationV1:grantSource'),
    preflight: (token: string) => ipcRenderer.invoke('migrationV1:preflight', token),
    exportProductTemplate: (token: string) => ipcRenderer.invoke('migrationV1:exportProductTemplate', token),
    review: (token: string, input: unknown) => ipcRenderer.invoke('migrationV1:review', token, input),
    applyReviewArtifacts: (token: string, input: unknown) => ipcRenderer.invoke('migrationV1:applyReviewArtifacts', token, input),
    execute: (token: string) => ipcRenderer.invoke('migrationV1:execute', token),
    rollback: (executionId: string) => ipcRenderer.invoke('migrationV1:rollback', executionId)
  },
  gitSnapshot: {
    status: () => ipcRenderer.invoke('gitSnapshot:status'),
    prepare: () => ipcRenderer.invoke('gitSnapshot:prepare'),
    confirm: (input: unknown) => ipcRenderer.invoke('gitSnapshot:confirm', input)
  },
}

contextBridge.exposeInMainWorld('sciLoom', api)
