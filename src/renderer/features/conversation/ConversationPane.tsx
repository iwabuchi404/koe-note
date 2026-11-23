import React from 'react'
import { useWorkspace } from '@renderer/features/workspace/WorkspaceContext'
import { useStartConversation } from '@renderer/features/workspace/useStartConversation'
import { useRecordingContext } from '@renderer/features/recording/RecordingContext'
import { useConversationData } from './useConversationData'
import PostConversationView from './PostConversationView'
import LiveConversationView from './LiveConversationView'

/**
 * 中央ペイン: 会話
 * 状態は「選択中の会話」と「録音中か」のみで決まる（タブ廃止）。
 */
const ConversationPane: React.FC = () => {
  const { selection } = useWorkspace()
  const startConversation = useStartConversation()
  const { isRecording } = useRecordingContext()
  const { data, error, updateSessionMeta } = useConversationData(selection)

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

  // 会話中: ライブ本文・音量・案を出す（S5）
  if (isRecording) {
    return <LiveConversationView />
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
