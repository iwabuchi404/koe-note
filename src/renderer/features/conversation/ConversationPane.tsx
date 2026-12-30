import React, { useCallback, useEffect, useState } from 'react'
import { useWorkspace, SOURCE_LABELS, SourceChoice } from '@renderer/features/workspace/WorkspaceContext'
import { filterSelectableAudioInputs } from '@renderer/shared/utils/audioDevices'
import { LoggerFactory, LogCategories } from '@renderer/shared/utils/LoggerFactory'

const logger = LoggerFactory.getLogger(LogCategories.APP)
import { useStartConversation } from '@renderer/features/workspace/useStartConversation'
import { useRecordingContext } from '@renderer/features/recording/RecordingContext'
import { useActiveConversation } from './ActiveConversationContext'
import PostConversationView from './PostConversationView'
import { isLiveSelection } from './liveSelection'
import LiveConversationView from './LiveConversationView'

/**
 * 中央ペイン: 会話
 * 状態は「選択中の会話」と「録音中か」のみで決まる（タブ廃止）。
 * コピー結果のトーストはここで中央上部に出す。
 */
const ConversationPane: React.FC = () => {
  const { selection, sourceChoice } = useWorkspace()
  const startConversation = useStartConversation()
  const { isRecording, isStarting, phase, startError, startErrorKind, clearStartError, recordingFile } = useRecordingContext()
  const { data, error, updateSessionMeta, toast } = useActiveConversation()

  // 録音はバックグラウンド進行: ライブビューを出すのは録音中セッションの選択中だけ。
  // 過去の会話を選んでいる間はそちらを開ける（録音は継続する）
  const live = isLiveSelection(isRecording, selection, recordingFile?.sessionId ?? null)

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
  } else if (live) {
    // 会話中: ライブ本文・音量（S5）
    content = <LiveConversationView />
  } else if (!selection) {
    content = (
      <div className="main-empty">
        <EmptyStartArea
          sourceChoice={sourceChoice}
          isStarting={isStarting}
          startDisabled={phase !== 'idle'}
          onStart={() => { void startConversation() }}
        />
      </div>
    )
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
          {startErrorKind === 'micPermission' && (
            <button
              className="start-error__action"
              onClick={() => {
                void window.electronAPI.openMicrophoneSettings()
              }}
            >
              マイクの設定を開く
            </button>
          )}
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

interface EmptyStartAreaProps {
  sourceChoice: SourceChoice
  isStarting: boolean
  startDisabled: boolean
  onStart: () => void
}

/**
 * 空状態の開始エリア（UP-3）
 * 音源選択・マイク選択・開始ボタンを中央に集約し、
 * 未選択時はタイトルバーに開始ボタンを出さない分ここが唯一の導線になる。
 */
const EmptyStartArea: React.FC<EmptyStartAreaProps> = ({ sourceChoice, isStarting, startDisabled, onStart }) => {
  const { setSourceChoice, micDeviceId, setMicDeviceId } = useWorkspace()
  const [micDevices, setMicDevices] = useState<MediaDeviceInfo[]>([])

  useEffect(() => {
    let cancelled = false
    const load = async (): Promise<void> => {
      try {
        if (!navigator.mediaDevices?.enumerateDevices) return
        const devices = await navigator.mediaDevices.enumerateDevices()
        if (!cancelled) setMicDevices(filterSelectableAudioInputs(devices))
      } catch (error) {
        logger.error('マイクデバイス列挙エラー:', error)
      }
    }
    void load()
    return () => { cancelled = true }
  }, [])

  const SOURCE_ITEMS: Array<{ value: SourceChoice; label: string }> = [
    { value: 'microphone', label: SOURCE_LABELS.microphone },
    { value: 'desktop', label: SOURCE_LABELS.desktop },
    { value: 'both', label: SOURCE_LABELS.both }
  ]

  // デスクトップ音のみのときマイク選択は意味を持たないので無効化
  const micDisabled = sourceChoice === 'desktop'

  return (
    <div className="empty-start">
      <div className="empty-sources" role="radiogroup" aria-label="音源">
        {SOURCE_ITEMS.map((item) => (
          <button
            key={item.value}
            type="button"
            className={`empty-source${sourceChoice === item.value ? ' sel' : ''}`}
            role="radio"
            aria-checked={sourceChoice === item.value}
            data-testid={`empty-source-${item.value}`}
            onClick={() => setSourceChoice(item.value)}
          >
            {item.label}
          </button>
        ))}
      </div>
      <select
        className="empty-mic-select"
        data-testid="empty-mic-select"
        disabled={micDisabled}
        value={micDeviceId ?? 'default'}
        onChange={(e) => setMicDeviceId(e.target.value === 'default' ? null : e.target.value)}
        title={micDisabled ? 'デスクトップ音のみのときはマイクを使いません' : undefined}
      >
        <option value="default">既定のマイク</option>
        {micDevices.map((d) => (
          <option key={d.deviceId} value={d.deviceId}>
            {d.label || 'マイク'}
          </option>
        ))}
      </select>
      <button
        className="newbtn newbtn-solo"
        data-testid="new-conversation-empty"
        disabled={startDisabled}
        title={startDisabled && !isStarting ? '録音の停止・保存処理が完了するまで開始できません' : undefined}
        onClick={onStart}
      >
        {isStarting ? (
          <>
            <span className="spin" /> 開始中…
          </>
        ) : (
          '● 新しい会話を開始'
        )}
      </button>
      <div className="empty-hint">音声ファイルを左の一覧へドロップして取り込むこともできます</div>
    </div>
  )
}

export default ConversationPane
