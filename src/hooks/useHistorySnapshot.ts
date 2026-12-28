import debounce from 'lodash/debounce.js'
import throttle from 'lodash/throttle.js'
import type { DebouncedFunc } from 'lodash'
import { useSnapshotStore } from '@/store'

const pendingSnapshots = new WeakMap<ReturnType<typeof useSnapshotStore>, Set<DebouncedFunc<() => Promise<void>>>>()

export default () => {
  const snapshotStore = useSnapshotStore()
  const pending = pendingSnapshots.get(snapshotStore) || new Set<DebouncedFunc<() => Promise<void>>>()
  pendingSnapshots.set(snapshotStore, pending)

  // 添加历史快照(历史记录)
  const saveSnapshot = debounce(function() {
    pending.delete(saveSnapshot)
    return snapshotStore.addSnapshot()
  }, 300, { trailing: true })

  const addHistorySnapshot = () => {
    pending.add(saveSnapshot)
    saveSnapshot()
  }

  const flushHistorySnapshot = () => saveSnapshot.flush()
  const cancelHistorySnapshot = () => {
    pending.delete(saveSnapshot)
    saveSnapshot.cancel()
  }

  const flushHistorySnapshots = () => {
    if (!pending.size) return

    for (const save of pending) save.cancel()
    pending.clear()
    return snapshotStore.addSnapshot()
  }

  // Commit pending edits before moving the cursor. Otherwise the debounce
  // timer can overwrite the restored state and delete the redo branch.
  const navigate = (offset: -1 | 1) => throttle(async () => {
    await flushHistorySnapshots()
    await snapshotStore.moveHistory(offset)
  }, 100, { leading: true, trailing: false })

  return {
    addHistorySnapshot,
    flushHistorySnapshot,
    cancelHistorySnapshot,
    flushHistorySnapshots,
    redo: navigate(1),
    undo: navigate(-1),
  }
}
