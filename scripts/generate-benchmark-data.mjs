import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const root = process.argv.slice(2).find((value) => value !== '--')
if (!root) throw new Error('用法：node scripts/generate-benchmark-data.mjs <目录>')
const recordCount = Number(process.env.SCILOOM_BENCH_RECORDS ?? 5000)
const attachmentCount = Number(process.env.SCILOOM_BENCH_ATTACHMENTS ?? 50000)
if (!Number.isInteger(recordCount) || recordCount < 1 || !Number.isInteger(attachmentCount) || attachmentCount < 1) throw new Error('基准数量必须是正整数')
await mkdir(join(root, '60_SciLoom数据', '02_实验', '02_实验记录'), { recursive: true })
await mkdir(join(root, '60_SciLoom数据', '02_实验', '附件', 'BENCH'), { recursive: true })
for (let index = 1; index <= recordCount; index += 1) {
  const id = `EXP-260814-${String((index - 1) % 9 + 1).padStart(2, '0')}-${String(Math.floor((index - 1) / 9) + 1).padStart(4, '0')}`
  const content = `---\n记录类型: 实验记录\n模式版本: 1\n实验编号: ${id}\n标题: 基准实验 ${index}\n状态: 可编辑\n结论: benchmark-${index % 97}\n---\n\n# 结果\n\n基准数据 ${index}\n`
  await writeFile(join(root, '60_SciLoom数据', '02_实验', '02_实验记录', `${id}.md`), content, 'utf8')
}
const empty = Buffer.alloc(64)
for (let index = 1; index <= attachmentCount; index += 1) await writeFile(join(root, '60_SciLoom数据', '02_实验', '附件', 'BENCH', `attachment-${String(index).padStart(5, '0')}.bin`), empty)
console.log(JSON.stringify({ root, recordCount, attachmentCount }))
