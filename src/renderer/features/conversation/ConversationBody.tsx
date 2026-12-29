import React, { forwardRef } from 'react'
import type { SessionMark } from '@shared/session'
import type { ConversationLine } from '@shared/conversation'
import { lineSpeakerLabel, markForLine } from '@shared/conversation'

const pad2 = (n: number): string => String(n).padStart(2, '0')

const lineTime = (startedAt: Date, line: ConversationLine): string => {
  const t = new Date(startedAt.getTime() + line.start * 1000)
  return `${pad2(t.getHours())}:${pad2(t.getMinutes())}`
}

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
  /** 会話後: 編集中の行 index（インライン修正・MT-5） */
  editingIndex?: number | null
  /** 行のダブルクリックで編集開始（readOnly では未指定） */
  onLineEditStart?: (index: number) => void
  /** 編集確定（Enter/blur）。text は入力値そのまま（trim は view 側） */
  onLineEditCommit?: (index: number, text: string) => void
  onLineEditCancel?: () => void
  /** 話者名の確定（speakerKey 単位。空文字は名前の削除） */
  onSpeakerRename?: (speakerKey: string, name: string) => void
}

/**
 * 会話本文: 話者が変わるたびに見出し、各行は発言。
 * 印の付いた行は蛍光ペン風の背景色（重要=黄 / 決定=青）。
 * 話者不明（null）の行は見出しなし。
 */
const ConversationBody = forwardRef<HTMLDivElement, ConversationBodyProps>(
  (
    {
      lines,
      marks,
      startedAt,
      onLineClick,
      onMouseUp,
      live,
      autoScroll,
      activeLineIndex,
      editingIndex,
      onLineEditStart,
      onLineEditCommit,
      onLineEditCancel,
      onSpeakerRename
    },
    ref
  ) => {
    const innerRef = React.useRef<HTMLDivElement | null>(null)
    React.useImperativeHandle(ref, () => innerRef.current as HTMLDivElement)

    // スマート自動スクロール: 下端に追従している間だけ新行で最下部へ進む。
    // 上へ読み返したり本文を選択している間は追従しない。
    const [pinnedToBottom, setPinnedToBottom] = React.useState(true)
    const pinnedRef = React.useRef(true)

    const handleScroll = (): void => {
      const el = innerRef.current
      if (!el) return
      const pinned = el.scrollHeight - el.scrollTop - el.clientHeight <= 40
      pinnedRef.current = pinned
      setPinnedToBottom(pinned)
    }

    React.useEffect(() => {
      const el = innerRef.current
      if (!autoScroll || !el || !pinnedRef.current) return
      // 本文内に非空の選択があるときは追従しない（選択が崩れるのを防ぐ）
      const sel = window.getSelection()
      if (sel && !sel.isCollapsed && sel.anchorNode && el.contains(sel.anchorNode)) return
      el.scrollTop = el.scrollHeight
    }, [autoScroll, lines.length])

    const jumpToLatest = (): void => {
      const el = innerRef.current
      if (!el) return
      el.scrollTop = el.scrollHeight
      pinnedRef.current = true
      setPinnedToBottom(true)
    }

    // 連続する同ラベルの行を .turn にまとめる（話者が変わった時だけ見出し）。
    // 話者分離の名前（既定名・ユーザー命名を含む）をキーにするため、
    // 同じ名前を付けた話者は 1 つのターンにまとまる。
    const [renamingTurn, setRenamingTurn] = React.useState<number | null>(null)
    const turns: Array<{ speaker: ConversationLine['speaker']; label: string | null; head: number; items: number[] }> = []
    lines.forEach((line, index) => {
      const label = lineSpeakerLabel(line)
      const last = turns[turns.length - 1]
      if (!last || last.label !== label) {
        turns.push({ speaker: line.speaker, label, head: index, items: [index] })
      } else {
        last.items.push(index)
      }
    })

    // turn 内の話者キー（重複なし）。リネーム確定時にキー単位で保存する
    const turnSpeakerKeys = (turn: { items: number[] }): string[] => {
      const keys: string[] = []
      for (const index of turn.items) {
        const key = lines[index].speakerKey
        if (key && !keys.includes(key)) keys.push(key)
      }
      return keys
    }

    const commitSpeakerRename = (keys: string[], value: string, currentLabel: string): void => {
      setRenamingTurn(null)
      const name = value.trim()
      if (name === currentLabel) return
      for (const key of keys) onSpeakerRename?.(key, name)
    }

    return (
      <>
        <div
          className="body"
          ref={innerRef}
          data-testid="conversation-body"
          onMouseUp={onMouseUp}
          onScroll={handleScroll}
        >
        {turns.map((turn) => {
          const label = turn.label
          const renameKeys = turnSpeakerKeys(turn)
          const canRename = Boolean(onSpeakerRename) && renameKeys.length > 0
          return (
            <div className="turn" key={`turn-${turn.head}`}>
              {label !== null && (
                <div className={`who ${turn.speaker === 'me' ? 'me' : 'other'}`}>
                  {renamingTurn === turn.head ? (
                    <input
                      className="who-input"
                      data-testid="speaker-name-input"
                      defaultValue={label}
                      autoFocus
                      onBlur={(e) => commitSpeakerRename(renameKeys, e.target.value, label)}
                      onKeyDown={(e) => {
                        // IME 変換確定の Enter で名前を途中確定しないようガード
                        if (e.nativeEvent.isComposing) return
                        if (e.key === 'Enter') commitSpeakerRename(renameKeys, e.currentTarget.value, label)
                        if (e.key === 'Escape') setRenamingTurn(null)
                      }}
                    />
                  ) : canRename ? (
                    <button
                      className="who-name"
                      data-testid="speaker-name"
                      title="クリックで名前を編集"
                      onClick={() => setRenamingTurn(turn.head)}
                    >
                      {label}
                    </button>
                  ) : (
                    label
                  )}
                  <span className="tm">{lineTime(startedAt, lines[turn.head])}</span>
                </div>
              )}
              {turn.items.map((index) => {
                const line = lines[index]
                const mark = markForLine(line, marks)
                return (
                  <p
                    className={`ln${live && index === lines.length - 1 ? ' new' : ''}${activeLineIndex === index ? ' playing' : ''}${onLineClick ? ' ln-clickable' : ''}`}
                    key={index}
                    data-i={index}
                    // 検索ヒットからのジャンプ先としてプログラム的にフォーカスできるようにする
                    // （Tab 順には入れない）
                    tabIndex={-1}
                    onClick={(e) => onLineClick?.(index, e)}
                    onDoubleClick={onLineEditStart ? () => onLineEditStart(index) : undefined}
                  >
                    {editingIndex === index ? (
                      <textarea
                        className="ln-edit"
                        data-testid="line-edit"
                        defaultValue={line.text}
                        autoFocus
                        rows={Math.max(2, Math.ceil(line.text.length / 60))}
                        onClick={(e) => e.stopPropagation()}
                        onDoubleClick={(e) => e.stopPropagation()}
                        onBlur={(e) => onLineEditCommit?.(index, e.target.value)}
                        onKeyDown={(e) => {
                          // IME 変換確定の Enter で編集を途中確定しないようガード（UP-2）
                          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                            e.preventDefault()
                            onLineEditCommit?.(index, e.currentTarget.value)
                          }
                          if (e.key === 'Escape') onLineEditCancel?.()
                        }}
                      />
                    ) : mark ? (
                      <mark
                        className={
                          mark.kind === 'important'
                            ? 'mki'
                            : mark.kind === 'question'
                              ? 'mkq'
                              : mark.kind === 'quote'
                                ? 'mkqt'
                                : 'mkd'
                        }
                        title={mark.kind === 'quote' ? 'クリックで引用の操作・再生' : 'クリックで印の変更・再生'}
                      >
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
        {live && autoScroll && !pinnedToBottom && (
          <button
            className="jumplatest"
            data-testid="jump-latest"
            onClick={jumpToLatest}
          >
            ↓ 最新へ
          </button>
        )}
      </>
    )
  }
)

export default ConversationBody
