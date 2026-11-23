import React, { createContext, useCallback, useContext, useState, ReactNode } from 'react'

/**
 * 選択中の会話（v2 セッション or 旧形式ファイル）
 */
export type ConversationSelection =
  | { kind: 'session'; sessionId: string }
  | { kind: 'legacy'; filename: string; filePath: string; transcriptionPath: string }

/** 「新しい会話」▾ の音源選択（両方 = separate 録音） */
export type SourceChoice = 'microphone' | 'desktop' | 'both'

interface WorkspaceContextType {
  /** 選択中の会話（未選択 = null。空状態を表示する） */
  selection: ConversationSelection | null
  select: (selection: ConversationSelection | null) => void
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
  const [sourceChoice, setSourceChoice] = useState<SourceChoice>('microphone')
  const [micDeviceId, setMicDeviceId] = useState<string | null>(null)
  const [listRefreshKey, setListRefreshKey] = useState(0)

  const select = useCallback((next: ConversationSelection | null) => {
    setSelection(next)
  }, [])

  const refreshConversations = useCallback(() => {
    setListRefreshKey((key) => key + 1)
  }, [])

  return (
    <WorkspaceContext.Provider
      value={{
        selection,
        select,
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
