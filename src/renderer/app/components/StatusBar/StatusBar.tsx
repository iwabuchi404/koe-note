import React, { useState } from 'react'
import { useSettings } from '@renderer/features/settings/SettingsContext'
import { useTranscriptionStatus } from '@renderer/features/transcription/useTranscriptionStatus'
import { useRecordingContext } from '@renderer/features/recording/RecordingContext'
import { DEFAULT_TRANSCRIPTION_ENGINE, TRANSCRIPTION_ENGINES, TRANSCRIPTION_ENGINE_LABELS } from '@shared/speechCpp'
import SettingsModal from '@renderer/features/settings/SettingsModal'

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
  const activeModel = engine === TRANSCRIPTION_ENGINES.SPEECH_CPP
    ? settings.transcription.speechCppModel
    : settings.transcription.model
  const { health, queue, jobError } = useTranscriptionStatus(engine, activeModel)
  const { isRecording, isStarting } = useRecordingContext()
  const [isSettingsOpen, setIsSettingsOpen] = useState(false)
  const [settingsTab, setSettingsTab] = useState<'general' | 'models'>('general')
  const abnormal = health === 'server-stopped' || health === 'model-missing'

  const openSettings = (tab: 'general' | 'models') => {
    setSettingsTab(tab)
    setIsSettingsOpen(true)
  }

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
        onClick={!isRecording && !isStarting ? () => openSettings('models') : undefined}
        title={!isRecording && !isStarting ? 'クリックでモデル設定を開く' : undefined}
      >
        {TRANSCRIPTION_ENGINE_LABELS[engine]} · {activeModel}
      </button>
      {queue && (
        <span className="statusbar__queue" data-testid="transcription-queue">
          文字起こし中 {queue.current}/{queue.total}
        </span>
      )}
      {jobError && (
        <span className="statusbar__error" data-testid="statusbar-error" title={jobError}>
          {jobError}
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
      {isSettingsOpen && (
        <SettingsModal
          isOpen={isSettingsOpen}
          onClose={() => setIsSettingsOpen(false)}
          initialTab={settingsTab}
        />
      )}
    </div>
  )
}

export default StatusBar
