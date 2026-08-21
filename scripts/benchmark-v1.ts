import { performance } from 'node:perf_hooks'
import { join } from 'node:path'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { VaultIndexer, VaultRepository } from '../packages/core/src/index'

const main = async (): Promise<void> => {
  const root = process.argv.slice(2).find((value) => value !== '--') ?? await mkdtemp(join(tmpdir(), 'sciloom-benchmark-'))
  const samples = Number(process.env.SCILOOM_BENCH_SAMPLES ?? 3)
  const vault = new VaultRepository(root)
  const durations = async (operation: () => Promise<unknown>): Promise<number[]> => {
    const values: number[] = []
    for (let index = 0; index < samples; index += 1) {
      const start = performance.now()
      await operation()
      values.push(performance.now() - start)
    }
    return values.sort((a, b) => a - b)
  }
  const percentile = (values: number[], p: number): number => values[Math.min(values.length - 1, Math.floor(values.length * p))]
  const indexer = new VaultIndexer(join(root, 'benchmark.sqlite'))
  await indexer.open()
  const coldStart = performance.now()
  await indexer.rebuild(vault)
  const coldRebuild = performance.now() - coldStart
  const warmRebuild = await durations(() => indexer.rebuild(vault))
  const search = await durations(async () => { indexer.search('benchmark-42') })
  const attachments = await durations(async () => { indexer.listAttachments(50000) })
  const report = {
    root,
    samples,
    records: (await vault.listMarkdown('60_SciLoom数据')).length,
    coldRebuildMs: coldRebuild,
    warmRebuildMs: { p50: percentile(warmRebuild, 0.5), p95: percentile(warmRebuild, 0.95), samples: warmRebuild },
    searchMs: { p50: percentile(search, 0.5), p95: percentile(search, 0.95), samples: search },
    attachmentQueryMs: { p50: percentile(attachments, 0.5), p95: percentile(attachments, 0.95), samples: attachments },
  }
  console.log(JSON.stringify(report, null, 2))
  indexer.close()
}

void main()
