import React, { useEffect, useState } from 'react'
import { useWorkspace } from '@renderer/features/workspace/WorkspaceContext'
import { useStartConversation } from '@renderer/features/workspace/useStartConversation'
import { useRecordingContext } from '@renderer/features/recording/RecordingContext'
import { useConversationData } from './useConversationData'
import PostConversationView from './PostConversationView'

const formatElapsed = (seconds: number): string => {
  const s = Math.max(0, Math.floor(seconds))
  const mm = Math.floor(s / 60)
  const ss = s % 60
  return `${mm}:${String(ss).padStart(2, '0')}`
}

const formatTitleDate = (date: Date): string =>
  `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`

/**
 * 中央ペイン: 会話
 * 状態は「選択中の会話」と「録音中か」のみで決まる（タブ廃止）。
 * S1 時点では空状態と会話中の最小表示のみ（本文・再生は S4/S5）。
 */
const ConversationPane: React.FC = () => {
  const { selection } = useWorkspace()
  const startConversation = useStartConversation()
  const { isRecording, recordingData, stopRecording } = useRecordingContext()
  const { data, error, updateSessionMeta } = useConversationData(selection)
  const [now, setNow] = useState(() => Date.now())

  // 会話中の経過時間表示
  useEffect(() => {
    if (!isRecording) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [isRecording])

  // 空状態: 「● 新しい会話」ボタンだけ（説明文は置かない）
  if (!selection && !isRecording) {
    return (
      <div className="main-empty">
        <button className="newbtn" data-testid="new-conversation" onClick={() => { void startConversation() }}>
          ● 新しい会話
        </button>
      </div>
    )
  }

  // 会話中: ヘッダーに ● mm:ss + 終了（音量メーター・ライブ本文は S5）
  if (isRecording) {
    const elapsed = (now - recordingData.startTime.getTime()) / 1000
    return (
      <>
        <div className="mhead">
          <div className="trow">
            <span className="title">{formatTitleDate(recordingData.startTime)}</span>
            <span className="sp" />
            <div className="recinfo">
              <span className="recbadge" data-testid="rec-badge">● {formatElapsed(elapsed)}</span>
              <button className="stopbtn" data-testid="stop-recording" onClick={() => { void stopRecording() }}>
                終了
              </button>
            </div>
          </div>
        </div>
        <div className="track"><div className="pos" style={{ width: '100%' }} /></div>
        <div className="body" />
      </>
    )
  }

  // 会話後: 選択中の会話を読み込んで表示
  if (error) {
    return (
      <div className="main-empty">
        <span className="meta" data-testid="conversation-error">
          {error}
        </span>
      </div>
    )
  }
  if (!data) {
    return <div className="main-empty" />
  }
  return <PostConversationView data={data} updateSessionMeta={updateSessionMeta} />
}

export default ConversationPane
