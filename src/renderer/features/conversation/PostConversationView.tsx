import React, { useCallback, useMemo, useRef, useState } from 'react'
import type { SessionMark } from '@shared/session'
import { markForLine } from '@shared/conversation'
import { buildExplainPrompt } from '@shared/prompts'
import { formatDurationClock } from '@shared/conversationList'
import ConversationBody from './ConversationBody'
import ConversationMenu from './ConversationMenu'
import { useSelectionToolbar } from './useSelectionToolbar'
import { useActiveConversation } from './ActiveConversationContext'
import type { ConversationData } from './useConversationData'
import { useAudioPlayback, usePlaybackShortcuts } from './useAudioPlayback'

const pad2 = (n: number): string => String(n).padStart(2, '0')

const formatMeta = (d: Date): string =>
  `${d.getMonth() + 1}/${d.getDate()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`

const overlaps = (m: SessionMark, range: { start: number; end: number }): boolean =>
  range.start < m.end && m.start < range.end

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
  const {
    ready,
    loading,
    playing,
    position,
    duration,
    rate,
    toggle,
    seek,
    playFrom,
    cycleRate
  } = useAudioPlayback(data.audioPath, data.audioSourceIds)
  const { showToast } = useActiveConversation()

  const [editingTitle, setEditingTitle] = useState(false)
  const [memoOpen, setMemoOpen] = useState(false)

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

  const promptInput = {
    title: data.displayTitle,
    memo: data.memo,
    startedAt: data.startedAt,
    lines,
    marks
  }

  const { bodyRef, handleBodyMouseUp, toolbar } = useSelectionToolbar({
    lines,
    marks,
    canMark: !readOnly,
    onExplain: (text, idxs) => {
      void copyText(buildExplainPrompt(promptInput, text, idxs), '解説')
    },
    onAddMark: (mark) => {
      // 対象行に既にある印は新しい印で置き換える（1行1印）
      const kept = marks.filter((m) => !overlaps(m, mark))
      void updateSessionMeta({ marks: [...kept, { ...mark, id: crypto.randomUUID() }] })
    },
    onRemoveMarks: (range) => {
      void updateSessionMeta({ marks: marks.filter((m) => !overlaps(m, range)) })
    },
    // 印付き行のツールバーに「▶ 再生」を出す（音声読込済みのときのみ）
    onPlayFrom: ready ? playFrom : undefined
  })

  // 発言クリック: 未選択・印なし → その位置から再生
  const handleLineClick = (index: number): void => {
    if (markForLine(lines[index], marks)) return
    // テキストをドラッグ選択中のクリック（選択解除目的）は再生しない
    if (window.getSelection()?.isCollapsed === false) return
    playFrom(lines[index].start)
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

  // 再生のキーボード操作（Space=再生/一時停止、←/→=±5秒）
  usePlaybackShortcuts({ ready, position, totalSec, toggle, seek })

  // 現在再生中の行（停止済みかつ先頭なら出さない。重なる場合は最後の行）
  const activeLineIndex = useMemo(() => {
    if (!playing && position <= 0) return null
    let found: number | null = null
    lines.forEach((line, index) => {
      if (line.start <= position && position < line.end) found = index
    })
    return found
  }, [playing, position, lines])

  // 帯（再生位置スライダー）: クリック・ドラッグでシークする
  const trackRef = useRef<HTMLDivElement>(null)
  const seekByClientX = useCallback(
    (clientX: number) => {
      const el = trackRef.current
      if (!el || !ready || totalSec <= 0) return
      const rect = el.getBoundingClientRect()
      const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width))
      seek(ratio * totalSec)
    },
    [ready, totalSec, seek]
  )
  const handleTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (!ready) return
    e.currentTarget.setPointerCapture?.(e.pointerId)
    seekByClientX(e.clientX)
  }
  const handleTrackPointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.buttons !== 1) return
    seekByClientX(e.clientX)
  }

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
              {data.displayTitle}
            </span>
          ) : (
            <input
              className="title-edit"
              data-testid="title-input"
              defaultValue={data.displayTitle}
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
          {loading && (
            <span className="meta" data-testid="audio-loading">
              読込中…
            </span>
          )}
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
              <button
                className="ratebtn"
                data-testid="play-rate"
                aria-label="再生速度"
                onClick={cycleRate}
              >
                {rate}x
              </button>
            </div>
          )}
          <ConversationMenu data={data} />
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
      <div
        ref={trackRef}
        className="track seekable"
        data-testid="track"
        role="slider"
        aria-label="再生位置"
        aria-valuemin={0}
        aria-valuemax={Math.round(totalSec)}
        aria-valuenow={Math.round(position)}
        onPointerDown={handleTrackPointerDown}
        onPointerMove={handleTrackPointerMove}
      >
        <div className="pos" style={{ width: `${posRatio * 100}%` }} />
        <span className="knob" style={{ left: `${posRatio * 100}%` }} />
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
        activeLineIndex={activeLineIndex}
      />
      {toolbar}
    </>
  )
}

export default PostConversationView
