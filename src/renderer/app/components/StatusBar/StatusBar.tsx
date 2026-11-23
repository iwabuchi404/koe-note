import React, { useState } from 'react'
import { useRecordingContext } from '@renderer/features/recording/RecordingContext'
import SettingsModal from '@renderer/features/settings/SettingsModal'

/**
 * ステータスバー
 * 左: 文字起こしの状態・処理キュー・エラー（S8 で実装）
 * 右: ⚙ 設定
 */
const StatusBar: React.FC = () => {
  const { recordingData } = useRecordingContext()
  const [isSettingsOpen, setIsSettingsOpen] = useState(false)
  const lastError = recordingData.errors[recordingData.errors.length - 1]

  return (
    <div className="statusbar" data-testid="statusbar">
      <span className="statusbar__status" />
      {lastError && (
        <span className="statusbar__error" title={lastError.message}>
          {lastError.message}
        </span>
      )}
      <span className="sp" />
      <button className="statusbar__settings" data-testid="open-settings" onClick={() => setIsSettingsOpen(true)}>
        ⚙ 設定
      </button>
      {isSettingsOpen && (
        <SettingsModal isOpen={isSettingsOpen} onClose={() => setIsSettingsOpen(false)} />
      )}
    </div>
  )
}

export default StatusBar
