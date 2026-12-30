import React, { useEffect, useRef, useState } from 'react'
import { useSettings } from '@renderer/features/settings/SettingsContext'
import { useTranscriptionStatus } from '@renderer/features/transcription/useTranscriptionStatus'
import { useRecordingContext } from '@renderer/features/recording/RecordingContext'
import { DEFAULT_TRANSCRIPTION_ENGINE, TRANSCRIPTION_ENGINES, transcriptionEngineLabel } from '@shared/speechCpp'
import { useSettingsModal } from '@renderer/features/settings/SettingsModalContext'

const HEALTH_LABEL: Record<string, string> = {
  ok: '文字起こし準備OK',
  'server-stopped': 'サーバー停止',
  'model-missing': 'モデル未インストール',
  checking: '確認中…'
}

/**
 * ステータスバー
 * 左: 録音状態（録音中・開始中）または文字起こしの状態
 *   （異常時クリックで設定のモデル管理を開く）・後処理キュー・エラー・エンジン/モデル
 * 右: ⚙ 設定
 */
const StatusBar: React.FC = () => {
  const { settings } = useSettings()
  const engine = settings.transcription.engine ?? DEFAULT_TRANSCRIPTION_ENGINE
  const activeModel = settings.transcription.speechCppModel
  const { health, queue, diarizeQueue, jobError } = useTranscriptionStatus(engine, activeModel)
  const { isRecording, isStarting, saveHealth } = useRecordingContext()
  const { openSettings } = useSettingsModal()
  // UP-6: エラー詳細ポップオーバー（クリックで開閉・外クリックで閉じる）
  const [errorDetailOpen, setErrorDetailOpen] = useState(false)
  const errorWrapRef = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    if (!errorDetailOpen) return
    const onMouseDown = (e: MouseEvent): void => {
      if (errorWrapRef.current && !errorWrapRef.current.contains(e.target as Node)) {
        setErrorDetailOpen(false)
      }
    }
    document.addEventListener('mousedown', onMouseDown)
    return () => document.removeEventListener('mousedown', onMouseDown)
  }, [errorDetailOpen])

  // エラーが消えたらポップオーバーも閉じる
  useEffect(() => {
    if (!jobError) setErrorDetailOpen(false)
  }, [jobError])
  const abnormal = health === 'server-stopped' || health === 'model-missing'

  // 録音状態を優先して出す（停止・異常より「いま何が起きているか」が正しい状態）
  const statusText = isRecording
    ? '録音中'
    : isStarting
      ? '録音を開始しています…'
      : HEALTH_LABEL[health]
  const statusHealth = isRecording || isStarting ? 'recording' : health

  return (
    <div className="statusbar" data-testid="statusbar">
      <button
        type="button"
        className="statusbar__status"
        data-testid="transcription-status"
        data-health={statusHealth}
        onClick={abnormal && !isRecording && !isStarting ? () => openSettings('models') : undefined}
        title={abnormal && !isRecording && !isStarting ? 'クリックでモデル管理を開く' : undefined}
      >
        <span className="dot">●</span> {statusText}
      </button>
      <button
        type="button"
        className="statusbar__engine"
        data-testid="statusbar-engine"
        disabled={isRecording || isStarting}
        onClick={() => openSettings('models')}
        title={isRecording || isStarting ? undefined : 'クリックでモデル設定を開く'}
      >
        {transcriptionEngineLabel(engine)} · {activeModel}
      </button>
      {/* 音声保存の障害はトーストで消さず、保存状態が戻るまで表示し続ける（A8）。
          別の会話を表示していてもここで把握できる */}
      {saveHealth !== 'ok' && (
        <span
          className="statusbar__savehealth"
          data-testid="statusbar-savehealth"
          data-health={saveHealth}
          role="status"
        >
          {saveHealth === 'retrying'
            ? '音声の保存を再試行しています（データは保持されています）'
            : '音声の保存に問題があります。保存先の空き容量とアクセス可否を確認してください'}
        </span>
      )}
      {queue && (
        <span className="statusbar__queue" data-testid="transcription-queue">
          文字起こし中 {queue.current}/{queue.total}
        </span>
      )}
      {diarizeQueue && (
        <span className="statusbar__queue" data-testid="diarize-queue">
          話者分離中 {diarizeQueue.current}/{diarizeQueue.total}
        </span>
      )}
      {jobError && (
        <span className="statusbar__errorwrap" ref={errorWrapRef}>
          <button
            type="button"
            className="statusbar__error"
            data-testid="statusbar-error"
            title={jobError}
            onClick={() => setErrorDetailOpen((v) => !v)}
          >
            {jobError}
          </button>
          {errorDetailOpen && (
            <div className="statusbar__error-detail" data-testid="statusbar-error-detail" role="status">
              {jobError}
            </div>
          )}
        </span>
      )}
      <span className="sp" />
      <button
        className="statusbar__settings"
        data-testid="open-settings"
        onClick={() => openSettings('general')}
      >
        ⚙ 設定
      </button>
    </div>
  )
}

export default StatusBar
