import React, { useMemo } from 'react'
import type { ConversationLine } from '@shared/conversation'
import { markForLine } from '@shared/conversation'
import { buildSummaryPrompt } from '@shared/prompts'
import { useActiveConversation } from './ActiveConversationContext'

const pad2 = (n: number): string => String(n).padStart(2, '0')

const SPEAKER_LABEL: Record<NonNullable<ConversationLine['speaker']>, string> = {
  me: '自分',
  other: '相手'
}

/** 「HH:mm 自分」形式（話者不明は時刻のみ） */
const lineMeta = (line: ConversationLine, startedAt: Date | null): string => {
  const t = new Date((startedAt?.getTime() ?? 0) + line.start * 1000)
  const hhmm = `${pad2(t.getHours())}:${pad2(t.getMinutes())}`
  return line.speaker ? `${hhmm} ${SPEAKER_LABEL[line.speaker]}` : hhmm
}

const MARK_ORDER: ReadonlyArray<{ kind: 'decision' | 'important'; name: string; color: string }> = [
  { kind: 'decision', name: '決定', color: 'var(--mark-decision-dot)' },
  { kind: 'important', name: '重要', color: 'var(--mark-important-dot)' }
]

/**
 * 右ペイン: 記録
 * 印を付けた発言を種類ごと（決定→重要）に一覧し、クリックで本文へジャンプ。
 * 下端の「まとめる」は全発言＋印の指示をプロンプトとしてコピーする。
 */
const RecordsPane: React.FC = () => {
  const { lines, marks, title, memo, startedAt, scrollToLine, showToast } =
    useActiveConversation()

  // 印が付いた発言を種類ごとに収集
  const groups = useMemo(() => {
    const result: Record<string, Array<{ index: number; line: ConversationLine }>> = {
      decision: [],
      important: []
    }
    lines.forEach((line, index) => {
      const mark = markForLine(line, marks)
      if (mark) result[mark.kind].push({ index, line })
    })
    return result
  }, [lines, marks])

  const count = MARK_ORDER.reduce((n, g) => n + groups[g.kind].length, 0)

  const handleSummarize = (): void => {
    const input = { title, memo, startedAt: startedAt ?? new Date(), lines, marks }
    void navigator.clipboard
      .writeText(buildSummaryPrompt(input))
      .then(() => showToast('「まとめる」をコピーしました'))
      .catch(() => showToast('コピーできませんでした'))
  }

  return (
    <>
      <div className="rhead">
        <h3>記録</h3>
        <span className="n" data-testid="record-count">
          {count > 0 ? count : ''}
        </span>
      </div>
      <div className="rbody">
        {count === 0 && (
          <p className="rempty">
            本文を選択して印を付けられます（録音中は M: 重要 / D: 決定）
          </p>
        )}
        {MARK_ORDER.map(({ kind, name, color }) =>
          groups[kind].length === 0 ? null : (
            <div className="grp" key={kind}>
              <div className="gh">
                <i style={{ background: color }} />
                {name}
              </div>
              {groups[kind].map(({ index, line }) => (
                <button
                  className="q"
                  key={`${kind}-${index}`}
                  data-testid={`record-item-${index}`}
                  onClick={() => scrollToLine(index)}
                >
                  <span className="tx">{line.text}</span>
                  <span className="tm">{lineMeta(line, startedAt)}</span>
                </button>
              ))}
            </div>
          )
        )}
      </div>
      <div className="rfoot">
        <button
          className="sum"
          data-testid="summarize"
          disabled={lines.length === 0}
          title="会話全体と印をまとめた AI 向けプロンプトをコピーします"
          onClick={handleSummarize}
        >
          まとめる
        </button>
      </div>
    </>
  )
}

export default RecordsPane
