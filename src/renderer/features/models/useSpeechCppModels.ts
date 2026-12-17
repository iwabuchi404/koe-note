/**
 * useSpeechCppModels - speech.cpp モデル管理の共有フック（UI-2）
 *
 * SpeechCppModelManager に閉じ込められていた状態（一覧・pull 進捗・完了検知）を
 * 抽出し、かんたん設定と詳細設定が同じライブ状態を共有できるようにする。
 *
 * - `models` / `status` / `error`: 一覧と取得状態
 * - `pulling`: spec（NAME or NAME:TYPE）→ 進捗のライブ Map
 * - `pull(spec)` / `cancelPull(spec)` / `remove(spec)`: 操作
 * - `pullAndSelect(spec, onComplete)`: pull 完了時に選択コールバックを発火
 *   （「ダウンロードして使う」で使用。エラー・中断時は発火しない）
 * - `hasActivePulls`: 設定モーダルの閉じ確認用
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { SpeechCppModelInfo, SpeechCppPullProgressEvent } from '@shared/speechCpp'
import { LoggerFactory, LogCategories } from '@renderer/shared/utils/LoggerFactory'

const logger = LoggerFactory.getLogger(LogCategories.UI_SETTINGS)

export interface SpeechCppPullState {
  percent: number
  speed?: number
}

export interface UseSpeechCppModelsResult {
  models: SpeechCppModelInfo[]
  status: 'loading' | 'ready' | 'unavailable'
  error: string | null
  pulling: Map<string, SpeechCppPullState>
  hasActivePulls: boolean
  reload: () => Promise<void>
  pull: (spec: string) => Promise<void>
  cancelPull: (spec: string) => Promise<void>
  remove: (spec: string) => Promise<void>
  pullAndSelect: (spec: string, onComplete: (spec: string) => void) => Promise<void>
  clearError: () => void
}

export function useSpeechCppModels(enabled = true): UseSpeechCppModelsResult {
  const [models, setModels] = useState<SpeechCppModelInfo[]>([])
  const [status, setStatus] = useState<'loading' | 'ready' | 'unavailable'>('loading')
  const [error, setError] = useState<string | null>(null)
  const [pulling, setPulling] = useState<Map<string, SpeechCppPullState>>(new Map())
  // pull 完了時に発火するコールバック（pullAndSelect 用）
  const pendingSelects = useRef(new Map<string, (spec: string) => void>())

  const loadModels = useCallback(async () => {
    try {
      setModels(await window.electronAPI.speechCppListModels())
      setStatus('ready')
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      // バイナリ未導入は「エラー」ではなく未導入状態として扱う
      if (/SERVER_UNAVAILABLE|バイナリが見つかりません/.test(message)) {
        setStatus('unavailable')
      } else {
        setError(message)
        setStatus('ready')
      }
    }
  }, [])

  useEffect(() => {
    if (!enabled) return
    void loadModels()
  }, [enabled, loadModels])

  // pull 進捗 push の購読
  useEffect(() => {
    if (!enabled) return
    const unsubscribe = window.electronAPI.onSpeechCppPullProgress(
      (event: SpeechCppPullProgressEvent) => {
        if (event.done) {
          setPulling((prev) => {
            const next = new Map(prev)
            next.delete(event.model)
            return next
          })
          const onComplete = pendingSelects.current.get(event.model)
          pendingSelects.current.delete(event.model)
          void loadModels().then(() => {
            // 成功完了（エラー・中断でない）ときだけ選択コールバックを発火
            if (onComplete && !event.error && !event.cancelled) {
              onComplete(event.model)
            }
          })
          if (event.error) {
            setError(event.error)
          }
          return
        }
        setPulling((prev) => {
          const next = new Map(prev)
          next.set(event.model, { percent: event.percent, speed: event.speed })
          return next
        })
      }
    )
    return () => {
      unsubscribe()
      // アンマウント時は選択コールバックを破棄（プロセス自体は継続）
      pendingSelects.current.clear()
    }
  }, [enabled, loadModels])

  const pull = useCallback(async (spec: string) => {
    setError(null)
    setPulling((prev) => new Map(prev).set(spec, { percent: -1 }))
    try {
      await window.electronAPI.speechCppPullModel(spec)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setError(message)
      setPulling((prev) => {
        const next = new Map(prev)
        next.delete(spec)
        return next
      })
      throw err instanceof Error ? err : new Error(message)
    }
  }, [])

  const cancelPull = useCallback(async (spec: string) => {
    try {
      await window.electronAPI.speechCppCancelPull(spec)
    } catch (err) {
      logger.error('speech.cpp pull の中断に失敗しました', err)
    }
  }, [])

  const remove = useCallback(
    async (spec: string) => {
      setError(null)
      try {
        await window.electronAPI.speechCppRemoveModel(spec)
        await loadModels()
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      }
    },
    [loadModels]
  )

  const pullAndSelect = useCallback(
    async (spec: string, onComplete: (spec: string) => void) => {
      pendingSelects.current.set(spec, onComplete)
      try {
        await pull(spec)
      } catch {
        // pull の開始自体に失敗した場合はコールバックを登録だけ残さないよう除去
        pendingSelects.current.delete(spec)
      }
    },
    [pull]
  )

  return {
    models,
    status,
    error,
    pulling,
    hasActivePulls: pulling.size > 0,
    reload: loadModels,
    pull,
    cancelPull,
    remove,
    pullAndSelect,
    clearError: () => setError(null)
  }
}
