import React, { useCallback, useEffect, useState } from 'react'
import { buildIdeasPrompt, buildExplainPrompt } from '@shared/prompts'
import type { SessionMarkKind } from '@shared/session'
import { useRecordingContext } from '@renderer/features/recording/RecordingContext'
import { useWorkspace } from '@renderer/features/workspace/WorkspaceContext'
import { useActiveConversation } from './ActiveConversationContext'
import { IconStop } from '@renderer/shared/icons'
import ConversationBody from './ConversationBody'
import { TitleField, MemoField } from './ConversationHeaderMeta'
import { useSelectionToolbar } from './useSelectionToolbar'

const pad2 = (n: number): string => String(n).padStart(2, '0')

const formatElapsed = (seconds: number): string => {
  const s = Math.max(0, Math.floor(seconds))
  return `${Math.floor(s / 60)}:${pad2(s % 60)}`
}

/**
 * 中央ペイン（会話中）: 音量・経過時間・停止、ライブ本文、案を出す
 *
 * 本文・印は ActiveConversationContext（チャンク→行の変換はコンテキスト側）。
 * 停止で同じセッションを会話後ビューで開く。
 */
const LiveConversationView: React.FC = () => {
  const { recordingData, stopRecording, recordingFile } = useRecordingContext()
  const { select, refreshConversations } = useWorkspace()
  const sessionId = recordingFile?.sessionId ?? null
  const {
    lines,
    marks,
    title,
    memo,
    startedAt,
    readOnly,
    updateSessionMeta,
    addMark,
    removeMarks,
    showToast
  } = useActiveConversation()
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])

  const promptInput = {
    title,
    memo,
    startedAt: startedAt ?? recordingData.startTime,
    lines,
    marks
  }

  const { bodyRef, handleBodyMouseUp, toolbar } = useSelectionToolbar({
    lines,
    marks,
    canMark: !readOnly,
    onExplain: (text, idxs) => {
      void navigator.clipboard
        .writeText(buildExplainPrompt(promptInput, text, idxs))
        .then(() => showToast('「解説」をコピーしました'))
        .catch(() => showToast('コピーできませんでした'))
    },
    onAddMark: addMark,
    onRemoveMarks: removeMarks
  })

  const handleIdeas = (): void => {
    void navigator.clipboard
      .writeText(buildIdeasPrompt(promptInput))
      .then(() => showToast('「案を出す」をコピーしました'))
      .catch(() => showToast('コピーできませんでした'))
  }

  const handleQuickMark = useCallback(
    (kind: SessionMarkKind): void => {
      if (readOnly) return
      const end = Math.max(0, (Date.now() - recordingData.startTime.getTime()) / 1000)
      const last = lines[lines.length - 1]
      const range =
        last && Number.isFinite(last.start) && Number.isFinite(last.end)
          ? { start: last.start, end: last.end }
          : { start: Math.max(0, end - 5), end }
      addMark({ kind, ...range })
      showToast(kind === 'decision' ? '決定の印を付けました' : '重要の印を付けました')
    },
    [readOnly, recordingData.startTime, lines, addMark, showToast]
  )

  // ワンキー印: M=重要 / D=決定（入力欄フォーカス中は無効）
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
      if (e.key === 'm' || e.key === 'M') handleQuickMark('important')
      else if (e.key === 'd' || e.key === 'D') handleQuickMark('decision')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [handleQuickMark])

  const handleStop = async (): Promise<void> => {
    await stopRecording()
    refreshConversations()
    if (sessionId) {
      select({ kind: 'session', sessionId })
    }
  }

  const elapsed = (now - recordingData.startTime.getTime()) / 1000
  const level = Math.min(1, Math.max(0, recordingData.audioLevel))
  const lastError = recordingData.errors[recordingData.errors.length - 1]

  return (
    <>
      <div className="mhead">
        <div className="trow">
          <TitleField
            key={sessionId ?? 'live'}
            displayTitle={title}
            readOnly={readOnly}
            onCommit={(t) => void updateSessionMeta({ title: t })}
          />
          <span className="sp" />
          <div className="recinfo">
            <span className="volmeter" data-testid="volume-meter" aria-label="音量">
              <i style={{ width: `${level * 100}%` }} />
            </span>
            <span className="recbadge" data-testid="rec-badge">
              ● {formatElapsed(elapsed)}
            </span>
            {!readOnly && (
              <span className="quickmarks">
                <button
                  className="mkbtn"
                  data-kind="important"
                  data-testid="quickmark-important"
                  title="直近の発言に「重要」の印 (M)"
                  onClick={() => handleQuickMark('important')}
                >
                  重要
                </button>
                <button
                  className="mkbtn"
                  data-kind="decision"
                  data-testid="quickmark-decision"
                  title="直近の発言に「決定」の印 (D)"
                  onClick={() => handleQuickMark('decision')}
                >
                  決定
                </button>
              </span>
            )}
            <button className="stopbtn" data-testid="stop-recording" onClick={() => { void handleStop() }}>
              <IconStop size={11} />
              停止
            </button>
          </div>
        </div>
        {!readOnly && (
          <div>
            <MemoField
              key={sessionId ?? 'live'}
              memo={memo}
              onCommit={(m) => void updateSessionMeta({ memo: m.trim() })}
            />
          </div>
        )}
      </div>
      {lastError && (
        <div className="liveerr" data-testid="recording-error" title={lastError.message}>
          {lastError.message}
        </div>
      )}
      <div className="track">
        <div className="pos" style={{ width: '100%' }} />
      </div>
      <ConversationBody
        ref={bodyRef}
        lines={lines}
        marks={marks}
        startedAt={startedAt ?? recordingData.startTime}
        onMouseUp={handleBodyMouseUp}
        live
        autoScroll
      />
      <div className="livebar" data-testid="live-toolbar">
        <button className="ai" data-testid="ideas-button" title="直近の会話から案を出す AI 向けプロンプトをコピーします" onClick={handleIdeas}>
          案を出す
        </button>
      </div>
      {toolbar}
    </>
  )
}

export default LiveConversationView
