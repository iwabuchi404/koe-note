import React, { useEffect, useRef, useState } from 'react'
import { useSettings } from '@renderer/features/settings/SettingsContext'
import { useTranscriptionStatus } from '@renderer/features/transcription/useTranscriptionStatus'
import { useRecordingContext } from '@renderer/features/recording/RecordingContext'
import { DEFAULT_TRANSCRIPTION_ENGINE, TRANSCRIPTION_ENGINES, transcriptionEngineLabel } from '@shared/speechCpp'
import { useSettingsModal } from '@renderer/features/settings/SettingsModalContext'
import { formatPendingSaveSize } from '@renderer/features/recording/services/saveRetryPolicy'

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
  const {
    isRecording,
    isStarting,
    phase,
    stopRecording,
    saveHealth,
    transcriptSaveFailures,
    pendingSaveCount,
    pendingSaveBytes,
    saveRecoveredAtMs,
    retrySave,
    discardUnsavedRecording
  } = useRecordingContext()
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

  // 録音状態を優先して出す（停止・異常より「いま何が起きているか」が正しい状態）。
  // 停止中・保存中は録音中と区別する（1b-1）
  const statusText =
    phase !== 'idle'
      ? phase === 'starting'
        ? '録音を開始しています…'
        : phase === 'stopping'
          ? '録音を停止しています…'
          : phase === 'finalizing'
            ? '音声を保存しています…'
            : '録音中'
      : HEALTH_LABEL[health]
  const statusHealth = phase !== 'idle' ? 'recording' : health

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
      {phase !== 'idle' && (
        <button
          type="button"
          className="statusbar__saveaction"
          data-testid="statusbar-stop-recording"
          disabled={phase === 'stopping' || phase === 'finalizing'}
          title={
            phase === 'stopping' || phase === 'finalizing'
              ? '停止処理が進行中です'
              : '現在の録音を停止します'
          }
          onClick={() => { void stopRecording() }}
        >
          録音を停止
        </button>
      )}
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
          別の会話を表示していてもここで把握できる。
          未保存の残量・回復操作もここに集約する */}
      {saveHealth !== 'ok' && (
        <span
          className="statusbar__savehealth"
          data-testid="statusbar-savehealth"
          data-health={saveHealth}
          role="status"
        >
          {saveHealth === 'retrying' &&
            `音声の保存を再試行しています（未保存 ${pendingSaveCount}件・${formatPendingSaveSize(pendingSaveBytes)}）`}
          {saveHealth === 'manualRetrying' && '保存を再試行しています…'}
          {saveHealth === 'actionRequired' && (
            <>
              音声の保存に問題があります（未保存 {pendingSaveCount}件・
              {formatPendingSaveSize(pendingSaveBytes)}）。保存先を確認してください
              <button
                type="button"
                className="statusbar__saveaction"
                data-testid="statusbar-save-retry"
                onClick={() => retrySave()}
              >
                再試行
              </button>
              <button
                type="button"
                className="statusbar__saveaction statusbar__saveaction--danger"
                data-testid="statusbar-save-discard"
                onClick={() => {
                  if (
                    window.confirm(
                      `保存できていない音声 ${pendingSaveCount}件（${formatPendingSaveSize(pendingSaveBytes)}）を破棄しますか？
` +
                        'この操作は取り消せません。保存済みの部分はセッションとして残ります。'
                    )
                  ) {
                    void discardUnsavedRecording()
                  }
                }}
              >
                破棄
              </button>
            </>
          )}
        </span>
      )}
      {/* 回復完了も利用者が区別できる状態。短時間だけ表示して消えるが、
          失敗表示そのものではないのでトースト的な消失は許容する */}
      {saveHealth === 'ok' && saveRecoveredAtMs !== null && Date.now() - saveRecoveredAtMs < 10000 && (
        <span className="statusbar__savehealth" data-testid="statusbar-saverecovered" data-health="recovered" role="status">
          音声の保存が回復しました
        </span>
      )}
      {/* 修正5: transcript 保存の失敗は音声保存とは独立して表示する。
          録音停止後も残り、対象セッションと音源を識別できる。
          音声原本が保存済みであることを明示し、回復操作を案内する。
          再文字起こしの完了で該当音源から順に解除される */}
      {transcriptSaveFailures.map((failure) => (
        <span
          key={failure.sessionId}
          className="statusbar__savehealth"
          data-testid={`statusbar-transcript-failure-${failure.sessionId}`}
          data-health="transcript-failed"
          role="status"
        >
          音声は保存されています。文字起こし結果の一部を保存できませんでした
          （{failure.sessionId}: {failure.sourceIds.join(', ')}）。
          会話メニューから再文字起こしできます
        </span>
      ))}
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
