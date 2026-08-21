import { _electron as electron, test, expect } from '@playwright/test'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const createFixture = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'sciloom-e2e-'))
  await Promise.all([
    writeFile(join(root, 'AGENTS.md'), '# Temporary SciLoom E2E fixture\n', 'utf8'),
    mkdir(join(root, '00_工作台'), { recursive: true }),
    mkdir(join(root, '01_正式知识库'), { recursive: true }),
    mkdir(join(root, '80_系统规则与模板'), { recursive: true }),
    mkdir(join(root, '60_SciLoom数据', '03_样品', '01_质粒'), { recursive: true })
  ])
  await writeFile(join(root, '60_SciLoom数据', '03_样品', '01_质粒', 'pA_PLS-001.md'), `---
记录类型: 质粒
模式版本: 1
样品编号: PLS-001
名称: pA
title: pA
状态: 可用
位置: A1
标签: []
附件: []
制备事件: []
---

# pA
`, 'utf8')
  return root
}

const launchForFixture = async (fixtureRoot: string) => electron.launch({
  args: [`--user-data-dir=${join(fixtureRoot, '.userdata')}`, join(process.cwd(), 'out/main/index.js')],
  env: { ...process.env, RESEARCH_VAULT_ROOT: fixtureRoot }
})

test('V1 应用壳启动、导航和搜索可用', async () => {
  const fixtureRoot = await createFixture()
  const app = await launchForFixture(fixtureRoot)
  try {
    const page = await app.firstWindow()
    await expect(page).toHaveTitle(/SciLoom/)
    await expect(page.getByRole('navigation', { name: '科研模块' })).toBeVisible()
    await expect(page.getByRole('navigation', { name: '科研模块' }).getByRole('button', { name: '实验方案' })).toBeVisible()
    await page.getByRole('button', { name: '设置' }).click()
    await expect(page.getByRole('heading', { name: '设置' })).toBeVisible()
    const search = page.getByRole('combobox', { name: '搜索结构化科研记录' })
    await search.fill('PROT-')
    await expect(search).toBeFocused()
  } finally {
    await app.close()
  }
})

test('样品详情提供附件入口和制备事件编辑', async () => {
  const fixtureRoot = await createFixture()
  const app = await launchForFixture(fixtureRoot)
  try {
    const page = await app.firstWindow()
    await page.getByRole('navigation', { name: '科研模块' }).getByRole('button', { name: '样品' }).click()
    await page.getByText('pA', { exact: true }).click()
    await page.getByRole('tab', { name: /附件/ }).click()
    await expect(page.getByRole('button', { name: '导入附件' })).toBeVisible()
    await page.getByRole('tab', { name: /制备事件/ }).click()
    await page.getByRole('button', { name: '新增事件' }).click()
    await expect(page.getByLabel('方法')).toBeFocused()
    await expect(page.getByLabel('日期')).toHaveValue(/\d{4}-\d{2}-\d{2}/)
    await page.getByLabel('方法').fill('E2E 测试制备')
    await page.getByRole('button', { name: '保存样品' }).click()
    await expect(page.getByText('样品已保存')).toBeVisible()
  } finally {
    await app.close()
  }
})

test('试剂品类可登记商业库存并显示库存关系', async () => {
  test.setTimeout(60_000)
  const fixtureRoot = await createFixture()
  const app = await launchForFixture(fixtureRoot)
  try {
    const page = await app.firstWindow()
    await page.getByRole('navigation', { name: '科研模块' }).getByRole('button', { name: '试剂' }).click()
    await page.getByRole('button', { name: '新建试剂品类' }).click()
    await page.getByLabel('名称或标题').fill('PBS')
    await page.getByLabel('用途').fill('缓冲液')
    await page.getByRole('button', { name: '创建记录' }).click()
    await expect(page.getByRole('heading', { name: 'PBS' })).toBeVisible()
    await page.getByRole('navigation', { name: '试剂详情分区' }).getByRole('button', { name: /库存/ }).click()
    await page.getByRole('button', { name: '新增库存' }).click()
    await page.getByLabel('厂家').fill('Acme')
    await page.getByLabel('货号').fill('PBS-1')
    await page.getByLabel('批号').fill('LOT-1')
    await page.getByRole('button', { name: '创建库存' }).click()
    await expect(page.getByText('商业库存已创建')).toBeVisible()
    await expect(page.getByText('PRD-001')).toBeVisible()
    await page.getByRole('button', { name: '自配', exact: true }).click()
    await expect(page.getByText('当前试剂还没有库存记录。')).toBeVisible()
    await page.getByRole('button', { name: '商用', exact: true }).click()
    await expect(page.getByText('PRD-001')).toBeVisible()
    await page.getByRole('navigation', { name: '试剂详情分区' }).getByRole('button', { name: '关系', exact: true }).click()
    await expect(page.getByRole('button', { name: 'PRD-001', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'PRD-001', exact: true }).click()
    await expect(page.getByLabel('厂家')).toHaveValue('Acme')
  } finally {
    await app.close()
  }
})
