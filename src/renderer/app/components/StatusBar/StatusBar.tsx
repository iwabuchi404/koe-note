import React, { useState } from 'react'
import { useSettings } from '@renderer/features/settings/SettingsContext'
import { useTranscriptionStatus } from '@renderer/features/transcription/useTranscriptionStatus'
import { TRANSCRIPTION_ENGINES } from '@shared/speechCpp'
import SettingsModal from '@renderer/features/settings/SettingsModal'

const HEALTH_LABEL: Record<string, string> = {
  ok: '文字起こし準備OK',
  'server-stopped': 'サーバー停止',
  'model-missing': 'モデル未インストール',
  checking: '確認中…'
}

/**
 * ステータスバー
 * 左: 文字起こしの状態（異常時クリックで設定のモデル管理を開く）・後処理キュー・エラー
 * 右: ⚙ 設定
 */
const StatusBar: React.FC = () => {
  const { settings } = useSettings()
  const engine = settings.transcription.engine ?? TRANSCRIPTION_ENGINES.FASTER_WHISPER
  const activeModel = engine === TRANSCRIPTION_ENGINES.SPEECH_CPP
    ? settings.transcription.speechCppModel
    : settings.transcription.model
  const { health, queue, jobError } = useTranscriptionStatus(engine, activeModel)
  const [isSettingsOpen, setIsSettingsOpen] = useState(false)
  const [settingsTab, setSettingsTab] = useState<'general' | 'models'>('general')
  const abnormal = health === 'server-stopped' || health === 'model-missing'

  const openSettings = (tab: 'general' | 'models') => {
    setSettingsTab(tab)
    setIsSettingsOpen(true)
  }

  return (
    <div className="statusbar" data-testid="statusbar">
      <button
        type="button"
        className="statusbar__status"
        data-testid="transcription-status"
        data-health={health}
        onClick={abnormal ? () => openSettings('models') : undefined}
        title={abnormal ? 'クリックでモデル管理を開く' : undefined}
      >
        <span className="dot">●</span> {HEALTH_LABEL[health]}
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
