// SPDX-License-Identifier: Apache-2.0
// Derived from LaminDB _is_versioned.py at commit e1f94e22f0326953ce16190304df19a7a5c96691.
// Ported to TypeScript for SciLoom V1 immutable version families.
export interface VersionRecord {
  familyId: string
  version: string
  path: string
  hash: string
  previousVersion?: string
  isLatest: boolean
}

const compareVersions = (left: string, right: string): number => {
  const a = left.split('.').map((part) => Number(part) || 0)
  const b = right.split('.').map((part) => Number(part) || 0)
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const delta = (a[index] ?? 0) - (b[index] ?? 0)
    if (delta !== 0) return delta
  }
  return 0
}

export function nextPatchVersion(records: readonly VersionRecord[], familyId: string): string {
  const current = records.filter((record) => record.familyId === familyId).sort((a, b) => compareVersions(b.version, a.version))[0]
  if (!current) return '1.0.0'
  const parts = current.version.split('.').map((part) => Number(part) || 0)
  return `${parts[0] ?? 0}.${parts[1] ?? 0}.${(parts[2] ?? 0) + 1}`
}

export function selectLatestVersion(records: readonly VersionRecord[], familyId: string): VersionRecord | null {
  return records.filter((record) => record.familyId === familyId).sort((a, b) => compareVersions(b.version, a.version))[0] ?? null
}
