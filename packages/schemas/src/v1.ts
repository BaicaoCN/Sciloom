import { z } from 'zod'
import matter from 'gray-matter'

export const v1RecordTypes = [
  '待办', '便笺', '重要事件', '任务完成事件',
  '实验方案', '实验方案步骤', '实验计划', '实验记录',
  '质粒', '引物', '蛋白', '菌株', '细胞', '其他样品',
  '通用试剂', '商品试剂', '实验配方', '配制记录',
  '文献条目', '文献精读', '主题汇报',
  '科研总结', '系统审计'
] as const

export type V1RecordType = typeof v1RecordTypes[number]

export const v1RecordTypeSchema = z.enum(v1RecordTypes)

export const recordEnvelopeSchema = z.object({
  record: z.record(z.unknown()),
  path: z.string().min(1),
  recordKey: z.string().min(1),
  displayPath: z.string().min(1),
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  modifiedAt: z.number(),
  schemaVersion: z.number().int().positive()
})

export const recordSummarySchema = z.object({
  path: z.string().min(1),
  title: z.string(),
  recordType: z.string(),
  id: z.string(),
  status: z.string().optional(),
  location: z.string().optional(),
  updatedAt: z.string().optional(),
  date: z.string().optional(),
  tags: z.array(z.string()).default([])
})

export const saveSectionCommandSchema = z.object({
  recordType: z.string().min(1),
  recordId: z.string().min(1).refine((value) => !value.includes('/') && !value.includes('\\'), '保存接口只接受业务编号'),
  section: z.string().min(1),
  value: z.unknown(),
  expectedHash: z.string().regex(/^[a-f0-9]{64}$/).nullable()
})
export const recordIdInputSchema = z.string().trim().min(1).max(200).refine((value) => !value.includes('/') && !value.includes('\\'), '接口只接受业务编号')
export const recordCreateInputSchema = z.object({ title: z.string().trim().min(1).max(200), fields: z.record(z.unknown()).optional(), body: z.string().max(2_000_000).optional() })
export const savedViewInputSchema = z.object({ viewId: recordIdInputSchema, moduleId: recordIdInputSchema, name: z.string().trim().min(1).max(100), definition: z.record(z.unknown()) })
export const savedViewModuleSchema = recordIdInputSchema
export const savedViewDeleteSchema = recordIdInputSchema
export const recordLookupSchema = z.string().trim().min(1).max(500).refine((value) => !value.includes('..') && (!value.includes('/') || value.replace(/\\/g, '/').startsWith('60_SciLoom数据/')), '记录读取路径必须位于 V1 数据根目录')
export const searchQuerySchema = z.string().trim().max(200)
export const boundedLimitSchema = z.number().int().min(1).max(5000).optional()

export const sampleRecordTypeSchema = z.enum(['质粒', '引物', '蛋白', '菌株', '细胞', '其他样品'])
export type SampleRecordType = z.infer<typeof sampleRecordTypeSchema>

const attachmentRoleSchema = z.enum(['general', 'sequence', 'preparation'])
export const sampleAttachmentRefSchema = z.object({
  路径: z.string().trim().min(1).max(1000),
  用途: attachmentRoleSchema,
  说明: z.string().max(500).optional().default('')
})

const isCalendarDate = (value: string): boolean => {
  const [year, month, day] = value.split('-').map(Number)
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

export const samplePreparationEventSchema = z.object({
  事件GUID: z.string().uuid(),
  日期: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式必须为 YYYY-MM-DD').refine(isCalendarDate, '日期不是有效的日历日期'),
  方法: z.string().max(2000).optional().default(''),
  来源实验: z.string().max(500).optional().default(''),
  结果: z.string().max(5000).optional().default(''),
  浓度或初始量: z.union([z.string(), z.number()]).optional(),
  位置: z.string().max(500).optional().default(''),
  备注: z.string().max(5000).optional().default(''),
  附件: z.array(sampleAttachmentRefSchema).max(200).default([])
}).superRefine((event, context) => {
  if (!event.方法?.trim() && !event.来源实验?.trim()) context.addIssue({ code: z.ZodIssueCode.custom, path: ['方法'], message: '方法或来源实验至少填写一项' })
})

const sampleCommonShape = {
  记录类型: sampleRecordTypeSchema,
  模式版本: z.literal(1),
  样品编号: z.string().trim().min(1),
  名称: z.string().trim().max(200).optional().default(''),
  title: z.string().trim().min(1).max(200).optional(),
  标题: z.string().trim().min(1).max(200).optional(),
  状态: z.enum(['可用', '不可用']).default('可用'),
  位置: z.string().max(500).default(''),
  标签: z.array(z.string().trim().min(1).max(80)).max(100).default([]),
  附件: z.array(sampleAttachmentRefSchema).max(500).default([]),
  制备事件: z.array(samplePreparationEventSchema).max(500).default([]),
  最后更新: z.string().optional(),
  创建日期: z.string().optional()
} as const

const sampleRecordUnion = z.discriminatedUnion('记录类型', [
  z.object({ ...sampleCommonShape, 记录类型: z.literal('质粒'), 抗性: z.string().max(500).default(''), 核酸序列: z.string().max(2_000_000).default('') }).passthrough(),
  z.object({ ...sampleCommonShape, 记录类型: z.literal('引物'), 核酸序列: z.string().max(2_000_000).default(''), 方向: z.string().max(100).default(''), Tm: z.number().finite().optional(), 用途: z.string().max(1000).default(''), 靶标: z.string().max(1000).default('') }).passthrough(),
  z.object({ ...sampleCommonShape, 记录类型: z.literal('蛋白'), 蛋白序列: z.string().max(2_000_000).default(''), 长度: z.number().finite().nonnegative().optional(), 分子量: z.number().finite().nonnegative().optional(), 蛋白标签: z.string().max(500).default(''), 纯化信息: z.string().max(5000).default('') }).passthrough(),
  z.object({ ...sampleCommonShape, 记录类型: z.literal('菌株'), 物种: z.string().max(500).default(''), 培养条件: z.string().max(5000).default('') }).passthrough(),
  z.object({ ...sampleCommonShape, 记录类型: z.literal('细胞'), 物种: z.string().max(500).default(''), 培养条件: z.string().max(5000).default('') }).passthrough(),
  z.object({ ...sampleCommonShape, 记录类型: z.literal('其他样品') }).passthrough()
])

const sampleIdPrefixes: Record<SampleRecordType, string> = { 质粒: 'PLS', 引物: 'PRI', 蛋白: 'PRO', 菌株: 'STR', 细胞: 'CEL', 其他样品: 'OTH' }
export const sampleRecordSchema = sampleRecordUnion.superRefine((record, context) => {
  const prefix = sampleIdPrefixes[record.记录类型]
  if (!new RegExp(`^${prefix}-\\d{3}$`).test(record.样品编号)) context.addIssue({ code: z.ZodIssueCode.custom, path: ['样品编号'], message: `样品编号必须匹配 ${prefix}-NNN` })
  const guids = new Set<string>()
  for (const [index, event] of record.制备事件.entries()) {
    if (guids.has(event.事件GUID)) context.addIssue({ code: z.ZodIssueCode.custom, path: ['制备事件', index, '事件GUID'], message: '制备事件 GUID 不能重复' })
    guids.add(event.事件GUID)
    for (const [attachmentIndex, attachment] of event.附件.entries()) if (attachment.用途 !== 'preparation') context.addIssue({ code: z.ZodIssueCode.custom, path: ['制备事件', index, '附件', attachmentIndex, '用途'], message: '制备事件附件用途必须为 preparation' })
  }
  for (const [attachmentIndex, attachment] of record.附件.entries()) if (attachment.用途 === 'preparation') context.addIssue({ code: z.ZodIssueCode.custom, path: ['附件', attachmentIndex, '用途'], message: '样品顶层附件不能使用 preparation 用途' })
})

export const attachmentTargetSchema = z.discriminatedUnion('owner', [
  z.object({ owner: z.literal('sample'), recordType: sampleRecordTypeSchema, recordId: recordIdInputSchema, role: z.enum(['general', 'sequence']) }),
  z.object({ owner: z.literal('samplePreparationEvent'), recordType: sampleRecordTypeSchema, recordId: recordIdInputSchema, eventGuid: z.string().uuid() }),
  z.object({ owner: z.literal('reagent'), recordId: recordIdInputSchema }),
  z.object({ owner: z.literal('commercialInventory'), recordId: recordIdInputSchema }),
  z.object({ owner: z.literal('preparedInventory'), recordId: recordIdInputSchema })
])
export const chooseAttachmentRequestSchema = z.object({ multiple: z.boolean().default(true) })
export const importAttachmentsCommandSchema = z.object({ sourceTokens: z.array(z.string().uuid()).min(1).max(100), target: attachmentTargetSchema, expectedHash: z.string().regex(/^[a-f0-9]{64}$/) })
export const listRecordAttachmentsRequestSchema = z.object({ recordType: z.union([sampleRecordTypeSchema, z.enum(['通用试剂', '商品试剂', '配制记录'])]), recordId: recordIdInputSchema })
export const deleteAttachmentCommandSchema = z.object({ path: recordLookupSchema, expectedHash: z.string().regex(/^[a-f0-9]{64}$/).optional() })
export const attachmentPathSchema = recordLookupSchema.refine((value) => value.replace(/\\/g, '/').split('/').includes('附件') && !value.toLowerCase().endsWith('.md'), '只能打开 V1 附件文件')

export const sampleInputSchema = z.object({
  type: sampleRecordTypeSchema,
  name: z.string().trim().min(1).max(200),
  fields: z.record(z.unknown()).optional(),
  body: z.string().optional()
})

export const sampleNameCheckSchema = z.object({ type: sampleRecordTypeSchema, name: z.string().trim().min(1).max(200), excludeId: recordIdInputSchema.optional() })
export const sampleCsvImportSchema = z.string().max(10_000_000)
export const sampleSectionSchema = z.enum(['basic', 'body', 'preparationEvents'])
export const confirmationTokenSchema = z.string().uuid()
export const sampleSaveSectionsCommandSchema = z.object({
  sampleId: recordIdInputSchema,
  sections: z.array(sampleSectionSchema).min(1).max(3),
  values: z.object({ basic: z.record(z.unknown()).optional(), body: z.string().max(2_000_000).optional(), preparationEvents: z.array(samplePreparationEventSchema).max(500).optional() }),
  expectedHash: z.string().regex(/^[a-f0-9]{64}$/)
}).superRefine((command, context) => {
  for (const section of command.sections) {
    if (section === 'basic' && !command.values.basic) context.addIssue({ code: z.ZodIssueCode.custom, path: ['values', 'basic'], message: 'basic 分区缺少保存值' })
    if (section === 'body' && command.values.body === undefined) context.addIssue({ code: z.ZodIssueCode.custom, path: ['values', 'body'], message: 'body 分区缺少保存值' })
    if (section === 'preparationEvents' && !command.values.preparationEvents) context.addIssue({ code: z.ZodIssueCode.custom, path: ['values', 'preparationEvents'], message: 'preparationEvents 分区缺少保存值' })
  }
})
export const sampleRelationRequestSchema = z.object({ recordType: sampleRecordTypeSchema, recordId: recordIdInputSchema })
export const sampleRelationItemSchema = z.object({ direction: z.enum(['forward', 'backlink']), sourcePath: recordLookupSchema, sourceRecordId: recordIdInputSchema, target: recordIdInputSchema, field: z.string().min(1), kind: z.enum(['yaml', 'wikilink']) })
export const sampleTrashPrepareSchema = z.object({ sampleId: recordIdInputSchema, expectedHash: z.string().regex(/^[a-f0-9]{64}$/) })
export const sampleTrashConfirmSchema = z.object({ token: confirmationTokenSchema })
export const sampleRemovePreparationEventSchema = z.object({ recordType: sampleRecordTypeSchema, recordId: recordIdInputSchema, eventGuid: z.string().uuid(), expectedHash: z.string().regex(/^[a-f0-9]{64}$/) })
export const sampleTagMutationSchema = z.object({ from: z.string().trim().min(1).max(80), to: z.string().trim().min(1).max(80).optional() })
export const attachmentDeletePrepareSchema = z.object({ path: attachmentPathSchema, expectedHash: z.string().regex(/^[a-f0-9]{64}$/).optional() })
export const attachmentDeleteConfirmSchema = z.object({ token: z.string().uuid(), confirmation: z.literal('确认删除附件') })

export const reagentStatusSchema = z.enum(['可用', '废弃'])
export const reagentVolumeUnitSchema = z.enum(['µL', 'mL', 'L'])
export const reagentSectionSchema = z.enum(['basic', 'formula', 'body'])
export type ReagentSection = z.infer<typeof reagentSectionSchema>

const reagentAttachmentRefSchema = z.object({
  路径: z.string().trim().min(1).max(1000),
  说明: z.string().max(500).optional().default('')
})

const normalizedReagentName = (value: string): string => value.normalize('NFC').trim().toLocaleLowerCase()
const isValidLocalDate = (value: string): boolean => {
  const [year, month, day] = value.split('-').map(Number)
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

export const reagentRecordSchema = z.object({
  记录类型: z.literal('通用试剂'),
  模式版本: z.literal(1),
  试剂编号: z.string().regex(/^REA-\d{3}$/),
  名称: z.string().trim().min(1).max(200),
  用途: z.string().max(2000).default(''),
  标签: z.array(z.string().trim().min(1).max(80)).max(100).default([]),
  配方与组分: z.string().max(2_000_000).default(''),
  附件: z.array(reagentAttachmentRefSchema).max(500).default([]),
  创建日期: z.string().optional(),
  最后更新: z.string().optional()
}).passthrough().superRefine((record, context) => {
  if (normalizedReagentName(record.名称) === '') context.addIssue({ code: z.ZodIssueCode.custom, path: ['名称'], message: '试剂名称不能为空' })
})

export const commercialInventorySchema = z.object({
  记录类型: z.literal('商品试剂'),
  模式版本: z.literal(1),
  产品编号: z.string().regex(/^PRD-\d{3}$/),
  名称: z.string().trim().min(1).max(200),
  厂家: z.string().trim().min(1).max(200),
  货号: z.string().trim().min(1).max(200),
  批号: z.string().trim().min(1).max(200),
  对应试剂: z.array(z.string().regex(/^\[\[REA-\d{3}(?:\|[^\]]+)?\]\]$/)).length(1),
  状态: reagentStatusSchema.default('可用'),
  位置: z.string().max(500).default(''),
  有效期: z.string().trim().refine((value) => value === '' || (/^\d{4}-\d{2}-\d{2}$/.test(value) && isValidLocalDate(value)), '有效期必须为有效日期').default(''),
  附件: z.array(reagentAttachmentRefSchema).max(500).default([]),
  创建日期: z.string().optional(),
  最后更新: z.string().optional()
}).passthrough()

export const preparedInventorySchema = z.object({
  记录类型: z.literal('配制记录'),
  模式版本: z.literal(1),
  配制编号: z.string().regex(/^PREP-\d{6}-\d{2}$/),
  名称: z.string().trim().min(1).max(200),
  对应试剂: z.array(z.string().regex(/^\[\[REA-\d{3}(?:\|[^\]]+)?\]\]$/)).length(1),
  日期: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isValidLocalDate, '日期必须为有效日历日期'),
  体积: z.number().finite().positive(),
  体积单位: reagentVolumeUnitSchema,
  位置: z.string().max(500).default(''),
  有效期: z.string().trim().refine((value) => value === '' || (/^\d{4}-\d{2}-\d{2}$/.test(value) && isValidLocalDate(value)), '有效期必须为有效日期').default(''),
  状态: reagentStatusSchema.default('可用'),
  配方快照: z.string().max(2_000_000).default(''),
  配方快照哈希: z.string().refine((value) => value === '' || /^[a-f0-9]{64}$/.test(value), '配方快照哈希格式无效').default(''),
  附件: z.array(reagentAttachmentRefSchema).max(500).default([]),
  备注: z.string().max(5000).default(''),
  导入指纹: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  创建日期: z.string().optional(),
  最后更新: z.string().optional()
}).passthrough().superRefine((record, context) => {
  const encodedDate = record.配制编号.slice(5, 11)
  const dateValue = record.日期.replaceAll('-', '').slice(2)
  if (encodedDate !== dateValue) context.addIssue({ code: z.ZodIssueCode.custom, path: ['配制编号'], message: '配制编号日期必须与日期一致' })
})

export const reagentRecordTypeSchema = z.enum(['通用试剂', '商品试剂', '配制记录'])
export const reagentNameCheckSchema = z.object({ name: z.string().trim().min(1).max(200), excludeId: recordIdInputSchema.optional() })
export const reagentSaveSectionsCommandSchema = z.object({
  reagentId: recordIdInputSchema,
  sections: z.array(reagentSectionSchema).min(1).max(3),
  values: z.object({ basic: z.record(z.unknown()).optional(), formula: z.string().max(2_000_000).optional(), body: z.string().max(2_000_000).optional() }),
  expectedHash: z.string().regex(/^[a-f0-9]{64}$/)
}).superRefine((command, context) => {
  for (const section of command.sections) {
    if (section === 'basic' && !command.values.basic) context.addIssue({ code: z.ZodIssueCode.custom, path: ['values', 'basic'], message: 'basic 分区缺少保存值' })
    if (section === 'formula' && command.values.formula === undefined) context.addIssue({ code: z.ZodIssueCode.custom, path: ['values', 'formula'], message: 'formula 分区缺少保存值' })
    if (section === 'body' && command.values.body === undefined) context.addIssue({ code: z.ZodIssueCode.custom, path: ['values', 'body'], message: 'body 分区缺少保存值' })
  }
})
export const commercialInventoryCreateSchema = z.object({
  reagentId: recordIdInputSchema,
  name: z.string().trim().min(1).max(200),
  manufacturer: z.string().trim().min(1).max(200),
  catalogNumber: z.string().trim().min(1).max(200),
  batch: z.string().trim().min(1).max(200),
  status: reagentStatusSchema.default('可用'),
  location: z.string().max(500).optional(),
  expiry: z.string().trim().max(40).optional(),
  body: z.string().max(2_000_000).optional()
})
export const preparedInventoryCreateSchema = z.object({
  reagentId: recordIdInputSchema,
  name: z.string().trim().min(1).max(200),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isValidLocalDate),
  volume: z.number().finite().positive(),
  volumeUnit: reagentVolumeUnitSchema,
  location: z.string().max(500).optional(),
  expiry: z.string().trim().max(40).optional(),
  status: reagentStatusSchema.default('可用'),
  note: z.string().max(5000).optional(),
  importFingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  body: z.string().max(2_000_000).optional()
})
export const inventorySaveSectionsCommandSchema = z.object({
  recordType: z.enum(['商品试剂', '配制记录']),
  recordId: recordIdInputSchema,
  values: z.record(z.unknown()),
  expectedHash: z.string().regex(/^[a-f0-9]{64}$/)
})
export const reagentCsvImportSchema = z.string().max(10_000_000)
export const reagentTrashPrepareSchema = z.object({ reagentId: recordIdInputSchema, expectedHash: z.string().regex(/^[a-f0-9]{64}$/) })
export const inventoryTrashPrepareSchema = z.object({ recordType: z.enum(['商品试剂', '配制记录']), recordId: recordIdInputSchema, expectedHash: z.string().regex(/^[a-f0-9]{64}$/) })
export const reagentRecentInventorySchema = z.object({ reagentId: recordIdInputSchema, recordType: z.enum(['商品试剂', '配制记录']), inventoryId: recordIdInputSchema })
export const reagentTrashConfirmSchema = z.object({ token: confirmationTokenSchema })
export const reagentRelationRequestSchema = z.object({ recordType: reagentRecordTypeSchema, recordId: recordIdInputSchema })
export const reagentAttachmentTargetSchema = z.discriminatedUnion('owner', [
  z.object({ owner: z.literal('reagent'), recordId: recordIdInputSchema }),
  z.object({ owner: z.literal('commercialInventory'), recordId: recordIdInputSchema }),
  z.object({ owner: z.literal('preparedInventory'), recordId: recordIdInputSchema })
])

export const reagentInputSchema = z.object({
  name: z.string().trim().min(1).max(200),
  fields: z.record(z.unknown()).optional(),
  body: z.string().optional()
})

export const productInputSchema = z.object({
  name: z.string().trim().min(1).max(200),
  manufacturer: z.string().trim().min(1).max(200),
  catalogNumber: z.string().trim().min(1).max(200),
  batch: z.string().trim().min(1).max(200),
  expiry: z.string().max(40).optional(),
  reagentId: z.string().max(200).optional(),
  fields: z.record(z.unknown()).optional()
})

export const protocolCreateV1Schema = z.object({ title: z.string().trim().min(1).max(200), tags: z.array(z.string().trim().min(1).max(50)).max(50).optional() })
export const protocolStepInputSchema = z.object({
  记录类型: z.literal('实验方案步骤'),
  模式版本: z.literal(1),
  步骤GUID: z.string().uuid(),
  前序步骤GUID: z.string().uuid().nullable(),
  顺序: z.number().int().positive(),
  章节: z.string().trim().min(1).max(200),
  步骤备注: z.string().max(20_000),
  组件: z.array(z.record(z.unknown())).max(500),
  body: z.string().max(2_000_000)
})
export const protocolDraftSaveInputSchema = z.object({ 标题: z.string().trim().min(1).max(200), 标签: z.array(z.string().trim().min(1).max(50)).max(50), 摘要: z.string().max(20_000), body: z.string().max(2_000_000), steps: z.array(protocolStepInputSchema).max(1000) })
export const protocolScaleInputSchema = z.number().finite().positive().max(1_000_000)
export const exportFormatSchema = z.enum(['json', 'markdown', 'pdf'])
export const protocolCopyStepsInputSchema = z.array(z.string().uuid()).max(1000).optional()
export const experimentPlanInputSchema = z.object({ title: z.string().trim().min(1).max(200), protocolId: recordIdInputSchema.optional(), objective: z.string().max(20_000).optional(), fields: z.record(z.unknown()).optional() })
export const experimentInputSchema = z.object({ title: z.string().trim().min(1).max(200), planId: recordIdInputSchema.optional(), sampleIds: z.array(recordIdInputSchema).max(100).optional(), productIds: z.array(recordIdInputSchema).max(100).optional(), fields: z.record(z.unknown()).optional(), body: z.string().max(2_000_000).optional() })
export const importantEventInputSchema = z.object({ title: z.string().trim().min(1).max(200), date: z.string().trim().min(1).max(40), note: z.string().max(20_000).optional() })
export const recipeCreateInputSchema = z.object({ name: z.string().trim().min(1).max(200), items: z.array(z.record(z.unknown())).max(1000).optional() })
export const recipeDraftSaveInputSchema = z.object({ name: z.string().trim().min(1).max(200), items: z.array(z.record(z.unknown())).max(1000), body: z.string().max(2_000_000).optional() })
export const recipeScaleInputSchema = z.number().finite().positive().max(1_000_000)
export const closeDecisionSchema = z.enum(['save', 'discard', 'cancel'])
export const externalUrlSchema = z.string().url().refine((value) => { const protocol = new URL(value).protocol; return protocol === 'http:' || protocol === 'https:' }, '仅允许打开 HTTP 或 HTTPS 链接')
export const migrationSourceSchema = z.string().trim().min(1).refine((value) => !value.includes('\0') && !value.includes('..'), '迁移源路径包含非法片段')
export const migrationGrantTokenSchema = z.string().uuid()
export const openReaderRequestSchema = z.object({
  recordType: v1RecordTypeSchema,
  familyId: recordIdInputSchema,
  version: z.string().trim().min(1).max(40)
})
export const openDraftRequestSchema = z.object({ draftId: recordIdInputSchema })
export const recipeConfirmationSchema = z.object({
  token: confirmationTokenSchema,
  confirmation: z.literal('确认采用并升级版本')
})
export const attachmentSourceTokenSchema = z.string().uuid()
export const migrationProductOverrideSchema = z.object({
  manufacturer: z.string().trim().min(1).max(200),
  catalogNumber: z.string().trim().min(1).max(200),
  batch: z.string().trim().min(1).max(200),
  expiry: z.string().trim().max(40).optional()
})
export const migrationMissingAttachmentDecisionSchema = z.object({
  recordId: recordIdInputSchema,
  reference: z.string().trim().min(1).max(1000),
  action: z.literal('keepText'),
  note: z.string().trim().min(1).max(1000)
})
export const migrationProductMappingInputSchema = z.object({
  oldId: recordIdInputSchema,
  manufacturer: z.string().max(200),
  catalogNumber: z.string().max(200),
  batch: z.string().max(200),
  expiry: z.string().max(40).optional()
})
export const migrationReviewArtifactInputSchema = z.object({
  productMappings: z.array(migrationProductMappingInputSchema).max(1000),
  missingAttachmentDecisions: z.array(migrationMissingAttachmentDecisionSchema).max(1000)
})
export const migrationReviewInputSchema = z.object({
  reviewedRecordIds: z.array(recordIdInputSchema).max(10000),
  recipeCountConfirmed: z.boolean().optional(),
  inventoryMappingConfirmed: z.boolean().optional(),
  productOverrides: z.record(recordIdInputSchema, migrationProductOverrideSchema).optional(),
  missingAttachmentDecisions: z.array(migrationMissingAttachmentDecisionSchema).max(1000).optional()
})
export const migrationExecutionIdSchema = z.string().uuid()
export const gitSnapshotConfirmInputSchema = z.object({ files: z.array(z.string().trim().min(1).max(500)).max(5000) })
export const trashRecordInputSchema = z.object({
  trashId: z.string().trim().regex(/^TRASH-[A-Za-z0-9_-]+$/),
  originalPath: z.string().trim().min(1).refine((value) => value.replace(/\\/g, '/').startsWith('60_SciLoom数据/'), '回收路径必须位于 V1 数据根目录'),
  recordType: v1RecordTypeSchema,
  recordId: z.string().trim().min(1).refine((value) => !value.includes('/') && !value.includes('\\'), '回收接口只接受业务编号'),
  originalHash: z.string().regex(/^[a-f0-9]{64}$/),
  relations: z.array(z.object({ target: z.string(), field: z.string(), kind: z.string() })).optional()
})

export type RecordEnvelope<T extends Record<string, unknown> = Record<string, unknown>> = {
  record: T
  path: string
  recordKey: string
  displayPath: string
  hash: string
  modifiedAt: number
  schemaVersion: number
}

export type RecordSummary = z.infer<typeof recordSummarySchema>
export type SaveSectionCommand = z.infer<typeof saveSectionCommandSchema>
export type SampleAttachmentRef = z.infer<typeof sampleAttachmentRefSchema>
export type SamplePreparationEvent = z.infer<typeof samplePreparationEventSchema>
export type SampleRecord = z.infer<typeof sampleRecordSchema>
export type AttachmentTarget = z.infer<typeof attachmentTargetSchema>
export type ImportAttachmentsCommand = z.infer<typeof importAttachmentsCommandSchema>
export type ListRecordAttachmentsRequest = z.infer<typeof listRecordAttachmentsRequestSchema>
export type DeleteAttachmentCommand = z.infer<typeof deleteAttachmentCommandSchema>
export type ReagentRecord = z.infer<typeof reagentRecordSchema>
export type CommercialInventory = z.infer<typeof commercialInventorySchema>
export type PreparedInventory = z.infer<typeof preparedInventorySchema>
export type ReagentRecordType = z.infer<typeof reagentRecordTypeSchema>
export type ReagentAttachmentTarget = z.infer<typeof reagentAttachmentTargetSchema>
export type SampleSection = z.infer<typeof sampleSectionSchema>
export type SampleSaveSectionsCommand = z.infer<typeof sampleSaveSectionsCommandSchema>
export type SampleRelationItem = z.infer<typeof sampleRelationItemSchema>
export type SampleTrashPrepare = z.infer<typeof sampleTrashPrepareSchema>
export type SampleTrashConfirm = z.infer<typeof sampleTrashConfirmSchema>
export type AttachmentDeletePrepare = z.infer<typeof attachmentDeletePrepareSchema>
export type AttachmentDeleteConfirm = z.infer<typeof attachmentDeleteConfirmSchema>
export type OpenReaderRequest = z.infer<typeof openReaderRequestSchema>
export type OpenDraftRequest = z.infer<typeof openDraftRequestSchema>
export type RecipeConfirmation = z.infer<typeof recipeConfirmationSchema>
export type IndexState = { phase: 'cached' | 'scanning' | 'ready' | 'error'; scanned: number; total: number; error?: string }
export type IndexRunSummary = { runId: string; startedAt: number; finishedAt?: number; scanned: number; status: 'running' | 'ready' | 'failed' }
export type QualityIssue = { id: number; path: string; recordType: string; recordId: string; severity: 'error' | 'warning'; category: string; message: string }
export type AttachmentSummary = { path: string; name: string; extension: string; size: number; hash: string; modifiedAt: number }
export type RelationSummary = { sourcePath: string; target: string; field: string; kind: 'yaml' | 'wikilink' }
export type SaveResult<T extends Record<string, unknown> = Record<string, unknown>> = RecordEnvelope<T> & { body: string; changedPaths: string[]; indexState?: 'updated' | 'queued'; conflict?: false }
export type SaveConflict<T extends Record<string, unknown> = Record<string, unknown>> = { conflict: true; current: RecordEnvelope<T> & { body: string }; changedPaths: string[] }

export interface RecordSchema {
  recordType: V1RecordType
  idField: string
  prefix?: string
  directory: string
  indexFields: string[]
  relationFields: string[]
  schemaVersion?: number
  protectedFields?: string[]
  idStrategy?: 'sequential' | 'date-daily' | 'freeform'
  qualityRules?: string[]
}

export type RecordTarget = { recordType: V1RecordType; recordId: string }
export type IdPolicy =
  | { kind: 'sequential'; prefix: string; width: number }
  | { kind: 'date-daily'; prefix: string; width: 2; maxPerDay: number }
  | { kind: 'year-sequential'; prefix: string; width: number }
  | { kind: 'period'; prefix: 'SUM'; period: 'week' | 'month' | 'year' }
  | { kind: 'freeform'; prefix?: string }
export type PathPolicy<T = Record<string, unknown>> = (record: T, id: string) => string
export type FieldSelector<T = Record<string, unknown>> = string | ((record: T) => unknown)
export type DeletionPolicy = 'trash' | 'direct' | 'protected'
export type WritePolicy = 'editable' | 'draft-only' | 'immutable'
export type QualityRule<T = Record<string, unknown>> = (record: T) => string[]
export interface RecordCodec<T = Record<string, unknown>> {
  parse(content: string): { record: T; body: string; unknownFields: string[] }
  serialize(record: T, body: string): string
}
export interface FormDefinition<T = Record<string, unknown>> {
  fields: Array<{ key: keyof T & string; label: string; control: 'text' | 'textarea' | 'number' | 'date' | 'select' | 'tags' | 'relation' | 'readonly'; options?: string[] }>
}

export type RegisteredRecordDefinition<T = Record<string, unknown>> = {
  recordType: V1RecordType
  schemaVersion: number
  schema: z.ZodType<T>
  idPolicy: IdPolicy
  pathPolicy: PathPolicy<T>
  codec?: RecordCodec<T>
  indexFields: readonly FieldSelector<T>[]
  relationFields: readonly FieldSelector<T>[]
  deletionPolicy: DeletionPolicy
  writePolicy: WritePolicy
  qualityRules: readonly QualityRule<T>[]
  form: FormDefinition<T>
  attachmentPolicy?: { directory: (recordId: string) => string; selectors: readonly FieldSelector<T>[] }
}

/**
 * Fields that identify a record or its immutable version metadata.  Keeping
 * this list centralized prevents generic section saves from changing an id or
 * published version through the renderer's arbitrary field editor.
 */
export const protectedRecordFields = [
  '记录类型', '模式版本', '最后更新', '创建日期', '版本', '正式状态', '正式方案编号', '正式文件名', '来源草稿', '步骤快照',
  '任务编号', '便笺编号', '事件编号', '方案编号', '步骤GUID', '计划编号', '实验编号',
  '样品编号', '试剂编号', '产品编号', '配方编号', '配方版本编号', '配制编号',
  '文献编号', '精读编号', '汇报编号', '总结编号', '审计编号'
] as const
export const isProtectedRecordField = (field: string): boolean => protectedRecordFields.includes(field as typeof protectedRecordFields[number])

export const v1RecordSchemas: Record<V1RecordType, RecordSchema> = {
  待办: { recordType: '待办', idField: '任务编号', prefix: 'TASK', directory: '00_工作台', indexFields: ['标题', '备注', '日期', '状态'], relationFields: [] },
  便笺: { recordType: '便笺', idField: '便笺编号', prefix: 'NOTE', directory: '00_工作台', indexFields: ['标题', '正文'], relationFields: [] },
  重要事件: { recordType: '重要事件', idField: '事件编号', prefix: 'EVENT', directory: '00_工作台', indexFields: ['标题', '日期', '备注'], relationFields: [] },
  任务完成事件: { recordType: '任务完成事件', idField: '事件编号', prefix: 'EVENT', directory: '00_工作台', indexFields: ['标题', '完成时间'], relationFields: [] },
  实验方案: { recordType: '实验方案', idField: '方案编号', prefix: 'PROT', directory: '01_实验方案/02_草稿', indexFields: ['标题', '方案编号', '主分类', '标签', '摘要', '正文'], relationFields: ['关联方案', '关联样品', '关联试剂'] },
  实验方案步骤: { recordType: '实验方案步骤', idField: '步骤GUID', directory: '01_实验方案/02_草稿', indexFields: ['章节', '步骤备注', '组件'], relationFields: ['关联样品', '关联试剂'] },
  实验计划: { recordType: '实验计划', idField: '计划编号', prefix: 'PLAN', directory: '02_实验/01_实验计划', indexFields: ['标题', '计划编号', '状态', '日期'], relationFields: ['来源方案', '关联样品', '关联商品'] },
  实验记录: { recordType: '实验记录', idField: '实验编号', prefix: 'EXP', directory: '02_实验/02_实验记录', indexFields: ['标题', '实验编号', '日期', '结论', '问题'], relationFields: ['对应计划', '关联样品', '关联商品'] },
  质粒: { recordType: '质粒', idField: '样品编号', prefix: 'PLS', directory: '03_样品/01_质粒', indexFields: ['名称', '样品编号', '状态', '位置', '标签', '抗性', '核酸序列'], relationFields: [] },
  引物: { recordType: '引物', idField: '样品编号', prefix: 'PRI', directory: '03_样品/02_引物', indexFields: ['名称', '样品编号', '状态', '位置', '标签', '核酸序列', '方向', 'Tm', '用途', '靶标'], relationFields: [] },
  蛋白: { recordType: '蛋白', idField: '样品编号', prefix: 'PRO', directory: '03_样品/03_蛋白', indexFields: ['名称', '样品编号', '状态', '位置', '标签', '蛋白序列', '长度', '分子量', '蛋白标签', '纯化信息'], relationFields: [] },
  菌株: { recordType: '菌株', idField: '样品编号', prefix: 'STR', directory: '03_样品/04_菌株', indexFields: ['名称', '样品编号', '状态', '位置', '标签', '物种', '培养条件'], relationFields: [] },
  细胞: { recordType: '细胞', idField: '样品编号', prefix: 'CEL', directory: '03_样品/05_细胞', indexFields: ['名称', '样品编号', '状态', '位置', '标签', '物种', '培养条件'], relationFields: [] },
  其他样品: { recordType: '其他样品', idField: '样品编号', prefix: 'OTH', directory: '03_样品/06_其他', indexFields: ['名称', '样品编号', '状态', '位置', '标签'], relationFields: [] },
  通用试剂: { recordType: '通用试剂', idField: '试剂编号', prefix: 'REA', directory: '04_试剂/01_通用试剂', indexFields: ['名称', '试剂编号', '用途', '标签', '配方与组分'], relationFields: ['关联方案', '关联模块'] },
  商品试剂: { recordType: '商品试剂', idField: '产品编号', prefix: 'PRD', directory: '04_试剂/02_商品试剂', indexFields: ['名称', '产品编号', '厂家', '货号', '批号', '有效期', '状态', '位置'], relationFields: ['对应试剂'] },
  实验配方: { recordType: '实验配方', idField: '配方版本编号', prefix: 'REC', directory: '04_试剂/03_配方', indexFields: ['名称', '配方版本编号', '版本', '状态'], relationFields: ['关联试剂'] },
  配制记录: { recordType: '配制记录', idField: '配制编号', prefix: 'PREP', directory: '04_试剂/04_配制记录', indexFields: ['名称', '配制编号', '对应试剂', '日期', '体积', '体积单位', '有效期', '状态', '位置'], relationFields: ['对应试剂'] },
  文献条目: { recordType: '文献条目', idField: '文献编号', prefix: 'REF', directory: '05_文献/01_文献条目', indexFields: ['中文短题名', '原文标题', '文献编号', '作者', 'DOI', '状态', '标签'], relationFields: ['精读笔记', '关联方案'] },
  文献精读: { recordType: '文献精读', idField: '精读编号', prefix: 'RD', directory: '05_文献/02_精读笔记', indexFields: ['title', '精读编号', '状态', '阅读阶段', '标签'], relationFields: ['关联文献'] },
  主题汇报: { recordType: '主题汇报', idField: '汇报编号', prefix: 'REPORT', directory: '05_文献/03_主题汇报', indexFields: ['主题', '汇报编号', '状态', '标签'], relationFields: ['关联文献', '关联精读笔记'] },
  科研总结: { recordType: '科研总结', idField: '总结编号', prefix: 'SUM', directory: '06_总结', indexFields: ['title', '总结编号', '周期类型', '状态'], relationFields: ['关联实验记录', '关联精读笔记', '任务完成事件'] },
  系统审计: { recordType: '系统审计', idField: '审计编号', prefix: 'AUDIT', directory: '09_系统与审计/数据质量', indexFields: ['标题', '审计编号', '级别', '分类'], relationFields: [] }
}

const safePathName = (value: string): string => value.trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').slice(0, 80) || '未命名'
const createRecordSchema = (recordType: V1RecordType, idField: string): z.ZodType<Record<string, unknown>> => z.object({
  记录类型: z.literal(recordType),
  模式版本: z.literal(1),
  [idField]: z.string().trim().min(1)
}).passthrough() as z.ZodType<Record<string, unknown>>

const createCodec = (recordType: V1RecordType, idField: string, knownFields: readonly string[]): RecordCodec<Record<string, unknown>> => {
  const baseKeys = new Set(['记录类型', '模式版本', '最后更新', '创建日期', 'title', '标题', '名称', '状态', idField, ...knownFields])
  const orderedKeys = ['记录类型', '模式版本', idField, '标题', 'title', '名称', '状态', '创建日期', '最后更新']
  return {
  parse(content) {
    const parsed = matter(content)
    const record = createRecordSchema(recordType, idField).parse(parsed.data)
    const unknownFields = Object.keys(record).filter((key) => !baseKeys.has(key) && key !== idField)
    return { record, body: parsed.content, unknownFields }
  },
  serialize(record, body) {
    const validated = createRecordSchema(recordType, idField).parse(record)
    const order = new Map(orderedKeys.map((key, index) => [key, index]))
    const ordered = Object.fromEntries(Object.entries(validated).sort(([left], [right]) => {
      const leftOrder = order.get(left) ?? Number.MAX_SAFE_INTEGER
      const rightOrder = order.get(right) ?? Number.MAX_SAFE_INTEGER
      return leftOrder === rightOrder ? left.localeCompare(right, 'zh-CN') : leftOrder - rightOrder
    }))
    return matter.stringify(body, ordered)
  }
  }
}

const selectOptions: Record<string, string[]> = {
  状态: ['未完成', '已完成', '草稿', '标准', '可用', '不可用', '已冻结', '未读', '已读', '已精读', '重点参考'],
  周期类型: ['周', '月', '年']
}
const relationFields = new Set(['关联方案', '来源方案', '关联样品', '关联试剂', '关联商品', '对应计划', '关联文献', '精读笔记', '关联精读笔记', '任务完成事件'])
const sampleRecordTypes = new Set<SampleRecordType>(['质粒', '引物', '蛋白', '菌株', '细胞', '其他样品'])
const reagentRecordTypes = new Set(['通用试剂', '商品试剂', '配制记录'])
const sampleFormFields: Record<SampleRecordType, FormDefinition['fields']> = {
  质粒: [
    { key: '名称', label: '名称', control: 'text' }, { key: '状态', label: '状态', control: 'select', options: ['可用', '不可用'] },
    { key: '位置', label: '位置', control: 'text' }, { key: '标签', label: '标签', control: 'tags' },
    { key: '抗性', label: '抗性', control: 'text' }, { key: '核酸序列', label: '核酸序列', control: 'textarea' }
  ],
  引物: [
    { key: '名称', label: '名称', control: 'text' }, { key: '状态', label: '状态', control: 'select', options: ['可用', '不可用'] },
    { key: '位置', label: '位置', control: 'text' }, { key: '标签', label: '标签', control: 'tags' },
    { key: '核酸序列', label: '核酸序列', control: 'textarea' }, { key: '方向', label: '方向', control: 'text' },
    { key: 'Tm', label: 'Tm', control: 'number' }, { key: '用途', label: '用途', control: 'text' }, { key: '靶标', label: '靶标', control: 'text' }
  ],
  蛋白: [
    { key: '名称', label: '名称', control: 'text' }, { key: '状态', label: '状态', control: 'select', options: ['可用', '不可用'] },
    { key: '位置', label: '位置', control: 'text' }, { key: '标签', label: '标签', control: 'tags' },
    { key: '蛋白序列', label: '蛋白序列', control: 'textarea' }, { key: '长度', label: '长度', control: 'number' },
    { key: '分子量', label: '分子量', control: 'number' }, { key: '蛋白标签', label: '蛋白标签', control: 'text' }, { key: '纯化信息', label: '纯化信息', control: 'textarea' }
  ],
  菌株: [
    { key: '名称', label: '名称', control: 'text' }, { key: '状态', label: '状态', control: 'select', options: ['可用', '不可用'] },
    { key: '位置', label: '位置', control: 'text' }, { key: '标签', label: '标签', control: 'tags' }, { key: '物种', label: '物种', control: 'text' }, { key: '培养条件', label: '培养条件', control: 'textarea' }
  ],
  细胞: [
    { key: '名称', label: '名称', control: 'text' }, { key: '状态', label: '状态', control: 'select', options: ['可用', '不可用'] },
    { key: '位置', label: '位置', control: 'text' }, { key: '标签', label: '标签', control: 'tags' }, { key: '物种', label: '物种', control: 'text' }, { key: '培养条件', label: '培养条件', control: 'textarea' }
  ],
  其他样品: [
    { key: '名称', label: '名称', control: 'text' }, { key: '状态', label: '状态', control: 'select', options: ['可用', '不可用'] },
    { key: '位置', label: '位置', control: 'text' }, { key: '标签', label: '标签', control: 'tags' }
  ]
}
const sampleForm = (recordType: SampleRecordType): FormDefinition => ({ fields: sampleFormFields[recordType] })
const reagentFormFields: Record<'通用试剂' | '商品试剂' | '配制记录', FormDefinition['fields']> = {
  通用试剂: [
    { key: '名称', label: '名称', control: 'text' },
    { key: '用途', label: '用途', control: 'textarea' },
    { key: '标签', label: '标签', control: 'tags' },
    { key: '配方与组分', label: '配方与组分', control: 'textarea' }
  ],
  商品试剂: [
    { key: '名称', label: '名称', control: 'text' },
    { key: '厂家', label: '厂家', control: 'text' },
    { key: '货号', label: '货号', control: 'text' },
    { key: '批号', label: '批号', control: 'text' },
    { key: '状态', label: '状态', control: 'select', options: ['可用', '废弃'] },
    { key: '位置', label: '位置', control: 'text' },
    { key: '有效期', label: '有效期', control: 'date' }
  ],
  配制记录: [
    { key: '名称', label: '名称', control: 'text' },
    { key: '日期', label: '日期', control: 'date' },
    { key: '体积', label: '体积', control: 'number' },
    { key: '体积单位', label: '体积单位', control: 'select', options: ['µL', 'mL', 'L'] },
    { key: '状态', label: '状态', control: 'select', options: ['可用', '废弃'] },
    { key: '位置', label: '位置', control: 'text' },
    { key: '有效期', label: '有效期', control: 'date' },
    { key: '备注', label: '备注', control: 'textarea' }
  ]
}
const reagentForm = (recordType: '通用试剂' | '商品试剂' | '配制记录'): FormDefinition => ({ fields: reagentFormFields[recordType] })
const defaultForm = (indexFields: string[]): FormDefinition => ({
  fields: indexFields.map((key) => {
    const label = key === 'title' ? '标题' : key
    const control = key === '正文' || key === '摘要' || key === '结论' || key === '问题'
      ? 'textarea'
      : key === '标签'
        ? 'tags'
        : relationFields.has(key)
          ? 'relation'
          : selectOptions[key]
            ? 'select'
            : /日期|时间|有效期/.test(key)
              ? 'date'
              : /数量|长度|分子量|浓度|体积|用量/.test(key)
                ? 'number'
                : 'text'
    return { key, label, control, ...(selectOptions[key] ? { options: selectOptions[key] } : {}) }
  })
})

/**
 * Runtime registry used by the V1 service and renderer form builder.
 * The legacy `v1RecordSchemas` shape remains exported for migration compatibility.
 */
export const v1RecordDefinitions = Object.fromEntries(
  v1RecordTypes.map((recordType) => {
    const legacy = v1RecordSchemas[recordType]
    const idPolicy: IdPolicy = recordType === '实验记录'
      ? { kind: 'date-daily', prefix: 'EXP', width: 2, maxPerDay: 9 }
      : recordType === '配制记录'
        ? { kind: 'date-daily', prefix: 'PREP', width: 2, maxPerDay: 99 }
        : recordType === '文献条目'
          ? { kind: 'year-sequential', prefix: 'REF', width: 4 }
          : recordType === '文献精读'
            ? { kind: 'year-sequential', prefix: 'RD', width: 4 }
            : recordType === '科研总结'
              ? { kind: 'period', prefix: 'SUM', period: 'week' }
              : legacy.prefix
                ? { kind: 'sequential', prefix: legacy.prefix, width: 3 }
                : { kind: 'freeform', prefix: recordType }
    const isSample = sampleRecordTypes.has(recordType as SampleRecordType)
    return [recordType, {
      recordType,
      schemaVersion: legacy.schemaVersion ?? 1,
      schema: (isSample
        ? sampleRecordSchema
        : recordType === '通用试剂'
          ? reagentRecordSchema
          : recordType === '商品试剂'
            ? commercialInventorySchema
            : recordType === '配制记录'
              ? preparedInventorySchema
              : createRecordSchema(recordType, legacy.idField)) as z.ZodType<Record<string, unknown>>,
      idPolicy,
      pathPolicy: (record: Record<string, unknown>, id: string) => `${legacy.directory}/${safePathName(String(record.title ?? record.标题 ?? record.名称 ?? id))}_${id}.md`,
      codec: createCodec(recordType, legacy.idField, [...legacy.indexFields, ...legacy.relationFields]),
      indexFields: legacy.indexFields,
      relationFields: legacy.relationFields,
      deletionPolicy: recordType === '系统审计' ? 'protected' : 'trash',
      writePolicy: recordType === '实验配方' ? 'immutable' : legacy.directory.startsWith('01_实验方案/') ? 'draft-only' : 'editable',
      qualityRules: [],
      form: isSample ? sampleForm(recordType as SampleRecordType) : reagentRecordTypes.has(recordType) ? reagentForm(recordType as '通用试剂' | '商品试剂' | '配制记录') : defaultForm(legacy.indexFields),
      ...(isSample ? { attachmentPolicy: { directory: (recordId: string) => `03_样品/附件/${recordId}`, selectors: ['附件', '制备事件'] } } : {}),
      ...(reagentRecordTypes.has(recordType) ? { attachmentPolicy: { directory: (recordId: string) => `04_试剂/附件/${recordId}`, selectors: ['附件'] } } : {})
    } satisfies RegisteredRecordDefinition]
  })
) as unknown as Record<V1RecordType, RegisteredRecordDefinition>

export const recordDefinition = (recordType: V1RecordType): RegisteredRecordDefinition => v1RecordDefinitions[recordType]
