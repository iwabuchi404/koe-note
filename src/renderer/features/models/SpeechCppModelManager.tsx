/**
 * speech.cpp モデル管理セクション
 *
 * whisper 系の ModelManager とは別系統 — speech.cpp のモデルは
 * `speech` CLI が取得・検証・保持するため、ここは CLI 経由の
 * 一覧（recognition タスク）＋ pull / rm の薄い UI に徹する。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react'
import type { SpeechCppModelInfo, SpeechCppPullProgressEvent } from '@shared/speechCpp'
import { TRANSCRIPTION_LANGUAGES } from '@shared/languages'
import { LoggerFactory, LogCategories } from '@renderer/shared/utils/LoggerFactory'
import './ModelDownloader.css'

const logger = LoggerFactory.getLogger(LogCategories.UI_SETTINGS)

interface PullState {
  percent: number
  speed?: number
}

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 MB'
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`
  return `${Math.round(bytes / 1024 ** 2)} MB`
}

const LANGUAGE_SHORT_LABELS: Readonly<Record<string, string>> = Object.fromEntries(
  TRANSCRIPTION_LANGUAGES.map(({ code, label }) => [code, label.split('（')[0]])
)

function formatLanguageBadge(languages: string[]): string | null {
  const list = languages.filter((code) => code && code !== 'any')
  if (list.length === 0) return null
  if (list.length >= 2) return `多言語（${list.length}言語）`
  return LANGUAGE_SHORT_LABELS[list[0]] ?? list[0]
}

export const SpeechCppModelManager: React.FC = () => {
  const [models, setModels] = useState<SpeechCppModelInfo[]>([])
  const [status, setStatus] = useState<'loading' | 'ready' | 'unavailable'>('loading')
  const [error, setError] = useState<string | null>(null)
  const [pulling, setPulling] = useState<Map<string, PullState>>(new Map())
  // 削除のインライン確認対象モデル
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null)
  // pull の完了を待っている model → resolve（画面閉塞なしに他操作を許す）
  const pendingPulls = useRef(new Map<string, { resolve: () => void; reject: (e: Error) => void }>())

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
    void loadModels()
  }, [loadModels])

  // pull 進捗 push の購読
  useEffect(() => {
    const unsubscribe = window.electronAPI.onSpeechCppPullProgress(
      (event: SpeechCppPullProgressEvent) => {
        if (event.done) {
          setPulling((prev) => {
            const next = new Map(prev)
            next.delete(event.model)
            return next
          })
          const pending = pendingPulls.current.get(event.model)
          pendingPulls.current.delete(event.model)
          if (event.error) {
            pending?.reject(new Error(event.error))
          } else {
            pending?.resolve()
          }
          void loadModels()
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
      // アンマウント時に pending な pull は中断扱いにする（プロセス自体は継続）
      pendingPulls.current.forEach(({ resolve }) => resolve())
      pendingPulls.current.clear()
    }
  }, [loadModels])

  const handlePull = async (model: string) => {
    setError(null)
    setPulling((prev) => new Map(prev).set(model, { percent: -1 }))
    try {
      await window.electronAPI.speechCppPullModel(model)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setError(message)
      setPulling((prev) => {
        const next = new Map(prev)
        next.delete(model)
        return next
      })
    }
  }

  const handleCancel = async (model: string) => {
    try {
      await window.electronAPI.speechCppCancelPull(model)
    } catch (err) {
      logger.error('speech.cpp pull の中断に失敗しました', err)
    }
  }

  const handleRemove = async (model: string) => {
    setError(null)
    setConfirmRemove(null)
    try {
      await window.electronAPI.speechCppRemoveModel(model)
      await loadModels()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  if (status === 'loading') {
    return <div className="model-downloader"><div className="loading">speech.cpp モデルを確認中...</div></div>
  }

  if (status === 'unavailable') {
    return (
      <div className="model-downloader">
        <h3>speech.cpp モデル</h3>
        <p className="model-description">
          speech.cpp バイナリが見つかりません。`speech-bin/` への配置か SPEECH_CPP_PATH
          環境変数の設定が必要です。
        </p>
      </div>
    )
  }

  return (
    <div className="model-downloader">
      <h3>speech.cpp モデル</h3>

      {error && (
        <div className="error-message">
          {error}
          <button onClick={() => setError(null)}>×</button>
        </div>
      )}

      <div className="models-list">
        {models.map((model) => {
          const pull = pulling.get(model.name)
          const isPulling = pull !== undefined
          const languageBadge = formatLanguageBadge(model.languages)
          return (
            <div key={model.name} className="model-item">
              <div className="model-info">
                <h4>{model.label}</h4>
                <div className="model-details">
                  <span className="model-size">サイズ: {formatBytes(model.sizeBytes)}</span>
                  {model.type && <span className="model-version">{model.type}</span>}
                  {languageBadge && <span className="model-license">{languageBadge}</span>}
                  {model.nonCommercial && <span className="model-license">非商用のみ</span>}
                </div>
              </div>

              <div className="model-actions">
                {model.fetched ? (
                  <div className="installed-status">
                    <span className="status-badge installed">✓ 導入済み</span>
                    {confirmRemove === model.name ? (
                      <div className="remove-confirm">
                        <span>削除しますか？</span>
                        <button
                          className="btn btn-secondary"
                          onClick={() => setConfirmRemove(null)}
                        >
                          キャンセル
                        </button>
                        <button
                          className="btn btn-danger"
                          onClick={() => void handleRemove(model.name)}
                        >
                          削除
                        </button>
                      </div>
                    ) : (
                      <button
                        className="btn btn-danger"
                        onClick={() => setConfirmRemove(model.name)}
                      >
                        削除
                      </button>
                    )}
                  </div>
                ) : isPulling ? (
                  <div className="downloading-status">
                    <div className="progress-info">
                      <div className="progress-bar">
                        <div
                          className="progress-fill"
                          style={{ width: `${Math.max(pull.percent, 0)}%` }}
                        />
                      </div>
                      <div className="progress-details">
                        <span>{pull.percent >= 0 ? `${Math.round(pull.percent)}%` : '取得中...'}</span>
                        {pull.speed !== undefined && <span>{formatBytes(pull.speed)}/s</span>}
                      </div>
                    </div>
                    <button
                      className="btn btn-secondary"
                      onClick={() => void handleCancel(model.name)}
                    >
                      キャンセル
                    </button>
                  </div>
                ) : (
                  <button
                    className="btn btn-primary"
                    onClick={() => void handlePull(model.name)}
                  >
                    ダウンロード
                  </button>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
