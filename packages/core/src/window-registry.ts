export type AuxiliaryWindowKind = 'reader' | 'draft'

export interface WindowRegistration<T = unknown> {
  kind: AuxiliaryWindowKind
  recordId: string
  window: T
  openedAt: number
}

/** Pure window ownership registry; Electron adapters provide focus/close behavior. */
export class WindowRegistry<T = unknown> {
  private readonly registrations = new Map<string, WindowRegistration<T>>()

  register(kind: AuxiliaryWindowKind, recordId: string, window: T): WindowRegistration<T> {
    const key = kind === 'draft' ? `${kind}:${recordId}` : `${kind}:${recordId}:${Date.now()}:${Math.random().toString(36).slice(2)}`
    const existing = kind === 'draft' ? this.find(kind, recordId) : undefined
    if (existing) return existing
    const registration = { kind, recordId, window, openedAt: Date.now() }
    this.registrations.set(key, registration)
    return registration
  }

  find(kind: AuxiliaryWindowKind, recordId: string): WindowRegistration<T> | undefined {
    return [...this.registrations.values()].find((item) => item.kind === kind && item.recordId === recordId)
  }

  unregister(kind: AuxiliaryWindowKind, recordId: string): void {
    for (const [key, item] of this.registrations) if (item.kind === kind && item.recordId === recordId) this.registrations.delete(key)
  }

  unregisterWindow(window: T): void {
    for (const [key, item] of this.registrations) if (item.window === window) this.registrations.delete(key)
  }

  list(kind?: AuxiliaryWindowKind): WindowRegistration<T>[] {
    return [...this.registrations.values()].filter((item) => !kind || item.kind === kind)
  }
}
