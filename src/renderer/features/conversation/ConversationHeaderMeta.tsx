import React, { useState } from 'react'
import { IconPencil } from '@renderer/shared/icons'

/**
 * 会話ヘッダーのタイトル編集（会話中・会話後の共用部品）
 *
 * タイトルはクリックでその場編集する。
 * メモは右ペインのコンテキストノート（メモブロック）へ一本化したため、
 * ここでは扱わない（doc/archive/context-builder-plan.md §3.2）。
 */

interface TitleFieldProps {
  displayTitle: string
  /** true のとき編集不可（旧形式・セッション外録音） */
  readOnly?: boolean
  onCommit: (title: string) => void
}

export const TitleField: React.FC<TitleFieldProps> = ({ displayTitle, readOnly, onCommit }) => {
  const [editing, setEditing] = useState(false)

  const commit = (value: string): void => {
    setEditing(false)
    const title = value.trim()
    if (title !== displayTitle) onCommit(title)
  }

  if (readOnly || !editing) {
    return (
      <span className="titlebox">
        <span
          className="title"
          data-testid="conversation-title"
          onClick={() => !readOnly && setEditing(true)}
        >
          {displayTitle}
        </span>
        {!readOnly && (
          <button
            type="button"
            className="title-edit-btn"
            data-testid="title-edit-btn"
            aria-label="タイトルを編集"
            onClick={() => setEditing(true)}
          >
            <IconPencil size={14} />
          </button>
        )}
      </span>
    )
  }
  return (
    <input
      className="title-edit"
      data-testid="title-input"
      defaultValue={displayTitle}
      autoFocus
      onBlur={(e) => commit(e.target.value)}
      onKeyDown={(e) => {
        // IME 変換確定の Enter で編集を途中確定しないようガード（UP-2）
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) commit((e.target as HTMLInputElement).value)
        if (e.key === 'Escape') setEditing(false)
      }}
    />
  )
}
