import { z } from 'zod'

export const protocolKinds = ['Protocol'] as const
export const stepComponentKinds = ['用量', '浓度', '温度', '时间', '试剂', '设备', '安全', '预期结果', '公式', '媒体', '软件', '数据集', '代码', '跳转', '备注'] as const

export const stepComponentSchema = z.object({
  组件GUID: z.string().uuid(),
  类型: z.enum(stepComponentKinds),
  标签: z.string().min(1),
  数值: z.string().optional(),
  单位: z.string().optional(),
  说明: z.string().optional(),
  引用: z.string().optional()
})

export const protocolStepSchema = z.object({
  记录类型: z.literal('Protocol步骤'),
  模式版本: z.literal(2),
  步骤GUID: z.string().uuid(),
  前序步骤GUID: z.string().nullable(),
  顺序: z.number().int().positive(),
  状态: z.enum(['草稿', '锁定']),
  章节: z.string().default('步骤'),
  步骤备注: z.string().default(''),
  Case: z.string().optional(),
  跳转到: z.string().uuid().optional(),
  组件: z.array(stepComponentSchema).default([])
})

export const protocolBundleSchema = z.object({
  记录类型: z.literal('Protocol'),
  模式版本: z.literal(2),
  Protocol编号: z.string().min(1),
  标题: z.string().min(1),
  标签: z.array(z.string()).default([]),
  总体备注: z.string().default(''),
  版本: z.string().min(1),
  状态: z.literal('草稿'),
  正式方案编号: z.string().optional(),
  正式文件名: z.string().optional(),
  正式状态: z.enum(['未发布', '当前', '已移入回收站']).default('未发布'),
  创建日期: z.string(),
  最后更新: z.string(),
  来源列表: z.array(z.string()).default([]),
  迁移来源: z.array(z.string()).optional(),
  迁移来源哈希: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  迁移预览: z.string().optional()
})

export const protocolTrashSchema = z.object({
  记录类型: z.literal('Protocol回收项'),
  模式版本: z.literal(1),
  回收编号: z.string().min(1),
  范围: z.enum(['draft', 'confirmed', 'step']),
  原路径: z.string().min(1),
  删除日期: z.string(),
  删除哈希: z.string().regex(/^[a-f0-9]{64}$/),
  Protocol编号: z.string().optional(),
  步骤GUID: z.string().uuid().optional(),
  关系快照: z.record(z.unknown()).default({}),
  状态: z.literal('已移入回收站')
})

export const bundleId = (meta: ProtocolBundleMeta): string => meta.Protocol编号

export type StepComponent = z.infer<typeof stepComponentSchema>
export type ProtocolStep = z.infer<typeof protocolStepSchema>
export type ProtocolBundleMeta = z.infer<typeof protocolBundleSchema>
export type ProtocolTrashMeta = z.infer<typeof protocolTrashSchema>

export type ModuleAvailability = 'live' | 'preview'
export type ModuleIconName = 'flask-conical' | 'book-open' | 'microscope' | 'database' | 'sparkles' | 'file-text' | 'list-checks'
export interface ModuleManifest { id: string; title: string; icon: ModuleIconName; recordTypes: string[]; searchFields: string[]; availability: ModuleAvailability }

export * from './v1'
