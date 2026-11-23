import React from 'react'
import { useWorkspace, SOURCE_LABELS } from '@renderer/features/workspace/WorkspaceContext'
import { useStartConversation } from '@renderer/features/workspace/useStartConversation'
import { useRecordingContext } from '@renderer/features/recording/RecordingContext'
import { useActiveConversation } from './ActiveConversationContext'
import PostConversationView from './PostConversationView'
import LiveConversationView from './LiveConversationView'

/**
 * 中央ペイン: 会話
 * 状態は「選択中の会話」と「録音中か」のみで決まる（タブ廃止）。
 * コピー結果のトーストはここで中央上部に出す。
 */
const ConversationPane: React.FC = () => {
  const { selection, sourceChoice } = useWorkspace()
  const startConversation = useStartConversation()
  const { isRecording, isStarting, startError, clearStartError } = useRecordingContext()
  const { data, error, updateSessionMeta, toast } = useActiveConversation()

  let content: React.ReactNode

  // 開始処理中: デバイス取得・エンジン接続に数秒かかるのでローダーを出す
  if (isStarting && !isRecording) {
    content = (
      <div className="main-empty">
        <div className="loader" data-testid="start-loader">
          <span className="spin spin-lg" />
          会話を開始しています…
        </div>
      </div>
    )
  } else if (!selection && !isRecording) {
    // 空状態: 「● 新しい会話」ボタンだけ（説明文は置かない）
    content = (
      <div className="main-empty">
        <button className="newbtn" data-testid="new-conversation-empty" onClick={() => { void startConversation() }}>
          {`● 新しい会話 · ${SOURCE_LABELS[sourceChoice]}`}
        </button>
      </div>
    )
  } else if (isRecording) {
    // 会話中: ライブ本文・音量・案を出す（S5）
    content = <LiveConversationView />
  } else if (error) {
    // 会話後: 読み込み失敗
    content = (
      <div className="main-empty">
        <span className="meta" data-testid="conversation-error">
          {error}
        </span>
      </div>
    )
  } else if (!data) {
    content = <div className="main-empty" />
  } else {
    content = <PostConversationView data={data} updateSessionMeta={updateSessionMeta} />
  }

  return (
    <>
      {!isRecording && startError && (
        <div className="start-error" data-testid="start-error" role="alert">
          <span>{startError}</span>
          <button className="start-error__close" onClick={clearStartError} aria-label="閉じる">
            ✕
          </button>
        </div>
      )}
      {content}
      {toast && (
        <div className="toast" data-testid="toast">
          {toast}
        </div>
      )}
    </>
  )
}

export default ConversationPane
