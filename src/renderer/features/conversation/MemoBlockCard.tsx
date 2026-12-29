import React, { useEffect, useRef, useState } from 'react'
import { MEMO_LABEL_TEXT, type MemoContextBlock } from '@shared/contextBlocks'
import { CardActions, formatSeconds, useCardDnD, type DragProps } from './blockCardShared'

/** メモブロックカード: ラベルチップ＋自動伸長 textarea */
interface MemoBlockCardProps extends DragProps {
  block: MemoContextBlock
  readOnly: boolean
  autoFocus: boolean
  onCycleLabel: () => void
  onCommit: (text: string) => void
  /** 空のまま blur した新規ブロックを消す */
  onDeleteIfEmpty: () => void
  onMove: (dir: -1 | 1) => void
  onDuplicate: () => void
  onRemove: () => void
  /** 保存状態（会話後の永続化があるときだけ渡る）。failed は再試行できる */
  saveState?: 'saving' | 'saved' | 'failed'
  onRetrySave?: () => void
}

const MemoBlockCard: React.FC<MemoBlockCardProps> = ({
  block,
  readOnly,
  autoFocus,
  onCycleLabel,
  onCommit,
  onDeleteIfEmpty,
  onMove,
  onDuplicate,
  onRemove,
  saveState,
  onRetrySave,
  ...drag
}) => {
  const dnd = useCardDnD(block.id, readOnly, drag)
  const draggingClass = drag.draggingId === block.id ? ' dragging' : ''

  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  // 追加時の保存が残っている間に空 blur されたとき、保存完了を待ってから消す
  const [pendingEmptyDelete, setPendingEmptyDelete] = useState(false)

  // 内容行数を min-height に反映する（MemoField と同じ仕組み）
  const autoGrow = (el: HTMLTextAreaElement | null): void => {
    textareaRef.current = el
    if (!el) return
    el.style.minHeight = '0px'
    el.style.minHeight = `${el.scrollHeight}px`
  }

  // 保存中に空 blur されたブロックの遅延削除。
  // 保存完了までに再フォーカスで入力が始まっていれば消さない
  useEffect(() => {
    if (!pendingEmptyDelete || saveState === 'saving') return
    setPendingEmptyDelete(false)
    if (!textareaRef.current?.value.trim()) onDeleteIfEmpty()
  }, [pendingEmptyDelete, saveState, onDeleteIfEmpty])

  return (
    <div
      className={`cblock memo label-${block.label}${draggingClass}`}
      data-testid={`memo-block-${block.id}`}
      {...dnd}
    >
      <div className="cblock-head">
        {!readOnly ? (
          <button
            className={`ctag memolabel-${block.label}`}
            data-testid={`memo-label-${block.id}`}
            title="クリックで種別を切替（メモ→訂正→背景）"
            onClick={onCycleLabel}
          >
            {MEMO_LABEL_TEXT[block.label]}
          </button>
        ) : (
          <span className={`ctag memolabel-${block.label}`}>{MEMO_LABEL_TEXT[block.label]}</span>
        )}
        {block.atSeconds !== undefined && (
          <span className="ctime">{formatSeconds(block.atSeconds)}</span>
        )}
        <CardActions
          readOnly={readOnly}
          onMove={onMove}
          onDuplicate={onDuplicate}
          onRemove={onRemove}
          testPrefix={`memo-${block.id}`}
        />
      </div>
      {readOnly ? (
        <p className="cmemo-readonly">{block.text}</p>
      ) : (
        <textarea
          className="cmemo"
          data-testid={`memo-text-${block.id}`}
          rows={1}
          defaultValue={block.text}
          placeholder="メモを書く（例: ここは正しくは XXX）"
          autoFocus={autoFocus}
          ref={autoGrow}
          onInput={(e) => autoGrow(e.currentTarget)}
          onBlur={(e) => {
            const text = e.target.value
            // 空のまま blur した新規（未保存テキスト）ブロックは自動削除してゴミを残さない。
            // ただし追加時の保存が残っている間は消さない
            // （削除の保存と追加の保存が重なってブロックが復活するのを防ぐ）
            if (!text.trim() && !block.text) {
              if (saveState === 'saving') {
                setPendingEmptyDelete(true)
              } else {
                onDeleteIfEmpty()
              }
              return
            }
            if (text !== block.text) onCommit(text.trim())
          }}
          onKeyDown={(e) => {
            // Enter は改行。Ctrl+Enter / Cmd+Enter で確定（onBlur でも保存される）
            // IME 変換確定の Enter で編集を途中確定しないようガード（UP-2）
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
              e.preventDefault()
              e.currentTarget.blur()
            }
            if (e.key === 'Escape') e.currentTarget.blur()
          }}
        />
      )}
      {!readOnly && saveState === 'saving' && (
        <p className="csave-state" data-testid={`memo-savestate-${block.id}`}>
          保存中…
        </p>
      )}
      {!readOnly && saveState === 'saved' && (
        <p className="csave-state" data-testid={`memo-savestate-${block.id}`}>
          保存しました
        </p>
      )}
      {!readOnly && saveState === 'failed' && (
        <p className="csave-state csave-failed" data-testid={`memo-savestate-${block.id}`}>
          保存できませんでした。入力は残っています
          {onRetrySave && (
            <button
              type="button"
              className="csave-retry"
              data-testid={`memo-saveretry-${block.id}`}
              onClick={onRetrySave}
            >
              再試行
            </button>
          )}
        </p>
      )}
    </div>
  )
}

export default MemoBlockCard
