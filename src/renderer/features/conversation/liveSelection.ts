import type { ConversationSelection } from '@renderer/features/workspace/WorkspaceContext'

/**
 * 中央ペインが「録音中のライブビュー」を出すべき状態かどうか
 *
 * 録音はバックグラウンドで進行し、表示は選択状態に従う:
 * - 未選択（null）なら従来どおりライブビュー（開始直後は自動選択されるので稀なフォールバック）
 * - 録音中セッションが選択されているならライブビュー
 * - それ以外（過去の会話）を選んでいるならライブにしない（録音は継続する）
 */
export function isLiveSelection(
  isRecording: boolean,
  selection: ConversationSelection | null,
  recordingSessionId: string | null
): boolean {
  if (!isRecording) return false
  if (!selection) return true
  return (
    selection.kind === 'session' &&
    recordingSessionId !== null &&
    selection.sessionId === recordingSessionId
  )
}
