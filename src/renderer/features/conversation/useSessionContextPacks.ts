import { useCallback, useEffect, useRef, useState } from 'react'
import {
  deriveMarksFromPacks,
  resolveContextPacks,
  type ContextPack
} from '@shared/contextBlocks'

/**
 * 録音中セッションのコンテキストノート（meta.contextPacks）を読み書きする
 *
 * sessionId が null（非セッション録音）なら無効。
 * 書き込みは楽観更新し、sessions:update の meta マージで永続化する。
 * 互換のため deriveMarksFromPacks で導出した marks も同じパッチに載せる
 * （session.json だけを読む他経路・従来検索との整合のため）。
 */
export function useSessionContextPacks(sessionId: string | null): {
  packs: ContextPack[]
  /** packs をイミュータブルに更新して永続化する（mutator は純粋関数であること） */
  mutatePacks: (mutator: (packs: ContextPack[]) => ContextPack[]) => void
} {
  const [packs, setPacks] = useState<ContextPack[]>([])
  // mutatePacks を副作用なしの state updater 外で計算するための最新値参照
  const packsRef = useRef<ContextPack[]>([])
  // 読込完了前に書き込みが走った場合はローカル側が進んでいるため、
  // 遅れて届いた load 結果で上書きしないようにするフラグ
  const dirtyRef = useRef(false)

  useEffect(() => {
    if (!sessionId) {
      packsRef.current = []
      dirtyRef.current = false
      setPacks([])
      return
    }
    dirtyRef.current = false
    let cancelled = false
    void window.electronAPI
      .sessionLoad(sessionId)
      .then((session) => {
        if (cancelled || dirtyRef.current) return
        const resolved = resolveContextPacks(session.meta)
        packsRef.current = resolved
        setPacks(resolved)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [sessionId])

  const mutatePacks = useCallback(
    (mutator: (packs: ContextPack[]) => ContextPack[]): void => {
      if (!sessionId) return
      dirtyRef.current = true
      const next = mutator(packsRef.current)
      packsRef.current = next
      setPacks(next)
      void window.electronAPI.sessionUpdate(sessionId, {
        meta: { contextPacks: next, marks: deriveMarksFromPacks(next) }
      })
    },
    [sessionId]
  )

  return { packs, mutatePacks }
}
