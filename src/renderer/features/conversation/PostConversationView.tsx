import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { markForLine } from '@shared/conversation'
import { parseSpeakerKey } from '@shared/speakerAssign'
import type { SessionMeta } from '@shared/session'
import { findHitLineIndex } from '@shared/conversationSearch'
import { buildExplainPrompt } from '@shared/prompts'
import { formatDurationClock } from '@shared/conversationList'
import ConversationBody from './ConversationBody'
import ConversationMenu from './ConversationMenu'
import { TitleField } from './ConversationHeaderMeta'
import { useSelectionToolbar } from './useSelectionToolbar'
import { useActiveConversation } from './ActiveConversationContext'
import { useWorkspace } from '@renderer/features/workspace/WorkspaceContext'
import type { ConversationData } from './useConversationData'
import { useAudioPlayback, usePlaybackShortcuts } from './useAudioPlayback'
import { IconPause, IconPlay } from '@renderer/shared/icons'

const pad2 = (n: number): string => String(n).padStart(2, '0')

const formatMeta = (d: Date): string =>
  `${d.getMonth() + 1}/${d.getDate()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`

interface PostConversationViewProps {
  data: ConversationData
  updateSessionMeta: (
    meta: Partial<Pick<SessionMeta, 'title' | 'memo' | 'speakerNames'>>
  ) => Promise<void>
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
  const { loadingMessage, showToast, selectTranscript, updateTranscript, removeMarks, addQuoteBlock } =
    useActiveConversation()
  // 発言のインライン修正（MT-5）: 編集中の行 index
  const [editingIndex, setEditingIndex] = useState<number | null>(null)
  const conversationKey = data.session?.id ?? data.audioPath ?? 'unknown'

  // 会話切替時は発言インライン編集状態もリセットする
  useEffect(() => {
    setEditingIndex(null)
  }, [conversationKey])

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
    // 引用操作は引用ブロックの SSOT へ流す（重なる既存引用のタグ更新はコンテキスト側）
    onRemoveMarks: removeMarks,
    onQuote: (range) => addQuoteBlock({ tag: 'none', ...range }),
    // 印付き行のツールバーに「▶ 再生」を出す（音声読込済みのときのみ）
    onPlayFrom: ready ? playFrom : undefined
  })

  // 検索ヒットからの行ジャンプ（MT-2）:
  // 対象会話の読込完了 → transcript 切替（必要時）→ 行を中央へスクロール＋一時ハイライト
  const { selection, pendingFocus, clearFocus } = useWorkspace()
  const focusTranscriptId = pendingFocus?.transcriptId ?? null
  useEffect(() => {
    if (loadingMessage || !pendingFocus) return
    const matches =
      (pendingFocus.kind === 'session' &&
        selection?.kind === 'session' &&
        selection.sessionId === pendingFocus.key) ||
      (pendingFocus.kind === 'legacy' &&
        selection?.kind === 'legacy' &&
        selection.filename === pendingFocus.key)
    if (!matches) {
      clearFocus()
      return
    }
    // まだ対象データを読み込んでいない
    const ready = pendingFocus.kind === 'session' ? data.session !== null : lines.length > 0
    if (!ready) return
    // ヒット元 transcript が表示されていなければ切り替える（再描画で行解決へ進む）
    if (focusTranscriptId && data.activeTranscriptId !== focusTranscriptId) {
      selectTranscript(focusTranscriptId)
      return
    }
    const index = findHitLineIndex(lines, { start: pendingFocus.start })
    if (index < 0) {
      clearFocus()
      return
    }
    const el = bodyRef.current?.querySelector(`[data-i="${index}"]`)
    if (el) {
      el.scrollIntoView?.({ block: 'center' })
      el.classList.add('search-hit')
      window.setTimeout(() => el.classList.remove('search-hit'), 2000)
      // キーボード操作・スクリーンリーダーでも移動先を把握できるよう、
      // ハイライトだけでなくフォーカス自体を行へ移す
      ;(el as HTMLElement).focus({ preventScroll: true })
    }
    clearFocus()
  }, [loadingMessage, pendingFocus, selection, data, lines, focusTranscriptId, selectTranscript, clearFocus])

  // 発言クリック: 未選択・印なし → その位置から再生
  const handleLineClick = (index: number, event: React.MouseEvent): void => {
    // ダブルクリック（編集開始）の2回目クリックでは再生しない
    if (event.detail > 1) return
    if (markForLine(lines[index], marks)) return
    // テキストをドラッグ選択中のクリック（選択解除目的）は再生しない
    if (window.getSelection()?.isCollapsed === false) return
    playFrom(lines[index].start)
  }

  // 発言のインライン修正: 対象セグメントだけ差し替えて transcript を保存
  const commitLineEdit = useCallback(
    async (index: number, text: string): Promise<void> => {
      setEditingIndex(null)
      const trimmed = text.trim()
      const line = lines[index]
      if (!line?.transcriptId || line.segmentIndex === undefined) return
      if (!trimmed || trimmed === line.text) return
      const transcript = data.loadedTranscripts.find((t) => t.id === line.transcriptId)
      if (!transcript) return
      const segments = transcript.segments.map((s, i) =>
        i === line.segmentIndex ? { ...s, text: trimmed } : s
      )
      try {
        await updateTranscript({ ...transcript, segments, edited: true })
        showToast('発言を修正しました')
      } catch {
        showToast('発言の保存に失敗しました')
      }
    },
    [lines, data.loadedTranscripts, updateTranscript, showToast]
  )

  // 話者名のリネーム: speakerKey から diarizationId と番号を取り、
  // meta.speakerNames にマージ保存する（空文字は削除＝既定名に戻す）
  const handleSpeakerRename = useCallback(
    async (speakerKey: string, name: string): Promise<void> => {
      const parsed = parseSpeakerKey(speakerKey)
      if (!parsed || !data.session) return
      const current = data.session.meta?.speakerNames ?? {}
      const forDia = { ...(current[parsed.diarizationId] ?? {}) }
      if (name) {
        forDia[String(parsed.speaker)] = name
      } else {
        delete forDia[String(parsed.speaker)]
      }
      try {
        await updateSessionMeta({ speakerNames: { ...current, [parsed.diarizationId]: forDia } })
      } catch {
        showToast('話者名の保存に失敗しました')
      }
    },
    [data.session, updateSessionMeta, showToast]
  )

  const totalSec = data.durationSeconds || duration
  const posRatio = totalSec > 0 ? Math.min(1, position / totalSec) : 0

  // 再生のキーボード操作（Space=再生/一時停止、←/→=±5秒）
  useEffect(() => {
    if (loadingMessage && playing) toggle()
  }, [loadingMessage, playing, toggle])

  usePlaybackShortcuts({ ready: ready && !loadingMessage, position, totalSec, toggle, seek })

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
          <TitleField
            key={conversationKey}
            displayTitle={data.displayTitle}
            readOnly={readOnly}
            onCommit={(title) => void updateSessionMeta({ title })}
          />
          <span className="meta">
            {formatMeta(data.startedAt)}
            {totalSec > 0 && ` · ${formatDurationClock(totalSec)}`}
          </span>
          <span className="sp" />
          <div className="play-slot">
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
                  {playing ? <IconPause size={14} /> : <IconPlay size={15} />}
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
          </div>
          <ConversationMenu data={data} />
        </div>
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
                    : m.kind === 'question'
                      ? 'var(--mark-question-dot)'
                      : m.kind === 'quote'
                        ? 'var(--mark-quote-dot)'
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
        editingIndex={editingIndex}
        onLineEditStart={readOnly ? undefined : setEditingIndex}
        onLineEditCommit={(index, text) => void commitLineEdit(index, text)}
        onLineEditCancel={() => setEditingIndex(null)}
        onSpeakerRename={readOnly ? undefined : (key, name) => void handleSpeakerRename(key, name)}
      />
      {toolbar}
    </>
  )
}

export default PostConversationView
