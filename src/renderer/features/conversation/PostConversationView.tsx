import React, { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { SessionMark, SessionMarkKind } from '@shared/session'
import type { ConversationLine } from '@shared/conversation'
import { markForLine } from '@shared/conversation'
import { buildExplainPrompt, EXPLAIN_SELECTION_MAX } from '@shared/prompts'
import { formatDurationClock } from '@shared/conversationList'
import ConversationBody from './ConversationBody'
import SelectionToolbar from './SelectionToolbar'
import type { ConversationData } from './useConversationData'
import { useAudioPlayback } from './useAudioPlayback'

const pad2 = (n: number): string => String(n).padStart(2, '0')

const formatMeta = (d: Date): string =>
  `${d.getMonth() + 1}/${d.getDate()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`

/** ツールバー対象（選択テキスト or 印付き行クリック） */
interface PendingTarget {
  idxs: number[]
  text: string
  /** 対象範囲の rect（ビューポート座標） */
  rect: { left: number; top: number; width: number }
}

interface PostConversationViewProps {
  data: ConversationData
  updateSessionMeta: (meta: {
    title?: string
    memo?: string
    marks?: SessionMark[]
  }) => Promise<void>
}

/**
 * 中央ペイン（会話後）: ヘッダー・メモ・帯・本文・再生・選択ツールバー
 *
 * 旧形式は readOnly: 印・メモ・タイトル編集を出さない（閲覧専用）。
 */
const PostConversationView: React.FC<PostConversationViewProps> = ({ data, updateSessionMeta }) => {
  const { lines, marks, readOnly } = data
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const barRef = useRef<HTMLDivElement | null>(null)
  const { ready, playing, position, duration, toggle, seek } = useAudioPlayback(data.audioPath)

  const [editingTitle, setEditingTitle] = useState(false)
  const [memoOpen, setMemoOpen] = useState(false)
  const [pending, setPending] = useState<PendingTarget | null>(null)
  const [barPos, setBarPos] = useState<{ left: number; top: number } | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const showToast = useCallback((message: string) => {
    setToast(message)
    if (toastTimer.current) clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(null), 2000)
  }, [])

  const hideToolbar = useCallback(() => {
    setPending(null)
    setBarPos(null)
    window.getSelection()?.removeAllRanges()
  }, [])

  const copyText = useCallback(
    async (text: string, label: string) => {
      try {
        await navigator.clipboard.writeText(text)
        showToast(`「${label}」をコピーしました`)
      } catch {
        showToast('コピーできませんでした')
      }
    },
    [showToast]
  )

  // バー位置: 対象 rect の中央上（.main 内座標・画面内にクランプ）
  useLayoutEffect(() => {
    if (!pending || !barRef.current || !bodyRef.current) return
    const hostEl = bodyRef.current.closest('.main')
    if (!hostEl) return
    const host = hostEl.getBoundingClientRect()
    const bar = barRef.current
    const w = bar.offsetWidth
    const left = Math.max(
      8,
      Math.min(pending.rect.left + pending.rect.width / 2 - host.left - w / 2, host.width - w - 8)
    )
    const top = Math.max(4, pending.rect.top - host.top - bar.offsetHeight - 8)
    setBarPos({ left, top })
  }, [pending])

  // バー以外のクリック・本文スクロールで閉じる
  React.useEffect(() => {
    const onDown = (e: MouseEvent): void => {
      if (!(e.target as HTMLElement).closest('.fbar')) setPending(null)
    }
    const onScroll = (): void => setPending(null)
    document.addEventListener('mousedown', onDown)
    const body = bodyRef.current
    body?.addEventListener('scroll', onScroll)
    return () => {
      document.removeEventListener('mousedown', onDown)
      body?.removeEventListener('scroll', onScroll)
    }
  }, [])

  // 本文 mouseup: 選択があれば選択ツールバー、印付き行のクリックなら印ツールバー
  const handleBodyMouseUp = (e: React.MouseEvent): void => {
    setTimeout(() => {
      const sel = window.getSelection()
      if (sel && !sel.isCollapsed && sel.rangeCount > 0 && bodyRef.current) {
        const range = sel.getRangeAt(0)
        const lnEls = [...bodyRef.current.querySelectorAll<HTMLElement>('.ln')]
        const idxs = lnEls
          .filter((p) => range.intersectsNode(p))
          .map((p) => Number(p.dataset.i))
        const text = sel.toString().trim().slice(0, EXPLAIN_SELECTION_MAX)
        if (idxs.length > 0 && text) {
          const r = range.getBoundingClientRect()
          setBarPos(null)
          setPending({ idxs, text, rect: { left: r.left, top: r.top, width: r.width } })
          return
        }
      }
      // 選択なし: 印付き行のクリックは印ツールバー、それ以外は閉じる
      const lnEl = (e.target as HTMLElement).closest<HTMLElement>('.ln')
      if (lnEl && !readOnly) {
        const index = Number(lnEl.dataset.i)
        if (markForLine(lines[index], marks)) {
          const markEl = lnEl.querySelector('mark') ?? lnEl
          const r = markEl.getBoundingClientRect()
          setBarPos(null)
          setPending({ idxs: [index], text: '', rect: { left: r.left, top: r.top, width: r.width } })
          return
        }
      }
      setPending(null)
    }, 0)
  }

  // 発言クリック: 未選択・印なし → その位置から再生
  const handleLineClick = (index: number): void => {
    if (markForLine(lines[index], marks)) return
    seek(lines[index].start)
  }

  const promptInput = {
    title: data.title,
    memo: data.memo,
    startedAt: data.startedAt,
    lines,
    marks
  }

  const handleExplain = (): void => {
    if (!pending) return
    void copyText(buildExplainPrompt(promptInput, pending.text, pending.idxs), '解説')
    hideToolbar()
  }

  const markRange = (idxs: number[]): { start: number; end: number } => ({
    start: Math.min(...idxs.map((i) => lines[i].start)),
    end: Math.max(...idxs.map((i) => lines[i].end))
  })

  const overlaps = (m: SessionMark, range: { start: number; end: number }): boolean =>
    range.start < m.end && m.start < range.end

  const handleMark = (kind: SessionMarkKind): void => {
    if (!pending || readOnly) return
    const range = markRange(pending.idxs)
    const mark: SessionMark = { id: crypto.randomUUID(), kind, ...range }
    // 対象行に既にある印は新しい印で置き換える（1行1印）
    const kept = marks.filter((m) => !overlaps(m, range))
    void updateSessionMeta({ marks: [...kept, mark] })
    hideToolbar()
  }

  const handleUnmark = (): void => {
    if (!pending || readOnly) return
    const range = markRange(pending.idxs)
    void updateSessionMeta({ marks: marks.filter((m) => !overlaps(m, range)) })
    hideToolbar()
  }

  const commitTitle = (value: string): void => {
    setEditingTitle(false)
    const title = value.trim()
    if (title !== data.title) void updateSessionMeta({ title })
  }

  const commitMemo = (value: string): void => {
    void updateSessionMeta({ memo: value.trim() })
  }

  const totalSec = data.durationSeconds || duration
  const posRatio = totalSec > 0 ? Math.min(1, position / totalSec) : 0
  const hasPendingMark =
    pending !== null &&
    pending.idxs.some((i) => markForLine(lines[i], marks) !== undefined)

  return (
    <>
      <div className="mhead">
        <div className="trow">
          {readOnly || !editingTitle ? (
            <span
              className="title"
              data-testid="conversation-title"
              onClick={() => !readOnly && setEditingTitle(true)}
            >
              {data.title}
            </span>
          ) : (
            <input
              className="title-edit"
              data-testid="title-input"
              defaultValue={data.title}
              autoFocus
              onBlur={(e) => commitTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitTitle((e.target as HTMLInputElement).value)
                if (e.key === 'Escape') setEditingTitle(false)
              }}
            />
          )}
          <span className="meta">
            {formatMeta(data.startedAt)}
            {totalSec > 0 && ` · ${formatDurationClock(totalSec)}`}
          </span>
          <span className="sp" />
          {ready && (
            <div className="play">
              <button
                className="playbtn"
                data-testid="play-toggle"
                aria-label={playing ? '一時停止' : '再生'}
                onClick={toggle}
              >
                {playing ? '⏸' : '▶'}
              </button>
              <span data-testid="play-position">
                {formatDurationClock(position)} / {formatDurationClock(totalSec)}
              </span>
            </div>
          )}
        </div>
        {!readOnly && (
          <div>
            {!memoOpen && !data.memo ? (
              <button
                className="memo-toggle"
                data-testid="memo-toggle"
                onClick={() => setMemoOpen(true)}
              >
                ＋ メモ
              </button>
            ) : (
              <input
                className="memo"
                data-testid="memo-input"
                placeholder="自分用のメモ（任意）"
                defaultValue={data.memo ?? ''}
                autoFocus={memoOpen}
                onBlur={(e) => commitMemo(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitMemo((e.target as HTMLInputElement).value)
                }}
              />
            )}
          </div>
        )}
      </div>
      <div className="track" data-testid="track">
        <div className="pos" style={{ width: `${posRatio * 100}%` }} />
        {totalSec > 0 &&
          marks.map((m) => (
            <span
              key={m.id}
              className="mk"
              data-testid={`track-mark-${m.kind}`}
              style={{
                left: `${(m.start / totalSec) * 100}%`,
                background:
                  m.kind === 'important'
                    ? 'var(--mark-important-dot)'
                    : 'var(--mark-decision-dot)'
              }}
            />
          ))}
      </div>
      <ConversationBody
        ref={bodyRef}
        lines={lines}
        marks={marks}
        startedAt={data.startedAt}
        onLineClick={handleLineClick}
        onMouseUp={handleBodyMouseUp}
      />
      {pending && (
        <SelectionToolbar
          refCb={barRef}
          left={barPos?.left ?? -9999}
          top={barPos?.top ?? -9999}
          showExplain={pending.text.length > 0}
          showUnmark={!readOnly && hasPendingMark}
          canMark={!readOnly}
          onExplain={handleExplain}
          onMark={handleMark}
          onUnmark={handleUnmark}
        />
      )}
      {toast && (
        <div className="toast" data-testid="toast">
          {toast}
        </div>
      )}
    </>
  )
}

export default PostConversationView
