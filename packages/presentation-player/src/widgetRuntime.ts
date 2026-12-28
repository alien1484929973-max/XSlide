import type { PlayerWidgetPlaybackEvent, PlayerWidgetStateStore } from './types'

export const createWidgetStateStore = (): PlayerWidgetStateStore => {
  const values = new Map<string, unknown>()
  return {
    get: key => values.get(key),
    set: (key, value) => {
      values.set(key, value)
    },
  }
}

export class WidgetPlaybackChannel {
  private readonly listeners = new Set<(event: PlayerWidgetPlaybackEvent) => void>()
  private current: PlayerWidgetPlaybackEvent
  active = true

  constructor(initial: PlayerWidgetPlaybackEvent) {
    this.current = initial
  }

  subscribe(listener: (event: PlayerWidgetPlaybackEvent) => void) {
    if (!this.active) return () => {}
    this.listeners.add(listener)
    listener({ ...this.current, reason: 'restore', animationIds: [] })
    return () => {
      this.listeners.delete(listener)
    }
  }

  advance(stepIndex: number, animationIds: string[]) {
    if (!this.active) return
    this.current = { ...this.current, stepIndex, reason: 'advance', animationIds: [...animationIds] }
    for (const listener of Array.from(this.listeners)) {
      if (!this.active) break
      listener({ ...this.current, animationIds: [...this.current.animationIds] })
    }
  }

  deactivate() {
    this.active = false
    this.listeners.clear()
  }
}

export interface WidgetRuntime {
  channel: WidgetPlaybackChannel
  stateStore: PlayerWidgetStateStore
}
