// SPDX-License-Identifier: MIT
// Derived from SampleDB data_diffs.py at commit cb6e031efe28c5f7f53146c883dbe74be69b31c8.
// Ported to TypeScript for SciLoom V1 structured version previews.
export type DiffPath = Array<string | number>

export type StructuredDiff =
  | { kind: 'added'; path: DiffPath; value: unknown }
  | { kind: 'removed'; path: DiffPath; value: unknown }
  | { kind: 'changed'; path: DiffPath; before: unknown; after: unknown }

const equal = (left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) return true
  if (typeof left !== typeof right || left === null || right === null) return false
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
    return left.every((value, index) => equal(value, right[index]))
  }
  if (typeof left === 'object' && typeof right === 'object') {
    const a = left as Record<string, unknown>
    const b = right as Record<string, unknown>
    const keys = new Set([...Object.keys(a), ...Object.keys(b)])
    return [...keys].every((key) => equal(a[key], b[key]))
  }
  return false
}

export function diffStructured(before: unknown, after: unknown, path: DiffPath = []): StructuredDiff[] {
  if (equal(before, after)) return []
  if (before === undefined) return [{ kind: 'added', path, value: after }]
  if (after === undefined) return [{ kind: 'removed', path, value: before }]
  if (Array.isArray(before) && Array.isArray(after)) {
    const changes: StructuredDiff[] = []
    const length = Math.max(before.length, after.length)
    for (let index = 0; index < length; index += 1) changes.push(...diffStructured(before[index], after[index], [...path, index]))
    return changes
  }
  if (typeof before === 'object' && typeof after === 'object' && before !== null && after !== null && !Array.isArray(before) && !Array.isArray(after)) {
    const keys = new Set([...Object.keys(before as object), ...Object.keys(after as object)])
    return [...keys].flatMap((key) => diffStructured((before as Record<string, unknown>)[key], (after as Record<string, unknown>)[key], [...path, key]))
  }
  return [{ kind: 'changed', path, before, after }]
}

const clone = <T>(value: T): T => value === undefined ? value : JSON.parse(JSON.stringify(value)) as T

export function applyStructuredDiff<T>(base: T, changes: StructuredDiff[], expectedBase?: unknown): T {
  if (expectedBase !== undefined && !equal(base, expectedBase)) throw new Error('结构化差异的基线已变化')
  const result = clone(base)
  for (const change of changes) {
    if (!change.path.length) throw new Error('差异路径不能为空')
    let parent: unknown = result
    for (const segment of change.path.slice(0, -1)) {
      if (parent === null || typeof parent !== 'object') throw new Error(`差异路径无效：${change.path.join('.')}`)
      parent = (parent as Record<string | number, unknown>)[segment]
    }
    if (parent === null || typeof parent !== 'object') throw new Error(`差异路径无效：${change.path.join('.')}`)
    const key = change.path[change.path.length - 1]
    if (change.kind === 'removed') {
      if (Array.isArray(parent)) parent.splice(Number(key), 1)
      else delete (parent as Record<string | number, unknown>)[key]
    } else {
      (parent as Record<string | number, unknown>)[key] = clone(change.kind === 'added' ? change.value : change.after)
    }
  }
  return result
}

export const formatDiffPath = (path: DiffPath): string => path.map((part) => typeof part === 'number' ? `[${part}]` : part).join('.')
