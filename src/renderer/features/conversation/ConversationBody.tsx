import React, { forwardRef } from 'react'
import type { SessionMark } from '@shared/session'
import type { ConversationLine } from '@shared/conversation'
import { markForLine } from '@shared/conversation'

const pad2 = (n: number): string => String(n).padStart(2, '0')

const lineTime = (startedAt: Date, line: ConversationLine): string => {
  const t = new Date(startedAt.getTime() + line.start * 1000)
  return `${pad2(t.getHours())}:${pad2(t.getMinutes())}`
}

const speakerLabel = (speaker: ConversationLine['speaker']): string | null =>
  speaker === 'me' ? '自分' : speaker === 'other' ? '相手' : null

interface ConversationBodyProps {
  lines: ConversationLine[]
  marks: SessionMark[]
  startedAt: Date
  /** 発言クリック（未選択時）。view 側で 再生/印ツールバー を振り分ける */
  onLineClick?: (index: number, event: React.MouseEvent) => void
  /** 本文の選択終了検知（選択ツールバー用） */
  onMouseUp?: (event: React.MouseEvent) => void
  /** 会話中: 末尾行に点滅カーソルを付ける */
  live?: boolean
  /** 会話中: 行が増えたら末尾へ自動スクロール */
  autoScroll?: boolean
  /** 会話後: 現在再生中の行（.playing クラスを付与） */
  activeLineIndex?: number | null
}

/**
 * 会話本文: 話者が変わるたびに見出し、各行は発言。
 * 印の付いた行は蛍光ペン風の背景色（重要=黄 / 決定=青）。
 * 話者不明（null）の行は見出しなし。
 */
const ConversationBody = forwardRef<HTMLDivElement, ConversationBodyProps>(
  ({ lines, marks, startedAt, onLineClick, onMouseUp, live, autoScroll, activeLineIndex }, ref) => {
    const innerRef = React.useRef<HTMLDivElement | null>(null)
    React.useImperativeHandle(ref, () => innerRef.current as HTMLDivElement)

    // 会話中は最新行へ追従
    React.useEffect(() => {
      if (autoScroll && innerRef.current) {
        innerRef.current.scrollTop = innerRef.current.scrollHeight
      }
    }, [autoScroll, lines.length])

    // 連続する同話者の行を .turn にまとめる（話者が変わった時だけ見出し）
    const turns: Array<{ speaker: ConversationLine['speaker']; head: number; items: number[] }> = []
    lines.forEach((line, index) => {
      const last = turns[turns.length - 1]
      if (!last || last.speaker !== line.speaker) {
        turns.push({ speaker: line.speaker, head: index, items: [index] })
      } else {
        last.items.push(index)
      }
    })

    return (
      <div className="body" ref={innerRef} data-testid="conversation-body" onMouseUp={onMouseUp}>
        {turns.map((turn) => {
          const label = speakerLabel(turn.speaker)
          return (
            <div className="turn" key={`turn-${turn.head}`}>
              {label !== null && (
                <div className={`who ${turn.speaker === 'me' ? 'me' : 'other'}`}>
                  {label}
                  <span className="tm">{lineTime(startedAt, lines[turn.head])}</span>
                </div>
              )}
              {turn.items.map((index) => {
                const line = lines[index]
                const mark = markForLine(line, marks)
                return (
                  <p
                    className={`ln${live && index === lines.length - 1 ? ' new' : ''}${activeLineIndex === index ? ' playing' : ''}`}
                    key={index}
                    data-i={index}
                    onClick={(e) => onLineClick?.(index, e)}
                  >
                    {mark ? (
                      <mark className={mark.kind === 'important' ? 'mki' : 'mkd'}>
                        {line.text}
                      </mark>
                    ) : (
                      line.text
                    )}
                  </p>
                )
              })}
            </div>
          )
        })}
      </div>
    )
  }
)

export default ConversationBody
