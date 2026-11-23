import { useCallback, useEffect, useState } from 'react'
import type { SessionMark, SessionMarkKind } from '@shared/session'

const overlaps = (m: SessionMark, range: { start: number; end: number }): boolean =>
  range.start < m.end && m.start < range.end

/**
 * セッションの印（meta.marks）を読み書きする
 *
 * sessionId が null（非セッション録音）なら印機能は無効。
 * 録音中でも sessions:update の meta マージで永続化できる。
 */
export function useSessionMarks(sessionId: string | null): {
  marks: SessionMark[]
  addMark: (mark: { kind: SessionMarkKind; start: number; end: number }) => void
  removeMarks: (range: { start: number; end: number }) => void
} {
  const [marks, setMarks] = useState<SessionMark[]>([])

  useEffect(() => {
    if (!sessionId) {
      setMarks([])
      return
    }
    let cancelled = false
    void window.electronAPI
      .sessionLoad(sessionId)
      .then((session) => {
        if (!cancelled) setMarks(session.meta?.marks ?? [])
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [sessionId])

  const addMark = useCallback(
    (mark: { kind: SessionMarkKind; start: number; end: number }): void => {
      if (!sessionId) return
      setMarks((prev) => {
        const next = [
          ...prev.filter((m) => !overlaps(m, mark)),
          { ...mark, id: crypto.randomUUID() }
        ]
        void window.electronAPI.sessionUpdate(sessionId, { meta: { marks: next } })
        return next
      })
    },
    [sessionId]
  )

  const removeMarks = useCallback(
    (range: { start: number; end: number }): void => {
      if (!sessionId) return
      setMarks((prev) => {
        const next = prev.filter((m) => !overlaps(m, range))
        void window.electronAPI.sessionUpdate(sessionId, { meta: { marks: next } })
        return next
      })
    },
    [sessionId]
  )

  return { marks, addMark, removeMarks }
}
