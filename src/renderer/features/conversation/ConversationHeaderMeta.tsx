import React, { useState } from 'react'

/**
 * 会話ヘッダーのタイトル・メモ編集（会話中・会話後の共用部品）
 *
 * タイトルはクリックでその場編集、メモは「＋ メモ」で展開する複数行 textarea。
 * Enter は改行、Ctrl+Enter / Cmd+Enter またはフォーカスアウトで保存。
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
            <svg viewBox="0 0 14 14" width="12" height="12" aria-hidden="true">
              <path
                d="M10.4 1.4l2.2 2.2-7.2 7.2-2.9.7.7-2.9 7.2-7.2zM9.3 2.5l2.2 2.2"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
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

interface MemoFieldProps {
  memo: string | undefined
  onCommit: (memo: string) => void
}

export const MemoField: React.FC<MemoFieldProps> = ({ memo, onCommit }) => {
  const [open, setOpen] = useState(false)

  // 内容行数を min-height に反映する（height はユーザーのドラッグ resize に任せる）
  const autoGrow = (el: HTMLTextAreaElement | null): void => {
    if (!el) return
    el.style.minHeight = '0px'
    el.style.minHeight = `${el.scrollHeight}px`
  }

  if (!open && !memo) {
    return (
      <button
        className="memo-toggle"
        data-testid="memo-toggle"
        onClick={() => setOpen(true)}
      >
        ＋ メモ
      </button>
    )
  }
  return (
    <textarea
      className="memo"
      data-testid="memo-input"
      rows={1}
      placeholder="自分用のメモ（任意）"
      defaultValue={memo ?? ''}
      autoFocus={open}
      ref={autoGrow}
      onInput={(e) => autoGrow(e.currentTarget)}
      onBlur={(e) => {
        onCommit(e.target.value)
        // 空メモのままフォーカスアウトしたときは折りたたむ（UP-2）
        if (!e.target.value.trim() && !memo) setOpen(false)
      }}
      onKeyDown={(e) => {
        // Enter は改行。Ctrl+Enter / Cmd+Enter で確定（onBlur でも保存される）
        // IME 変換確定の Enter で編集を途中確定しないようガード（UP-2）
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
          e.preventDefault()
          onCommit((e.target as HTMLTextAreaElement).value)
        }
        if (e.key === 'Escape') {
          e.currentTarget.blur()
        }
      }}
    />
  )
}
