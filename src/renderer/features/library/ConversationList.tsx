import React, { useState } from 'react'
import {
  formatDurationClock,
  type ConversationListItem,
  type ConversationStatus
} from '@shared/conversationList'
import type { ConversationSearchHit } from '@shared/conversationSearch'
import { useWorkspace } from '@renderer/features/workspace/WorkspaceContext'
import PortalMenu from '@renderer/shared/PortalMenu'
import { IconEllipsis } from '@renderer/shared/icons'
import { useConversationList } from './useConversationList'
import { useRecordingContext } from '@renderer/features/recording/RecordingContext'
import { useAudioImportContext } from './AudioImportContext'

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
  const { selection, select, focusConversation, refreshConversations } = useWorkspace()
  const { groups, query, setQuery, hitsFor } = useConversationList()
  // 外部音声ファイルの D&D 取り込み（MT-4）
  const { status: importStatus, importFiles } = useAudioImportContext()
  // 使用中セッションの削除は main 側でも拒否されるが、利用者が事前に
  // 分かるようボタン自体を無効化する（1b-2）
  const { protectedSessionId } = useRecordingContext()
  const [dragging, setDragging] = useState(false)
  // リネーム中のセッション（kind:key）。旧形式は meta.title を持たないため対象外
  const [renamingKey, setRenamingKey] = useState<string | null>(null)
  // 行メニュー開閉（'kind:key' で一意化）とアンカー要素・削除確認状態。
  // メニューはポータル描画（PortalMenu）でスクロール領域のクリップを回避する
  const [menu, setMenu] = useState<{ key: string; anchor: HTMLElement } | null>(null)
  const [confirmingDelete, setConfirmingDelete] = useState(false)

  // 外クリック・Escape・スクロールでのクローズは PortalMenu 側が担う
  const closeMenu = (): void => {
    setMenu(null)
    setConfirmingDelete(false)
  }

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

  // ファイルの場所を開く: セッションは sessions/<id>、旧形式は音声ファイル
  const revealItem = async (item: ConversationListItem): Promise<void> => {
    closeMenu()
    try {
      await window.electronAPI.revealPath(
        item.kind === 'session' ? `sessions/${item.key}` : (item.filePath ?? item.key)
      )
    } catch {
      // 見つからない場合は何もしない
    }
  }

  // 検索ヒットをクリック: 会話を選択し、本文ヒットならその行へジャンプ
  const jumpToHit = (item: ConversationListItem, hit: ConversationSearchHit): void => {
    handleSelect(item)
    if (hit.where === 'body' && hit.start !== undefined) {
      focusConversation({
        kind: item.kind,
        key: item.key,
        transcriptId: hit.transcriptId ?? null,
        start: hit.start
      })
    }
  }

  // 削除: 選択中の行を消した場合は選択も解除する
  const deleteItem = async (item: ConversationListItem): Promise<void> => {
    closeMenu()
    // 処理入口でも保護する（表示の無効化だけに依存しない: A2）
    if (item.kind === 'session' && item.key === protectedSessionId) {
      return
    }
    try {
      if (item.kind === 'session') {
        await window.electronAPI.sessionDelete(item.key)
      } else {
        await window.electronAPI.deleteFile(item.filePath ?? item.key)
        if (item.transcriptionPath) {
          await window.electronAPI.deleteFile(item.transcriptionPath)
        }
      }
      if (isSelected(item)) select(null)
      refreshConversations()
    } catch {
      // 失敗時は一覧をそのまま
    }
  }

  return (
    <>
      <div className="search" data-testid="conversation-search">
        <input
          className="search-input"
          type="search"
          placeholder="タイトル・本文・メモで検索"
          aria-label="タイトル・本文・メモで検索"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      {importStatus.phase !== 'idle' && (
        <div
          className={`import-status${importStatus.phase === 'error' ? ' err' : ''}`}
          data-testid="import-status"
        >
          {importStatus.message}
        </div>
      )}
      <div
        className={`list${dragging ? ' drop' : ''}`}
        data-testid="conversation-list"
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) {
            e.preventDefault()
            setDragging(true)
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false)
        }}
        onDrop={(e) => {
          e.preventDefault()
          setDragging(false)
          void importFiles(e.dataTransfer.files)
        }}
      >
        {dragging && <div className="drop-hint">音声ファイルをドロップで取り込み</div>}
        {groups.length === 0 && (
          <div className="list-empty" data-testid="conversation-list-empty">
            {query.trim()
              ? '一致する会話がありません'
              : (
                <>
                  <div>会話がまだありません</div>
                  <div className="list-empty-sub">音声ファイルをここにドロップして取り込めます</div>
                </>
              )}
          </div>
        )}
        {groups.map((group) => (
          <React.Fragment key={group.label}>
            <div className="day">{group.label}</div>
            {group.items.map((item) => {
              const rowKey = `${item.kind}:${item.key}`
              const selected = isSelected(item)
              const menuOpen = menu?.key === rowKey
              return (
              <div key={rowKey} className={`sess-row${selected ? ' sel' : ''}`}>
              <button
                type="button"
                className={`sess${selected ? ' sel' : ''}`}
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
                      // IME 変換確定の Enter でリネームを途中確定しないようガード（UP-2）
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) void commitRename(item, e.currentTarget.value)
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
              {hitsFor(item)
                .filter((hit) => hit.where !== 'title')
                .slice(0, 2)
                .map((hit, index) => (
                  <button
                    key={`snip-${index}`}
                    type="button"
                    className="sess-snippet"
                    data-testid="search-snippet"
                    onClick={(e) => {
                      e.stopPropagation()
                      jumpToHit(item, hit)
                    }}
                  >
                    {hit.where === 'memo' ? `メモ: ${hit.snippet}` : hit.snippet}
                  </button>
                ))}
              <div className="sess-actions">
                <button
                  type="button"
                  className={`sess-act${menuOpen ? ' open' : ''}`}
                  data-testid="item-menu-btn"
                  aria-label="会話メニュー"
                  onClick={(e) => {
                    e.stopPropagation()
                    setConfirmingDelete(false)
                    setMenu(menuOpen ? null : { key: rowKey, anchor: e.currentTarget })
                  }}
                >
                  <IconEllipsis size={15} />
                </button>
                {menuOpen && (
                  <PortalMenu
                    anchor={menu?.anchor ?? null}
                    onClose={closeMenu}
                    className="itemmenu"
                    testId="item-menu"
                  >
                    {item.kind === 'session' && (
                      <button
                        type="button"
                        className="itemmenu-item"
                        data-testid="item-rename"
                        onClick={() => {
                          closeMenu()
                          setRenamingKey(item.key)
                        }}
                      >
                        編集
                      </button>
                    )}
                    <button
                      type="button"
                      className="itemmenu-item"
                      data-testid="item-reveal"
                      onClick={() => void revealItem(item)}
                    >
                      ファイルの場所を開く
                    </button>
                    {confirmingDelete ? (
                      <div className="itemmenu-confirm">
                        <span>削除しますか？</span>
                        <button
                          type="button"
                          className="itemmenu-item"
                          onClick={() => setConfirmingDelete(false)}
                        >
                          キャンセル
                        </button>
                        <button
                          type="button"
                          className="itemmenu-item danger"
                          data-testid="item-delete-go"
                          onClick={() => void deleteItem(item)}
                        >
                          削除
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="itemmenu-item danger"
                        data-testid="item-delete"
                        disabled={item.kind === 'session' && item.key === protectedSessionId}
                        title={
                          item.kind === 'session' && item.key === protectedSessionId
                            ? '録音または保存の処理中のため削除できません'
                            : undefined
                        }
                        onClick={() => setConfirmingDelete(true)}
                      >
                        削除
                      </button>
                    )}
                  </PortalMenu>
                )}
              </div>
              </div>
              )
            })}
          </React.Fragment>
        ))}
      </div>
    </>
  )
}

export default ConversationList
