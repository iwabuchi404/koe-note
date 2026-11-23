import React, { useState } from 'react'
import {
  formatDurationClock,
  type ConversationListItem,
  type ConversationStatus
} from '@shared/conversationList'
import { useWorkspace } from '@renderer/features/workspace/WorkspaceContext'
import { useConversationList } from './useConversationList'

const STATUS_LABEL: Record<ConversationStatus, { text: string; className: string }> = {
  recording: { text: '● 録音中', className: 'rec' },
  interrupted: { text: '中断', className: 'int' },
  transcribing: { text: '文字起こし中', className: 'tr' }
}

const pad2 = (n: number): string => String(n).padStart(2, '0')

const startTime = (item: ConversationListItem): string => {
  const d = new Date(item.startedAt)
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

/**
 * 左ペイン: 会話一覧
 * v2 セッション＋旧形式ファイルを日付グループで表示する。
 */
const ConversationList: React.FC = () => {
  const { selection, select, refreshConversations } = useWorkspace()
  const { groups, query, setQuery } = useConversationList()
  // リネーム中のセッション（kind:key）。旧形式は meta.title を持たないため対象外
  const [renamingKey, setRenamingKey] = useState<string | null>(null)

  const isSelected = (item: ConversationListItem): boolean =>
    (selection?.kind === 'session' && item.kind === 'session' && selection.sessionId === item.key) ||
    (selection?.kind === 'legacy' && item.kind === 'legacy' && selection.filename === item.key)

  const handleSelect = (item: ConversationListItem): void => {
    select(
      item.kind === 'session'
        ? { kind: 'session', sessionId: item.key }
        : {
            kind: 'legacy',
            filename: item.key,
            filePath: item.filePath ?? item.key,
            transcriptionPath: item.transcriptionPath ?? ''
          }
    )
  }

  // タイトル確定: 空・変更なしは破棄し、成功時は一覧を再読込
  const commitRename = async (item: ConversationListItem, value: string): Promise<void> => {
    setRenamingKey(null)
    const title = value.trim()
    if (!title || title === item.title) return
    try {
      await window.electronAPI.sessionUpdate(item.key, { meta: { title } })
      refreshConversations()
    } catch {
      // 失敗時は一覧をそのまま（次回読込で復元）
    }
  }

  return (
    <>
      <div className="search" data-testid="conversation-search">
        <input
          className="search-input"
          type="search"
          placeholder="タイトルで検索"
          aria-label="タイトルで検索"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <div className="list" data-testid="conversation-list">
        {groups.map((group) => (
          <React.Fragment key={group.label}>
            <div className="day">{group.label}</div>
            {group.items.map((item) => (
              <button
                key={`${item.kind}:${item.key}`}
                type="button"
                className={`sess${isSelected(item) ? ' sel' : ''}`}
                data-testid="conversation-item"
                data-kind={item.kind}
                data-key={item.key}
                onClick={() => handleSelect(item)}
              >
                {item.kind === 'session' && renamingKey === item.key ? (
                  <input
                    className="rename-input"
                    data-testid="rename-input"
                    defaultValue={item.title}
                    autoFocus
                    onFocus={(e) => e.currentTarget.select()}
                    onClick={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => e.stopPropagation()}
                    onMouseDown={(e) => e.stopPropagation()}
                    onBlur={(e) => void commitRename(item, e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void commitRename(item, e.currentTarget.value)
                      if (e.key === 'Escape') setRenamingKey(null)
                    }}
                  />
                ) : (
                  <span
                    className="t"
                    title={item.kind === 'session' ? 'ダブルクリックで名前を変更' : undefined}
                    onDoubleClick={(e) => {
                      if (item.kind !== 'session') return
                      e.stopPropagation()
                      setRenamingKey(item.key)
                    }}
                  >
                    {item.title}
                  </span>
                )}
                <span className="m">
                  {startTime(item)}
                  {item.durationSeconds !== null && (
                    <> · {formatDurationClock(item.durationSeconds)}</>
                  )}
                  {item.status && (
                    <span className={STATUS_LABEL[item.status].className}>
                      {STATUS_LABEL[item.status].text}
                    </span>
                  )}
                </span>
              </button>
            ))}
          </React.Fragment>
        ))}
      </div>
    </>
  )
}

export default ConversationList
