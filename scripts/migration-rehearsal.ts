import { mkdtemp, rm, writeFile, readdir, readFile, mkdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join, resolve, relative } from 'node:path'
import { tmpdir } from 'node:os'
import { MigrationV1Service, V1WorkspaceService, VaultRepository, parseCsv } from '../packages/core/src/index'

const main = async (): Promise<void> => {
  const sourceRoot = resolve(process.argv.slice(2).find((value) => value !== '--') ?? join('..', '99_归档', '旧目录兼容区'))
  const outputPath = process.argv.slice(2).find((value) => value.startsWith('--report='))?.slice('--report='.length)
  const artifactsDir = process.argv.slice(2).find((value) => value.startsWith('--artifacts='))?.slice('--artifacts='.length)
  const productCsvPath = process.argv.slice(2).find((value) => value.startsWith('--product-csv='))?.slice('--product-csv='.length)
  const attachmentCsvPath = process.argv.slice(2).find((value) => value.startsWith('--attachment-csv='))?.slice('--attachment-csv='.length)
  const targetRoot = await mkdtemp(join(tmpdir(), 'sciloom-migration-rehearsal-'))
  const targetVault = new VaultRepository(targetRoot)
  const workspace = new V1WorkspaceService(targetVault)
  await workspace.ensureStructure()
  const service = new MigrationV1Service(targetVault)
  const sourceFingerprint = await fingerprint(sourceRoot)
  const grant = await service.grantSource(sourceRoot)
  const preflight = await service.preflight(grant.token)
  if (artifactsDir) await writeReviewArtifacts(resolve(artifactsDir), preflight)
  const artifactInput = productCsvPath || attachmentCsvPath ? await readReviewArtifactInput(productCsvPath, attachmentCsvPath) : null
  if ((productCsvPath && !attachmentCsvPath) || (!productCsvPath && attachmentCsvPath)) throw new Error('商品和缺失附件 CSV 必须同时提供')
  const validatedArtifacts = artifactInput ? await service.validateReviewArtifacts(grant.token, artifactInput) : null
  const review = await service.review(grant.token, {
    reviewedRecordIds: preflight.reviewRequired.map((item) => item.recordId),
    recipeCountConfirmed: Boolean(preflight.recipeCountDiscrepancy),
    inventoryMappingConfirmed: Boolean(artifactInput),
    ...(validatedArtifacts ? { productOverrides: validatedArtifacts.productOverrides, missingAttachmentDecisions: validatedArtifacts.missingAttachmentDecisions } : {})
  })
  if (!review.ready) {
    const blockedReport = { sourceRoot, markdownFiles: preflight.markdownFiles, attachments: preflight.attachments, recipeCount: preflight.recipeCount, recipeCountExpected: preflight.recipeCountExpected, recipeMappings: preflight.recipeMappings, protocolMappings: preflight.protocolMappings, protocolReviewReports: preflight.protocolReviewReports, inventoryMappings: preflight.inventoryMappings, inventoryCandidates: preflight.inventoryCandidates, inventoryBlockers: preflight.inventoryBlockers, productOverrides: validatedArtifacts?.productOverrides ?? {}, literatureMappings: preflight.literatureMappings, literatureBlockers: preflight.literatureBlockers, literatureWarnings: preflight.literatureWarnings, literatureMissingAttachments: preflight.literatureMissingAttachments, missingAttachmentDecisions: review.missingAttachmentDecisions, blockers: review.blockers, ready: false }
    const blockedJson = JSON.stringify(blockedReport, null, 2)
    if (outputPath) await writeFile(resolve(outputPath), blockedJson, 'utf8')
    console.log(blockedJson)
    await rm(targetRoot, { recursive: true, force: true })
    if (process.argv.includes('--allow-blocked')) return
    throw new Error(`迁移预检未放行：${review.blockers.join('；')}`)
  }
  const execution = await service.execute(grant.token)
  const convertedTargets = preflight.files.filter((file) => file.convertedContent).map((file) => file.targetPath)
  const convertedChecks = await Promise.all(convertedTargets.map(async (path) => {
    const file = await targetVault.read(path)
    return Boolean(file && ((file.content.includes('记录类型: 实验方案') && file.content.includes('方案编号: PROT-')) || file.content.includes('记录类型: 通用试剂') || file.content.includes('记录类型: 商品试剂') || file.content.includes('记录类型: 实验配方')))
  }))
  if (!convertedChecks.every(Boolean)) throw new Error('V1 Markdown 转换目标校验失败')
  const rollback = await service.rollback(execution.executionId)
  const sourceAfterFingerprint = await fingerprint(sourceRoot)
  const report = {
    sourceRoot,
    targetRoot,
    markdownFiles: preflight.markdownFiles,
    attachments: preflight.attachments,
    reviewedRecords: review.reviewedRecordIds.length,
    recipeCount: preflight.recipeCount ?? 0,
    recipeCountExpected: preflight.recipeCountExpected,
    recipeMappings: preflight.recipeMappings,
    inventoryMappings: preflight.inventoryMappings,
    inventoryCandidates: preflight.inventoryCandidates,
    inventoryBlockers: preflight.inventoryBlockers,
    productOverrides: validatedArtifacts?.productOverrides ?? {},
    literatureMappings: preflight.literatureMappings,
    literatureBlockers: preflight.literatureBlockers,
    literatureWarnings: preflight.literatureWarnings,
    literatureMissingAttachments: preflight.literatureMissingAttachments,
    missingAttachmentDecisions: review.missingAttachmentDecisions,
    recordCounts: preflight.recordCounts,
    protocolMappings: preflight.protocolMappings,
    protocolReviewReports: preflight.protocolReviewReports,
    convertedMarkdownFiles: convertedTargets.length,
    convertedMarkdownChecksPassed: convertedChecks.filter(Boolean).length,
    copiedFiles: execution.copiedFiles,
    rolledBackFiles: rollback.deleted,
    sourceUntouched: sourceFingerprint === sourceAfterFingerprint,
    sourceFingerprint,
  }
  await writeFile(join(targetRoot, 'migration-rehearsal-report.json'), JSON.stringify(report, null, 2), 'utf8')
  if (outputPath) await writeFile(resolve(outputPath), JSON.stringify(report, null, 2), 'utf8')
  console.log(JSON.stringify(report, null, 2))
  await rm(targetRoot, { recursive: true, force: true })
}

const csvValue = (row: Record<string, string>, names: string[]): string => {
  const key = Object.keys(row).find((candidate) => names.includes(candidate.trim()))
  return key ? String(row[key] ?? '').trim() : ''
}

async function readReviewArtifactInput(productCsvPath?: string, attachmentCsvPath?: string): Promise<{ productMappings: Array<{ oldId: string; manufacturer: string; catalogNumber: string; batch: string; expiry?: string }>; missingAttachmentDecisions: Array<{ recordId: string; reference: string; action: 'keepText'; note: string }> }> {
  if (!productCsvPath || !attachmentCsvPath) throw new Error('商品和缺失附件 CSV 必须同时提供')
  const products = parseCsv(await readFile(resolve(productCsvPath), 'utf8')).map((row) => ({ oldId: csvValue(row, ['旧编号']), manufacturer: csvValue(row, ['厂家']), catalogNumber: csvValue(row, ['货号']), batch: csvValue(row, ['批号']), expiry: csvValue(row, ['有效期']) }))
  const attachments = parseCsv(await readFile(resolve(attachmentCsvPath), 'utf8')).map((row) => ({ recordId: csvValue(row, ['记录编号']), reference: csvValue(row, ['原始引用']), action: csvValue(row, ['处理决定']) as 'keepText', note: csvValue(row, ['处理说明']) }))
  return { productMappings: products, missingAttachmentDecisions: attachments }
}

const csvCell = (value: unknown): string => {
  const text = String(value ?? '')
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

async function writeReviewArtifacts(directory: string, preflight: Awaited<ReturnType<MigrationV1Service['preflight']>>): Promise<void> {
  await mkdir(directory, { recursive: true })
  const products = preflight.inventoryCandidates
    .filter((candidate) => preflight.inventoryMappings.some((mapping) => mapping.recordType === '商品试剂' && mapping.oldId === candidate.oldId))
    .map((candidate) => [candidate.oldId, candidate.newId, candidate.sourcePath, candidate.manufacturerRaw, candidate.catalogNumberRaw, candidate.batchRaw, candidate.expiryRaw, '', '', '', ''])
  await writeFile(join(directory, '商品字段人工映射.csv'), `\uFEFF${['旧编号', 'V1编号', '来源文件', '厂家原值', '货号原值', '批号原值', '有效期原值', '厂家', '货号', '批号', '有效期'].join(',')}\n${products.map((row) => row.map(csvCell).join(',')).join('\n')}\n`, 'utf8')
  const missing = preflight.literatureMissingAttachments.map((item) => [item.recordId, item.reference, item.candidateBasename, item.sourcePath, item.normalizedReference])
  await writeFile(join(directory, '缺失附件人工核对.csv'), `\uFEFF${['记录编号', '原始引用', '待核对文件名', '原始记录', '规范化引用', '处理决定', '处理说明'].join(',')}\n${missing.map((row) => [...row, '', ''].map(csvCell).join(',')).join('\n')}\n`, 'utf8')
  const reports = preflight.protocolReviewReports.map((report) => [report.oldId, report.newId, report.title, report.sourcePath, report.targetPath, report.materialCount, report.stepCount, report.sourceRelations.join(' | '), report.attachmentRefs.join(' | '), report.sourceHash, report.convertedHash, report.changes.join('；')])
  await writeFile(join(directory, '正式方案逐份审阅.csv'), `\uFEFF${['旧编号', 'V1编号', '标题', '源文件', '目标文件', '材料行', '步骤数', '源关系', '附件引用', '源SHA-256', '转换SHA-256', '变更说明'].join(',')}\n${reports.map((row) => row.map(csvCell).join(',')).join('\n')}\n`, 'utf8')
}

async function fingerprint(root: string): Promise<string> {
  const files: string[] = []
  const visit = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) await visit(path)
      else if (entry.isFile()) files.push(path)
    }
  }
  await visit(root)
  files.sort()
  const hash = createHash('sha256')
  for (const path of files) {
    hash.update(relative(root, path).replace(/\\/g, '/'))
    hash.update(await readFile(path))
  }
  return hash.digest('hex')
}

void main()
