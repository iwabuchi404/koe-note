import { useCallback, useEffect, useMemo, useState } from 'react'
import type {
  ConversationDayGroup,
  ConversationListItem
} from '@shared/conversationList'
import {
  filterConversationItems,
  groupConversationItemsByDay,
  listItemFromLegacyFile,
  listItemFromSession
} from '@shared/conversationList'
import { useWorkspace } from '@renderer/features/workspace/WorkspaceContext'

/**
 * 会話一覧データの読み込みと検索・日付グループ化
 *
 * v2 セッションは sessions:list、旧形式ファイルは file:getList
 * （保存フォルダ直下）から取り、同じ行モデルに揃える。
 */
export function useConversationList(): {
  groups: ConversationDayGroup[]
  query: string
  setQuery: (q: string) => void
  isLoading: boolean
} {
  const { listRefreshKey } = useWorkspace()
  const [items, setItems] = useState<ConversationListItem[]>([])
  const [query, setQuery] = useState('')
  const [isLoading, setIsLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    const load = async (): Promise<void> => {
      try {
        const settings = await window.electronAPI.loadSettings()
        const saveFolder = settings.saveFolder ?? ''
        const [sessions, files] = await Promise.all([
          window.electronAPI.sessionList(),
          saveFolder ? window.electronAPI.getFileList(saveFolder) : Promise.resolve([])
        ])
        if (cancelled) return
        const rows = [
          ...sessions.map(listItemFromSession),
          ...files
            .map(listItemFromLegacyFile)
            .filter((item): item is ConversationListItem => item !== null)
        ]
        rows.sort((a, b) => b.startedAt - a.startedAt)
        setItems(rows)
      } catch {
        if (!cancelled) setItems([])
      } finally {
        if (!cancelled) setIsLoading(false)
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [listRefreshKey])

  const groups = useMemo(
    () => groupConversationItemsByDay(filterConversationItems(items, query)),
    [items, query]
  )

  return { groups, query, setQuery, isLoading }
}
