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
import type { ConversationSearchHit } from '@shared/conversationSearch'
import { useWorkspace } from '@renderer/features/workspace/WorkspaceContext'
import { useRecordingContext } from '@renderer/features/recording/RecordingContext'

/** 検索ヒットを項目キーで引けるよう kind:key にまとめる */
function hitKey(kind: string, key: string): string {
  return `${kind}:${key}`
}

/** 全文検索の問い合わせ間隔（タイプ中の逐次検索を防ぐ） */
const SEARCH_DEBOUNCE_MS = 250

/**
 * 会話一覧データの読み込みと検索・日付グループ化
 *
 * v2 セッションは sessions:list、旧形式ファイルは file:getList
 * （保存フォルダ直下）から取り、同じ行モデルに揃える。
 * 検索はタイトル一致に加えて sessions:search の全文検索
 * （タイトル・メモ・本文）を併用する。
 */
export function useConversationList(): {
  groups: ConversationDayGroup[]
  query: string
  setQuery: (q: string) => void
  isLoading: boolean
  /** 項目キー（kind:key）→ 全文検索ヒット */
  hitMap: Map<string, ConversationSearchHit[]>
  hitsFor: (item: ConversationListItem) => ConversationSearchHit[]
} {
  const { listRefreshKey } = useWorkspace()
  const { isRecording, recordingFile } = useRecordingContext()
  const [items, setItems] = useState<ConversationListItem[]>([])
  const [query, setQuery] = useState('')
  const [isLoading, setIsLoading] = useState(true)
  const [hitMap, setHitMap] = useState<Map<string, ConversationSearchHit[]>>(new Map())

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
        const liveSessionId = isRecording ? recordingFile?.sessionId ?? null : null
        const rows = [
          ...sessions.map((session) => {
            const item = listItemFromSession(session)
            return liveSessionId !== null && item.key === liveSessionId
              ? { ...item, status: 'recording' as const }
              : item
          }),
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
  }, [listRefreshKey, isRecording, recordingFile?.sessionId])

  // 全文検索（本文・メモ横断）。タイトル一致と合成する
  useEffect(() => {
    const q = query.trim()
    if (q.length === 0) {
      setHitMap(new Map())
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      window.electronAPI
        .searchConversations(q)
        .then((results) => {
          if (cancelled) return
          setHitMap(new Map(results.map((result) => [hitKey(result.kind, result.key), result.hits])))
        })
        .catch(() => {
          if (!cancelled) setHitMap(new Map())
        })
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [query])

  const groups = useMemo(() => {
    const q = query.trim()
    const filtered =
      q.length === 0
        ? items
        : items.filter(
            (item) =>
              filterConversationItems([item], q).length > 0 ||
              hitMap.has(hitKey(item.kind, item.key))
          )
    return groupConversationItemsByDay(filtered)
  }, [items, query, hitMap])

  const hitsFor = useCallback(
    (item: ConversationListItem): ConversationSearchHit[] =>
      hitMap.get(hitKey(item.kind, item.key)) ?? [],
    [hitMap]
  )

  return { groups, query, setQuery, isLoading, hitMap, hitsFor }
}
