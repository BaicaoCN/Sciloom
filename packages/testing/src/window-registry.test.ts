import { describe, expect, it } from 'vitest'
import { WindowRegistry } from '@sciloom/core'

describe('window registry', () => {
  it('reuses one draft and allows multiple official readers', () => {
    const registry = new WindowRegistry<{ id: string }>()
    const draft = registry.register('draft', 'DRAFT-001', { id: 'draft-1' })
    expect(registry.register('draft', 'DRAFT-001', { id: 'draft-2' })).toBe(draft)
    const readerOne = { id: 'reader-1' }
    const readerTwo = { id: 'reader-2' }
    registry.register('reader', 'PROT-001-v1.0.0', readerOne)
    registry.register('reader', 'PROT-001-v1.0.0', readerTwo)
    expect(registry.list('draft')).toHaveLength(1)
    expect(registry.list('reader')).toHaveLength(2)
    registry.unregister('draft', 'DRAFT-001')
    expect(registry.find('draft', 'DRAFT-001')).toBeUndefined()
    registry.unregisterWindow(readerOne)
    expect(registry.list('reader').map((item) => item.window)).toEqual([readerTwo])
  })
})
