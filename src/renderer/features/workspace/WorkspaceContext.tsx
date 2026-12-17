import React, { createContext, useCallback, useContext, useState, ReactNode } from 'react'
import type { ConversationFocus } from '@shared/conversationSearch'

/**
 * 選択中の会話（v2 セッション or 旧形式ファイル）
 */
export type ConversationSelection =
  | { kind: 'session'; sessionId: string }
  | { kind: 'legacy'; filename: string; filePath: string; transcriptionPath: string }

/** 「新しい会話」▾ の音源選択（両方 = separate 録音） */
export type SourceChoice = 'microphone' | 'desktop' | 'both'

/** 音源選択の表示ラベル（開始ボタン・▾ メニューで共通） */
export const SOURCE_LABELS: Record<SourceChoice, string> = {
  microphone: 'マイク',
  desktop: 'PC 音声',
  both: '両方'
}

const SOURCE_CHOICE_KEY = 'koeNote_sourceChoice'
const MIC_DEVICE_KEY = 'koeNote_micDeviceId'

const readSourceChoice = (): SourceChoice => {
  const value = window.localStorage.getItem(SOURCE_CHOICE_KEY)
  return value === 'desktop' || value === 'both' ? value : 'microphone'
}

const readMicDeviceId = (): string | null => {
  const value = window.localStorage.getItem(MIC_DEVICE_KEY)
  return value ? value : null
}

interface WorkspaceContextType {
  /** 選択中の会話（未選択 = null。空状態を表示する） */
  selection: ConversationSelection | null
  select: (selection: ConversationSelection | null) => void
  /** 検索ヒットからの行ジャンプ先。ビューが消費したら clearFocus する */
  pendingFocus: ConversationFocus | null
  /** select の後に呼ぶ。次に開く会話のどの行に飛ぶかを保持する */
  focusConversation: (focus: ConversationFocus) => void
  clearFocus: () => void
  /** ▾ で選んだ今回の音源 */
  sourceChoice: SourceChoice
  setSourceChoice: (choice: SourceChoice) => void
  /** ▾ で選んだマイクデバイス（null = 設定の既定値を使う） */
  micDeviceId: string | null
  setMicDeviceId: (deviceId: string | null) => void
  /** 会話一覧の再読込トリガー（録音開始・終了・メタ更新で bump する） */
  listRefreshKey: number
  refreshConversations: () => void
}

const WorkspaceContext = createContext<WorkspaceContextType | null>(null)

export const WorkspaceProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [selection, setSelection] = useState<ConversationSelection | null>(null)
  const [pendingFocus, setPendingFocus] = useState<ConversationFocus | null>(null)
  // 音源・マイク選択は再起動しても残す（録り逃し防止）
  const [sourceChoice, setSourceChoiceState] = useState<SourceChoice>(readSourceChoice)
  const [micDeviceId, setMicDeviceIdState] = useState<string | null>(readMicDeviceId)
  const [listRefreshKey, setListRefreshKey] = useState(0)

  const select = useCallback((next: ConversationSelection | null) => {
    setSelection(next)
    // フォーカスは行ジャンプ専用。通常選択では残さない
    setPendingFocus(null)
  }, [])

  const focusConversation = useCallback((focus: ConversationFocus) => {
    setPendingFocus(focus)
  }, [])

  const clearFocus = useCallback(() => {
    setPendingFocus(null)
  }, [])

  const setSourceChoice = useCallback((choice: SourceChoice) => {
    window.localStorage.setItem(SOURCE_CHOICE_KEY, choice)
    setSourceChoiceState(choice)
  }, [])

  const setMicDeviceId = useCallback((deviceId: string | null) => {
    if (deviceId) {
      window.localStorage.setItem(MIC_DEVICE_KEY, deviceId)
    } else {
      window.localStorage.removeItem(MIC_DEVICE_KEY)
    }
    setMicDeviceIdState(deviceId)
  }, [])

  const refreshConversations = useCallback(() => {
    setListRefreshKey((key) => key + 1)
  }, [])

  return (
    <WorkspaceContext.Provider
      value={{
        selection,
        select,
        pendingFocus,
        focusConversation,
        clearFocus,
        sourceChoice,
        setSourceChoice,
        micDeviceId,
        setMicDeviceId,
        listRefreshKey,
        refreshConversations
      }}
    >
      {children}
    </WorkspaceContext.Provider>
  )
}

export const useWorkspace = (): WorkspaceContextType => {
  const context = useContext(WorkspaceContext)
  if (!context) {
    throw new Error('useWorkspace must be used within a WorkspaceProvider')
  }
  return context
}
