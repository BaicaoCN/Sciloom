import { createHash } from 'node:crypto'
import { join } from 'node:path'
import matter from 'gray-matter'
import type { VaultRepository } from '@sciloom/core'
import { hashText, today } from '@sciloom/core'
import { protocolBundleSchema, protocolStepSchema, type ProtocolStep, type StepComponent } from '@sciloom/schemas'

const workspace = join('02_待处理区', '06_Protocol工作区')
const previewDirectory = join('02_待处理区', '05_方案架构迁移')
const sourceModuleDirectory = join('01_正式知识库', '01_实验方案库', '03_实验模块库', '02_草稿模块')

export type PilotId = 'PCR' | 'GIBSON'
export interface PilotMigrationSpec {
  id: PilotId | 'CELL_FREE'
  title: string
  sourceProtocol: string
  sourceModules: string[]
  sourceModulePaths: string[]
  targetKind: 'Protocol'
  rationale: string
  bundleId?: string
  stepCount?: number
}

export interface PilotLoadState {
  pilotId: PilotId
  title: string
  sourceProtocol: string
  sourceModules: string[]
  bundleId: string
  stepCount: number
  loaded: boolean
  sourceHash?: string
}

export interface PilotLoadResult {
  pilotId: PilotId
  bundleId: string
  path: string
  stepCount: number
  sourceHash: string
  created: boolean
}

const modulePath = (name: string) => join(sourceModuleDirectory, `${name}.md`)
export const pilotMigrationSpecs: PilotMigrationSpec[] = [
  {
    id: 'PCR', title: 'PCR 扩增与产物验证', targetKind: 'Protocol', bundleId: 'PROT-PILOT-PCR-001', stepCount: 18,
    sourceProtocol: join('01_正式知识库', '01_实验方案库', '01_已确认方案', '方案_聚合酶链式反应_001.md'),
    sourceModules: ['MOD-BIO-001', 'MOD-BIO-002', 'MOD-BIO-003', 'MOD-BIO-004', 'MOD-BIO-005', 'MOD-BIO-006'],
    sourceModulePaths: [
      modulePath('模块_DNA模板与引物准备_MOD-BIO-001_draft'), modulePath('模块_PCR反应建立与热循环_MOD-BIO-002_draft'), modulePath('模块_PCR产物保存与交接_MOD-BIO-003_draft'),
      modulePath('模块_琼脂糖凝胶配制与浓度选择_MOD-BIO-004_draft'), modulePath('模块_琼脂糖凝胶电泳与成像_MOD-BIO-005_draft'), modulePath('模块_凝胶结果归档与样品交接_MOD-BIO-006_draft')
    ],
    rationale: '将模板与引物准备、反应建立、产物保存和凝胶验证装配为可执行集合。'
  },
  {
    id: 'GIBSON', title: 'Gibson Assembly', targetKind: 'Protocol', bundleId: 'PROT-PILOT-GIBSON-001', stepCount: 19,
    sourceProtocol: join('01_正式知识库', '01_实验方案库', '01_已确认方案', '方案_Gibson Assembly_001.md'),
    sourceModules: ['MOD-BIO-015', 'MOD-BIO-016', 'MOD-BIO-017'],
    sourceModulePaths: [modulePath('模块_Gibson片段设计与制备_MOD-BIO-015_draft'), modulePath('模块_GibsonAssembly反应_MOD-BIO-016_draft'), modulePath('模块_DNA组装后转化与筛选_MOD-BIO-017_draft')],
    rationale: '将片段设计、组装反应和转化筛选装配为包含两条反应路线的集合。'
  },
  {
    id: 'CELL_FREE', title: '无细胞提取物与 TX-TL', targetKind: 'Protocol',
    sourceProtocol: join('01_正式知识库', '01_实验方案库', '01_已确认方案', '方案_无细胞提取物制备_001.md'),
    sourceModules: ['MOD-BIO-011', 'MOD-BIO-012', 'MOD-BIO-013', 'MOD-BIO-014'], sourceModulePaths: [],
    rationale: '保留为下一批迁移预览，尚未开放装载。'
  }
]

interface StepDefinition { key: string; title: string; module: string; body: string; components: StepComponent[]; case?: string; jumpKey?: string }
const component = (类型: StepComponent['类型'], 标签: string, 数值?: string, 单位?: string, 说明?: string): StepComponent => ({ 组件GUID: deterministicGuid(`${类型}:${标签}:${数值 ?? ''}:${单位 ?? ''}:${说明 ?? ''}:${Math.random()}`), 类型, 标签, ...(数值 ? { 数值 } : {}), ...(单位 ? { 单位 } : {}), ...(说明 ? { 说明 } : {}) })
const link = (path: string) => `[[${path.replace(/\\/g, '/').replace(/\.md$/, '')}]]`

const pcrSteps: StepDefinition[] = [
  { key: 'primer-design', title: '设计引物', module: 'MOD-BIO-001', body: '依据目标区域设计正反向引物，并记录模板、目标片段与设计版本。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_DNA模板与引物准备_MOD-BIO-001_draft]]。', components: [component('温度', '引物 Tm', '55–65', '°C'), component('浓度', 'GC 含量', '40–60', '%'), component('预期结果', '设计记录', undefined, undefined, '正反向引物与目标区域可追溯。')] },
  { key: 'primer-template', title: '配制引物与检查模板', module: 'MOD-BIO-001', body: '将 100 µM 引物母液配制为 10 µM 工作液；确认模板类型、质量和批次。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_DNA模板与引物准备_MOD-BIO-001_draft]]。', components: [component('浓度', '引物工作液', '10', 'µM'), component('浓度', '引物母液', '100', 'µM'), component('试剂', 'DNA 模板')] },
  { key: 'thaw-program', title: '解冻试剂及设置程序', module: 'MOD-BIO-002', body: '在冰上解冻 PCR 试剂，混匀后短暂离心；按目标片段长度设置热循环仪程序。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_PCR反应建立与热循环_MOD-BIO-002_draft]]。', components: [component('设备', 'PCR 仪'), component('安全', '低温操作', undefined, undefined, '试剂全程置冰上。')] },
  { key: 'master-mix', title: '配制 Master Mix', module: 'MOD-BIO-002', body: '按反应数加余量配制 Master Mix，模板后加。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_PCR反应建立与热循环_MOD-BIO-002_draft]]。', components: [component('用量', '反应总体积', '50', 'µL'), component('用量', '10× Buffer', '5', 'µL'), component('用量', 'dNTP mix', '1', 'µL'), component('浓度', 'Mg²⁺', '1.5–2.0', 'mM'), component('试剂', 'Taq DNA 聚合酶')] },
  { key: 'template-control', title: '加模板与对照', module: 'MOD-BIO-002', body: '向各反应管加入模板，同时设置阳性、阴性或无模板对照。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_PCR反应建立与热循环_MOD-BIO-002_draft]]。', components: [component('浓度', '引物终浓度', '0.2–0.5', 'µM'), component('用量', '基因组 DNA', '50–100', 'ng'), component('用量', '质粒 DNA', '1', 'ng')] },
  { key: 'mix-spin', title: '混匀离心', module: 'MOD-BIO-002', body: '轻柔混匀反应液并短暂离心，使液体收集于管底。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_PCR反应建立与热循环_MOD-BIO-002_draft]]。', components: [component('设备', '微量离心机'), component('安全', '避免气泡', undefined, undefined, '轻柔混匀。')] },
  { key: 'initial-denaturation', title: '初始变性', module: 'MOD-BIO-002', body: '启动热循环并完成初始变性。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_PCR反应建立与热循环_MOD-BIO-002_draft]]。', components: [component('温度', '初始变性', '94–95', '°C'), component('时间', '初始变性', '2–5', 'min')] },
  { key: 'cycles', title: '循环变性/退火/延伸', module: 'MOD-BIO-002', body: '执行变性、退火和延伸循环；退火温度以引物 Tm 为依据。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_PCR反应建立与热循环_MOD-BIO-002_draft]]。', components: [component('温度', '循环变性', '94–95', '°C'), component('时间', '循环变性', '15–30', 's'), component('温度', '默认退火', '55', '°C'), component('温度', '延伸', '72', '°C'), component('时间', '延伸', '60', 's/kb'), component('用量', '循环数', '25–35', 'cycles')] },
  { key: 'final-extension', title: '终末延伸与保温', module: 'MOD-BIO-002', body: '完成终末延伸后转入保温。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_PCR反应建立与热循环_MOD-BIO-002_draft]]。', components: [component('温度', '终末延伸', '72', '°C'), component('时间', '终末延伸', '5–10', 'min'), component('温度', '保温', '4–10', '°C')] },
  { key: 'store-product', title: '保存产物', module: 'MOD-BIO-003', body: '取样进行验证，按预期用途保存 PCR 产物。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_PCR产物保存与交接_MOD-BIO-003_draft]]。', components: [component('用量', '验证取样', '3–5', 'µL'), component('温度', '短期保存', '4', '°C', '≤1 周'), component('温度', '长期保存', '−20', '°C')] },
  { key: 'gel-concentration', title: '选择凝胶浓度', module: 'MOD-BIO-004', body: '按片段大小选择琼脂糖浓度；本试点默认 1% 凝胶。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_琼脂糖凝胶配制与浓度选择_MOD-BIO-004_draft]]。', components: [component('浓度', '琼脂糖凝胶', '1', '%'), component('预期结果', '适用片段范围', '0.5–10', 'kb')] },
  { key: 'cast-gel', title: '配胶', module: 'MOD-BIO-005', body: '配制琼脂糖凝胶，冷却后加染料并在制胶槽中凝固。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_琼脂糖凝胶电泳与成像_MOD-BIO-005_draft]]。', components: [component('用量', '琼脂糖', '1', 'g'), component('用量', 'TAE 缓冲液', '100', 'mL'), component('温度', '加染料前冷却', '50–55', '°C'), component('安全', '核酸染料', undefined, undefined, '依试剂安全要求操作。')] },
  { key: 'sample-ladder', title: '准备样品与 Ladder', module: 'MOD-BIO-005', body: '将 PCR 产物与上样缓冲液混合，准备 DNA Ladder。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_琼脂糖凝胶电泳与成像_MOD-BIO-005_draft]]。', components: [component('用量', 'DNA 上样量', '20–250', 'ng'), component('试剂', 'DNA Ladder')] },
  { key: 'electrophoresis', title: '上样与电泳', module: 'MOD-BIO-005', body: '上样后在缓冲液中电泳，记录电压和运行时间。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_琼脂糖凝胶电泳与成像_MOD-BIO-005_draft]]。', components: [component('温度', '电泳电压', '100', 'V'), component('时间', '电泳', '30–60', 'min'), component('设备', '琼脂糖凝胶电泳槽')] },
  { key: 'imaging', title: '成像', module: 'MOD-BIO-005', body: '在 UV 或蓝光成像系统下获取凝胶图像。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_琼脂糖凝胶电泳与成像_MOD-BIO-005_draft]]。', components: [component('设备', 'UV/蓝光成像系统'), component('安全', '紫外防护', undefined, undefined, '按设备要求佩戴防护用品。')] },
  { key: 'band-call', title: '条带判定', module: 'MOD-BIO-006', body: '依据 Ladder 判断条带大小、特异性与产量，记录异常条带。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_凝胶结果归档与样品交接_MOD-BIO-006_draft]]。', components: [component('预期结果', '条带判定', undefined, undefined, '目标大小条带清晰且对照符合预期。')] },
  { key: 'archive-data', title: '数据归档', module: 'MOD-BIO-006', body: '归档凝胶原始图、判定结果和 PCR 参数。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_凝胶结果归档与样品交接_MOD-BIO-006_draft]]。', components: [component('数据集', '凝胶图像与参数记录')] },
  { key: 'handover-waste', title: '样品交接与废物处理', module: 'MOD-BIO-006', body: '完成样品标签与去向记录，并按实验室规范处理凝胶和染料废物。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_凝胶结果归档与样品交接_MOD-BIO-006_draft]]。', components: [component('安全', '凝胶与染料废物', undefined, undefined, '按实验室废物流程处理。')] }
]

const gibsonSteps: StepDefinition[] = [
  { key: 'fragment-order', title: '确定片段顺序', module: 'MOD-BIO-015', body: '确认载体、插入片段及拼接顺序，并建立片段清单。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_Gibson片段设计与制备_MOD-BIO-015_draft]]。', components: [component('预期结果', '片段装配图', undefined, undefined, '片段顺序和方向已确认。')] },
  { key: 'overlap-design', title: '设计重叠区', module: 'MOD-BIO-015', body: '为相邻片段设计同源重叠区。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_Gibson片段设计与制备_MOD-BIO-015_draft]]。', components: [component('用量', '重叠区长度', '15–40', 'bp')] },
  { key: 'tm-repeat-check', title: '检查 Tm 与重复序列', module: 'MOD-BIO-015', body: '检查重叠区 Tm 与重复序列风险。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_Gibson片段设计与制备_MOD-BIO-015_draft]]。', components: [component('温度', '重叠区 Tm', '≥48', '°C'), component('备注', '重复序列', '≥6', '连续碱基', '避免长重复。')] },
  { key: 'pcr-prep', title: 'PCR 制备', module: 'MOD-BIO-015', body: '按片段设计完成 PCR 制备，保留反应记录。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_Gibson片段设计与制备_MOD-BIO-015_draft]]。', components: [component('试剂', 'PCR 片段')] },
  { key: 'gel-verify', title: '凝胶验证', module: 'MOD-BIO-015', body: '对 PCR 片段进行凝胶验证，确认大小与特异性。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_Gibson片段设计与制备_MOD-BIO-015_draft]]。', components: [component('预期结果', '片段验证', undefined, undefined, '条带大小符合设计。')] },
  { key: 'purify', title: '纯化', module: 'MOD-BIO-015', body: '纯化经验证的 DNA 片段，记录回收批次。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_Gibson片段设计与制备_MOD-BIO-015_draft]]。', components: [component('试剂', 'DNA 纯化试剂盒')] },
  { key: 'quantify', title: '定量', module: 'MOD-BIO-015', body: '测定纯化 DNA 浓度，记录用于组装的输入量。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_Gibson片段设计与制备_MOD-BIO-015_draft]]。', components: [component('用量', 'DNA 输入量', '50–200', 'ng')] },
  { key: 'molar-ratio', title: '计算摩尔比', module: 'MOD-BIO-015', body: '按片段数和长度计算 DNA 摩尔量及载体:插入片段比例。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_Gibson片段设计与制备_MOD-BIO-015_draft]]。', components: [component('公式', 'DNA 摩尔量', undefined, undefined, 'pmol = ng × 1000 / (bp × 650)'), component('用量', '2–3 片段总量', '0.02–0.5', 'pmol'), component('用量', '插入:载体', '2–3:1')] },
  { key: 'select-mix', title: '选择体系', module: 'MOD-BIO-016', body: '选择自制 Master Mix（A 法）或 NEB 商业 Master Mix（B 法），运行记录必须明确选定路线并跳过替代步骤。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_GibsonAssembly反应_MOD-BIO-016_draft]]。', components: [component('备注', '路线选择', undefined, undefined, 'A 法与 B 法二选一。')] },
  { key: 'self-mix', title: 'A法配液', module: 'MOD-BIO-016', case: '自制 Master Mix', jumpKey: 'mix-spin', body: '选择自制 Master Mix 时，加入 15 µL 1.33× Master Mix 和不超过 5 µL DNA；完成后跳至共同混匀步骤。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_GibsonAssembly反应_MOD-BIO-016_draft]]。', components: [component('用量', '1.33× Master Mix', '15', 'µL'), component('用量', 'DNA', '≤5', 'µL'), component('用量', '反应总体积', '20', 'µL'), component('跳转', '完成后跳转', undefined, undefined, '跳过 B 法，进入混匀离心。')] },
  { key: 'neb-mix', title: 'B法配液', module: 'MOD-BIO-016', case: 'NEB商业 Master Mix', body: '选择 NEB 商业 Master Mix 时，加入 10 µL 2× Master Mix 和 10 µL DNA。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_GibsonAssembly反应_MOD-BIO-016_draft]]。', components: [component('用量', 'NEB 2× Master Mix', '10', 'µL'), component('用量', 'DNA', '10', 'µL'), component('用量', '反应总体积', '20', 'µL')] },
  { key: 'mix-spin', title: '混匀离心', module: 'MOD-BIO-016', body: '轻柔混匀组装反应液并短暂离心。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_GibsonAssembly反应_MOD-BIO-016_draft]]。', components: [component('设备', '微量离心机')] },
  { key: 'incubate', title: '50°C孵育', module: 'MOD-BIO-016', body: '按片段数在 50°C 完成 Gibson Assembly 孵育。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_GibsonAssembly反应_MOD-BIO-016_draft]]。', components: [component('温度', '组装孵育', '50', '°C'), component('时间', '孵育', '15–60', 'min'), component('时间', '2–3 片段', '15', 'min'), component('时间', '4–6 片段', '30', 'min')] },
  { key: 'hold', title: '暂存', module: 'MOD-BIO-016', body: '孵育结束后按后续转化安排暂存组装产物。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_GibsonAssembly反应_MOD-BIO-016_draft]]。', components: [component('备注', '组装产物暂存')] },
  { key: 'competent-cells', title: '准备感受态与对照', module: 'MOD-BIO-017', body: '准备感受态细胞以及阳性、阴性对照。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_DNA组装后转化与筛选_MOD-BIO-017_draft]]。', components: [component('试剂', '感受态细胞'), component('备注', '转化对照')] },
  { key: 'transform', title: '转化', module: 'MOD-BIO-017', body: '向感受态细胞加入 Gibson 组装产物，按细胞体系完成转化。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_DNA组装后转化与筛选_MOD-BIO-017_draft]]。', components: [component('用量', '组装产物', '2–5', 'µL'), component('安全', '无菌操作')] },
  { key: 'recover-plate', title: '复苏与涂板', module: 'MOD-BIO-017', body: '复苏转化细胞并涂布至选择平板。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_DNA组装后转化与筛选_MOD-BIO-017_draft]]。', components: [component('时间', '复苏', '45–60', 'min'), component('设备', '恒温振荡器'), component('试剂', '选择平板')] },
  { key: 'culture-screen', title: '培养与筛选', module: 'MOD-BIO-017', body: '37°C 培养并挑取候选克隆开展筛选验证。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_DNA组装后转化与筛选_MOD-BIO-017_draft]]。', components: [component('温度', '培养', '37', '°C'), component('时间', '培养', '12–16', 'h'), component('预期结果', '候选克隆')] },
  { key: 'efficiency-archive', title: '效率计算和归档', module: 'MOD-BIO-017', body: '记录菌落数、转化效率、筛选结果和原始数据路径。\n\n来源模块：[[01_正式知识库/01_实验方案库/03_实验模块库/02_草稿模块/模块_DNA组装后转化与筛选_MOD-BIO-017_draft]]。', components: [component('公式', '转化效率', undefined, undefined, '按实验室记录模板计算。'), component('数据集', '转化与筛选结果')] }
]

const definitions = (id: PilotId): StepDefinition[] => id === 'PCR' ? pcrSteps : gibsonSteps
const getSpec = (id: PilotId) => {
  const spec = pilotMigrationSpecs.find((item): item is PilotMigrationSpec & { id: PilotId; bundleId: string; stepCount: number } => item.id === id)
  if (!spec?.bundleId || !spec.stepCount) throw new Error(`未知试点：${id}`)
  return spec
}
function deterministicGuid(seed: string): string {
  const value = createHash('sha256').update(seed).digest('hex')
  const version = `5${value.slice(13, 16)}`
  const variant = ((Number.parseInt(value[16], 16) & 0x3) | 0x8).toString(16) + value.slice(17, 20)
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${version}-${variant}-${value.slice(20, 32)}`
}
const rootPath = (id: string) => join(workspace, id, `protocol_${id}.md`)
const stepPath = (id: string, order: number, guid: string) => join(workspace, id, 'steps', `${String(order).padStart(3, '0')}_${guid}.md`)
const collectLinks = (content: string): string[] => Array.from(content.matchAll(/\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g), (match) => `[[${match[1]}]]`)
const sourceHash = (files: Array<{ path: string; hash: string }>) => hashText(JSON.stringify(files.map((file) => ({ path: file.path.replace(/\\/g, '/'), hash: file.hash }))))

export async function listPilots(vault: VaultRepository): Promise<PilotLoadState[]> {
  return Promise.all((['PCR', 'GIBSON'] as const).map(async (pilotId) => {
    const spec = getSpec(pilotId)
    const root = await vault.read(rootPath(spec.bundleId))
    if (!root) return { pilotId, title: spec.title, sourceProtocol: spec.sourceProtocol, sourceModules: spec.sourceModules, bundleId: spec.bundleId, stepCount: spec.stepCount, loaded: false }
    const parsed = protocolBundleSchema.safeParse(matter(root.content).data)
    return { pilotId, title: spec.title, sourceProtocol: spec.sourceProtocol, sourceModules: spec.sourceModules, bundleId: spec.bundleId, stepCount: spec.stepCount, loaded: parsed.success, sourceHash: parsed.success ? parsed.data.迁移来源哈希 : undefined }
  }))
}

export async function loadPilot(vault: VaultRepository, pilotId: PilotId): Promise<PilotLoadResult> {
  const spec = getSpec(pilotId)
  const sourcePaths = [spec.sourceProtocol, ...spec.sourceModulePaths]
  const sourceFiles = await Promise.all(sourcePaths.map(async (path) => {
    const file = await vault.read(path)
    if (!file) throw new Error(`试点来源缺失：${path}`)
    return { path, hash: file.hash, content: file.content }
  }))
  const combinedHash = sourceHash(sourceFiles)
  const bundlePath = rootPath(spec.bundleId)
  const existing = await vault.read(bundlePath)
  if (existing) {
    const meta = protocolBundleSchema.safeParse(matter(existing.content).data)
    if (meta.success && meta.data.记录类型 === 'Protocol' && meta.data.Protocol编号 === spec.bundleId && meta.data.迁移来源哈希 === combinedHash) {
      return { pilotId, bundleId: spec.bundleId, path: bundlePath, stepCount: spec.stepCount, sourceHash: combinedHash, created: false }
    }
    throw new Error(`试点编号已占用或来源已变化：${spec.bundleId}`)
  }

  const stepDefinitions = definitions(pilotId)
  if (stepDefinitions.length !== spec.stepCount) throw new Error(`试点步骤数不匹配：${pilotId}`)
  const guidByKey = new Map(stepDefinitions.map((step) => [step.key, deterministicGuid(`${spec.bundleId}:${step.key}`)]))
  const sources = [...new Set(sourceFiles.flatMap((file) => [link(file.path), ...collectLinks(file.content)]))]
  const sourceProtocol = matter(sourceFiles[0].content)
  const meta = protocolBundleSchema.parse({
    模式版本: 2, 标题: spec.title, 标签: ['试点迁移'], 总体备注: '', 版本: '0.1.0', 记录类型: 'Protocol', Protocol编号: spec.bundleId, 状态: '草稿', 正式状态: '未发布', 创建日期: today(), 最后更新: today(),
    来源列表: sources, 迁移来源: [link(spec.sourceProtocol), ...spec.sourceModulePaths.map(link)], 迁移来源哈希: combinedHash,
    迁移预览: link(join(previewDirectory, `迁移预览_${pilotId}_科研工作台V0.40.md`))
  })
  const introduction = `由 ${link(spec.sourceProtocol)} 与草稿模块装配的可执行试点。原始方案和模块保持权威来源；本 Bundle 用于应用内编辑、运行与审核预览。\n\n${sourceProtocol.content.match(/## 1\. 实验目的\n([\s\S]*?)(?=\n## |$)/)?.[1]?.trim() ?? ''}`
  const guidelines = sourceProtocol.content.match(/## 2\. 适用范围\n([\s\S]*?)(?=\n## |$)/)?.[1]?.trim() ?? '执行前确认来源模块、样品状态和实验室安全要求。'
  const materials = `- 源方案：${link(spec.sourceProtocol)}\n${spec.sourceModulePaths.map((path) => `- 源模块：${link(path)}`).join('\n')}`
  const rootContent = matter.stringify(`# ${spec.title}\n\n## 说明\n\n${introduction}\n\n## 总体备注\n\n\n## 执行前准备\n\n${guidelines}\n\n## 材料\n\n${materials}\n`, meta)
  const changes = [{ path: bundlePath, content: rootContent, expectedHash: null as string | null }]
  for (const [index, definition] of stepDefinitions.entries()) {
    const guid = guidByKey.get(definition.key)!
    const step: ProtocolStep = protocolStepSchema.parse({
      记录类型: 'Protocol步骤', 模式版本: 2, 步骤GUID: guid, 前序步骤GUID: index === 0 ? null : guidByKey.get(stepDefinitions[index - 1].key)!, 顺序: index + 1,
      状态: '草稿', 章节: definition.title, 步骤备注: '', ...(definition.case ? { Case: definition.case } : {}), ...(definition.jumpKey ? { 跳转到: guidByKey.get(definition.jumpKey) } : {}), 组件: definition.components
    })
    changes.push({ path: stepPath(spec.bundleId, index + 1, guid), content: matter.stringify(definition.body, step), expectedHash: null })
  }
  const previewPath = join(previewDirectory, `迁移预览_${pilotId}_科研工作台V0.40.md`)
  const preview = await vault.read(previewPath)
  if (!preview) throw new Error(`迁移预览缺失：${previewPath}`)
  const previewMatter = matter(preview.content)
  const previewContent = matter.stringify(`${previewMatter.content.trim()}\n\n## 试点装载\n\n- 目标 Bundle：${link(bundlePath)}\n- 迁移来源哈希：\`${combinedHash}\`\n- 装载日期：${today()}\n- 装载状态：草稿已装载；人工守恒检查继续待确认。\n`, { ...previewMatter.data, 目标Bundle: link(bundlePath), 迁移来源哈希: combinedHash, 装载日期: today() })
  changes.push({ path: previewPath, content: previewContent, expectedHash: preview.hash })
  await vault.transaction(changes)
  await vault.appendDailyLog(`装载 ${pilotId} Protocol 试点草稿`, [bundlePath, previewPath])
  return { pilotId, bundleId: spec.bundleId, path: bundlePath, stepCount: spec.stepCount, sourceHash: combinedHash, created: true }
}

export async function createPilotMigrationPreview(vault: VaultRepository, id: PilotMigrationSpec['id']): Promise<string> {
  const spec = pilotMigrationSpecs.find((item) => item.id === id)
  if (!spec) throw new Error(`未知试点：${id}`)
  const path = join(previewDirectory, `迁移预览_${spec.id}_科研工作台V0.40.md`)
  const source = await vault.read(spec.sourceProtocol)
  const sourceTitle = source ? String(matter(source.content).data.title ?? spec.title) : spec.title
  const data = { title: `${spec.id} 科研工作台 V0.40 迁移预览`, 记录类型: '目录说明', 模式版本: 1, 架构版本: 'V0.40', 源方案: link(spec.sourceProtocol), 目标版本: '0.1.0', 生成日期: today() }
  const content = matter.stringify(`> [!warning] 迁移预览\n> 当前权威版本为 ${link(spec.sourceProtocol)}。本文件用于人工审核映射守恒，不触发正式方案升级。\n\n# ${sourceTitle}—科研工作台 V0.40 迁移预览\n\n## 映射\n\n| 原对象 | 目标对象 | 说明 |\n|---|---|---|\n| ${spec.sourceProtocol} | ${spec.targetKind} | ${spec.rationale} |\n${spec.sourceModules.map((module, index) => `| ${module} | Protocol ${index + 1} | 保留原模块编号作为迁移关系 |`).join('\n')}\n\n## 守恒检查\n\n- [ ] 原方案章节已映射\n- [ ] 参数、来源和附件已保留\n- [ ] 分支与暂停点已显式建模\n- [ ] 目标 Bundle 可编译为连续 Markdown\n\n## 人工审核范围\n\n- 模块边界、参数、来源、安全边界和发布范围由人工确认。\n`, data)
  const existing = await vault.read(path)
  await vault.transaction([{ path, content, expectedHash: existing?.hash ?? null }])
  await vault.appendDailyLog('创建科研工作台试点迁移预览', [path])
  return path
}
