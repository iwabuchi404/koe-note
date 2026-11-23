import React from 'react'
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
  const { selection, select } = useWorkspace()
  const { groups, query, setQuery } = useConversationList()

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

  return (
    <>
      <div className="search" data-testid="conversation-search">
        <input
          className="search-input"
          type="search"
          placeholder="会話を検索"
          aria-label="会話を検索"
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
                <span className="t">{item.title}</span>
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
