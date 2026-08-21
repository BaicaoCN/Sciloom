// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { axe } from 'vitest-axe'
import { App } from './App'

const labels = {
  recordType: '\u8BB0\u5F55\u7C7B\u578B',
  schemaVersion: '\u6A21\u5F0F\u7248\u672C',
  protocol: '\u5B9E\u9A8C\u65B9\u6848',
  protocolId: '\u65B9\u6848\u7F16\u53F7',
  title: '\u6807\u9898',
  status: '\u72B6\u6001',
  draft: '\u8349\u7A3F',
  workbench: '\u5DE5\u4F5C\u53F0',
  navigation: '\u79D1\u7814\u6A21\u5757',
  body: '\u6B63\u6587',
  save: '\u4FDD\u5B58\u5206\u533A',
  search: '\u641C\u7D22\u7ED3\u6784\u5316\u79D1\u7814\u8BB0\u5F55'
} as const
const record = { [labels.recordType]: labels.protocol, [labels.schemaVersion]: 1, [labels.protocolId]: 'PROT-001', title: 'PCR \u6269\u589E', [labels.title]: 'PCR \u6269\u589E', [labels.status]: labels.draft }
const detail = { record, body: '# PCR \u6269\u589E\n\n\u6B63\u6587', path: '60_SciLoom\u6570\u636E/01_\u5B9E\u9A8C\u65B9\u6848/02_\u8349\u7A3F/PCR_\u6269\u589E_PROT-001.md', hash: 'a'.repeat(64), modifiedAt: Date.now(), schemaVersion: 1 }

const setupApi = (): void => {
  const records = {
    list: vi.fn().mockResolvedValue([{ path: detail.path, title: 'PCR \u6269\u589E', recordType: labels.protocol, id: 'PROT-001', status: labels.draft }]),
    get: vi.fn().mockResolvedValue(detail),
    create: vi.fn().mockResolvedValue(detail),
    saveSection: vi.fn().mockImplementation(async (command: { value: { record: Record<string, unknown>; body: string } }) => ({ ...detail, record: command.value.record, body: command.value.body, hash: 'b'.repeat(64) }))
  }
  window.sciLoom = {
    windowControls: { minimize: vi.fn(), toggleMaximize: vi.fn().mockResolvedValue(false), close: vi.fn(), isMaximized: vi.fn().mockResolvedValue(false), onMaximizedChange: vi.fn().mockReturnValue(() => undefined) },
    workspace: { state: vi.fn(), chooseVault: vi.fn(), rebuildIndex: vi.fn(), search: vi.fn().mockResolvedValue([]), openExternal: vi.fn(), v1State: vi.fn().mockResolvedValue({ todayTasks: 1, unfinishedExperiments: 2, unreadLiterature: 3, expiringProducts: 4, totalRecords: 8, indexState: 'ready', dataRoot: '60_SciLoom\u6570\u636E' }), v1Reload: vi.fn() },
    records,
  }
}

beforeEach(setupApi)
afterEach(() => cleanup())

describe('SciLoom V1 shell', () => {
  it('opens the workbench with the locked navigation', async () => {
    render(<App />)
    expect(await screen.findByRole('heading', { name: labels.workbench })).toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: labels.navigation })).toHaveTextContent(labels.protocol)
    expect(screen.getByText('PCR \u6269\u589E')).toBeInTheDocument()
  })

  it('loads a record and saves fields plus body with the latest hash', async () => {
    const user = userEvent.setup()
    render(<App />)
    await user.click(screen.getByRole('navigation', { name: labels.navigation }).getElementsByTagName('button')[1])
    await user.click(await screen.findByText('PCR \u6269\u589E'))
    expect(await screen.findByRole('heading', { name: 'PCR \u6269\u589E' })).toBeInTheDocument()
    const body = await screen.findByRole('textbox', { name: labels.body }, { timeout: 30_000 })
    await user.clear(body)
    await user.type(body, '# \u5DF2\u5BA1\u9605')
    await user.click(screen.getByRole('button', { name: labels.save }))
    await waitFor(() => expect(window.sciLoom.records?.saveSection).toHaveBeenCalled())
    expect(window.sciLoom.records?.saveSection).toHaveBeenCalledWith(expect.objectContaining({ section: 'record', recordId: 'PROT-001', expectedHash: 'a'.repeat(64), value: expect.objectContaining({ body: '# \u5DF2\u5BA1\u9605' }) }))
  }, 15_000)

  it('supports keyboard search and accessible shell semantics', async () => {
    const user = userEvent.setup()
    vi.mocked(window.sciLoom.workspace.search).mockResolvedValue([{ title: 'PCR \u6269\u589E', recordType: labels.protocol, path: detail.path, excerpt: '' }])
    const { container } = render(<App />)
    const input = await screen.findByRole('combobox', { name: labels.search })
    await user.type(input, 'PCR')
    await screen.findByRole('option', { name: /PCR/ })
    await user.keyboard('{Enter}')
    await waitFor(() => expect(window.sciLoom.records?.get).toHaveBeenCalledWith(detail.path))
    const result = await axe(container, { rules: { 'color-contrast': { enabled: false } } })
    expect(result.violations).toEqual([])
  })

  it('shows the sample attachment entry point and preparation timeline', async () => {
    const user = userEvent.setup()
    const sampleRecord = { 记录类型: '质粒', 模式版本: 1, 样品编号: 'PLS-001', 名称: 'pA', title: 'pA', 状态: '可用', 位置: 'A1', 标签: [], 抗性: 'Amp', 核酸序列: 'ATGC', 附件: [], 制备事件: [] }
    const sampleDetail = { record: sampleRecord, body: '# pA\n', path: '60_SciLoom数据/03_样品/01_质粒/pA_PLS-001.md', hash: 'c'.repeat(64), modifiedAt: Date.now(), schemaVersion: 1 }
    window.sciLoom.records!.list = vi.fn().mockResolvedValue([{ path: sampleDetail.path, title: 'pA', recordType: '质粒', id: 'PLS-001', status: '可用' }])
    window.sciLoom.records!.get = vi.fn().mockResolvedValue(sampleDetail)
    render(<App />)
    await user.click(screen.getByRole('navigation', { name: labels.navigation }).getElementsByTagName('button')[3])
    const sampleRows = await screen.findAllByText('pA')
    await user.click(sampleRows[0])
    await user.click(await screen.findByRole('tab', { name: /附件/ }))
    expect(screen.getByRole('button', { name: '导入附件' })).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: /制备事件/ }))
    expect(screen.getByRole('button', { name: '新增事件' })).toBeInTheDocument()
  })
})
