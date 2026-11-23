import { useCallback, useEffect, useState } from 'react'

/**
 * セッションのタイトル・メモ（meta.title / meta.memo）を読み書きする
 *
 * sessionId が null（非セッション録音）なら編集は無効。
 * 録音中でも sessions:update の meta マージで永続化できる
 * （marks など他キーは main 側の mergeSessionMeta が保持する）。
 */
export function useSessionMeta(sessionId: string | null): {
  title: string | undefined
  memo: string | undefined
  update: (patch: { title?: string; memo?: string }) => void
} {
  const [title, setTitle] = useState<string | undefined>(undefined)
  const [memo, setMemo] = useState<string | undefined>(undefined)

  useEffect(() => {
    if (!sessionId) {
      setTitle(undefined)
      setMemo(undefined)
      return
    }
    let cancelled = false
    void window.electronAPI
      .sessionLoad(sessionId)
      .then((session) => {
        if (cancelled) return
        setTitle(session.meta?.title)
        setMemo(session.meta?.memo)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [sessionId])

  const update = useCallback(
    (patch: { title?: string; memo?: string }): void => {
      if (!sessionId) return
      // undefined キーをパッチに混ぜない（mergeSessionMeta が既存値を消さないよう）
      const meta: { title?: string; memo?: string } = {}
      if (patch.title !== undefined) {
        setTitle(patch.title)
        meta.title = patch.title
      }
      if (patch.memo !== undefined) {
        setMemo(patch.memo)
        meta.memo = patch.memo
      }
      if (Object.keys(meta).length === 0) return
      void window.electronAPI.sessionUpdate(sessionId, { meta })
    },
    [sessionId]
  )

  return { title, memo, update }
}
