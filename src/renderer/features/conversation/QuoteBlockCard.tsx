import React from 'react'
import type { ConversationLine } from '@shared/conversation'
import {
  QUOTE_TAG_LABEL,
  resolveQuoteText,
  type QuoteContextBlock
} from '@shared/contextBlocks'
import { formatLineTimePrefix } from '@shared/prompts'
import { CardActions, formatSeconds, useCardDnD, type DragProps } from './blockCardShared'

/** 引用ブロックカード: 本文参照テキスト＋タグチップ＋補足入力 */
interface QuoteBlockCardProps extends DragProps {
  block: QuoteContextBlock
  lines: ConversationLine[]
  startedAt: Date | null
  readOnly: boolean
  onJump: (index: number) => void
  onCycleTag: () => void
  onNoteCommit: (note: string) => void
  onMove: (dir: -1 | 1) => void
  onDuplicate: () => void
  onRemove: () => void
}

const QuoteBlockCard: React.FC<QuoteBlockCardProps> = ({
  block,
  lines,
  startedAt,
  readOnly,
  onJump,
  onCycleTag,
  onNoteCommit,
  onMove,
  onDuplicate,
  onRemove,
  ...drag
}) => {
  const dnd = useCardDnD(block.id, readOnly, drag)
  const resolved = resolveQuoteText(block, lines)
  const lineIndex = resolved.firstLine ? lines.indexOf(resolved.firstLine) : -1
  const timeLabel =
    resolved.firstLine && startedAt
      ? formatLineTimePrefix(resolved.firstLine, startedAt)
      : `[${formatSeconds(block.start)}]`

  const draggingClass = drag.draggingId === block.id ? ' dragging' : ''

  return (
    <div
      className={`cblock quote tag-${block.tag}${draggingClass}`}
      data-testid={`quote-block-${block.id}`}
      {...dnd}
    >
      <div className="cblock-head">
        {!readOnly ? (
          <button
            className={`ctag tag-${block.tag}`}
            data-testid={`quote-tag-${block.id}`}
            title={
              block.tag === 'none'
                ? 'クリックで種類を付ける'
                : 'クリックで種別を切替（重要→決定→疑問→タグなし）'
            }
            onClick={onCycleTag}
          >
            {block.tag === 'none' ? '—' : QUOTE_TAG_LABEL[block.tag]}
          </button>
        ) : (
          <span className={`ctag tag-${block.tag}`}>
            {block.tag === 'none' ? '—' : QUOTE_TAG_LABEL[block.tag]}
          </span>
        )}
        <span className="ctime">{timeLabel.replace(/[[\]]/g, '')}</span>
        <CardActions
          readOnly={readOnly}
          onMove={onMove}
          onDuplicate={onDuplicate}
          onRemove={onRemove}
          testPrefix={`quote-${block.id}`}
        />
      </div>
      <button
        className="ctext"
        data-testid={`quote-text-${block.id}`}
        title={lineIndex >= 0 ? 'クリックで本文の発言へジャンプ' : '本文に対応する発言がありません'}
        disabled={lineIndex < 0}
        onClick={() => lineIndex >= 0 && onJump(lineIndex)}
      >
        {resolved.text || '（本文未解決）'}
      </button>
      {!readOnly && (
        <input
          className="cnote"
          data-testid={`quote-note-${block.id}`}
          defaultValue={block.note ?? ''}
          placeholder="補足・訂正を追加…"
          key={`note-${block.id}`}
          onBlur={(e) => {
            if (e.target.value !== (block.note ?? '')) onNoteCommit(e.target.value.trim())
          }}
          onKeyDown={(e) => {
            // IME 変換確定の Enter で確定しないようガード（UP-2）
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur()
            if (e.key === 'Escape') {
              e.currentTarget.value = block.note ?? ''
              e.currentTarget.blur()
            }
          }}
        />
      )}
      {readOnly && block.note && <p className="cnote-readonly">{block.note}</p>}
    </div>
  )
}

export default QuoteBlockCard
