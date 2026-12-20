import React from 'react'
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
  ...drag
}) => {
  const dnd = useCardDnD(block.id, readOnly, drag)
  const draggingClass = drag.draggingId === block.id ? ' dragging' : ''

  // 内容行数を min-height に反映する（MemoField と同じ仕組み）
  const autoGrow = (el: HTMLTextAreaElement | null): void => {
    if (!el) return
    el.style.minHeight = '0px'
    el.style.minHeight = `${el.scrollHeight}px`
  }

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
            // 空のまま blur した新規（未保存テキスト）ブロックは自動削除してゴミを残さない
            if (!text.trim() && !block.text) {
              onDeleteIfEmpty()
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
    </div>
  )
}

export default MemoBlockCard
