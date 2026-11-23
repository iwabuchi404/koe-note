import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ConversationLine } from '@shared/conversation'
import { buildIdeasPrompt, buildExplainPrompt } from '@shared/prompts'
import { useRecordingContext } from '@renderer/features/recording/RecordingContext'
import { useWorkspace } from '@renderer/features/workspace/WorkspaceContext'
import ConversationBody from './ConversationBody'
import { useSelectionToolbar } from './useSelectionToolbar'
import { useSessionMarks } from './useSessionMarks'

const pad2 = (n: number): string => String(n).padStart(2, '0')

const formatElapsed = (seconds: number): string => {
  const s = Math.max(0, Math.floor(seconds))
  return `${Math.floor(s / 60)}:${pad2(s % 60)}`
}

const formatTitleDate = (date: Date): string =>
  `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`

const sourceSpeaker = (sourceId: string | undefined): ConversationLine['speaker'] =>
  sourceId === 'microphone' ? 'me' : sourceId === 'desktop' ? 'other' : null

/**
 * 中央ペイン（会話中）: 音量・経過時間・終了、ライブ本文、案を出す
 *
 * 本文は録音チャンクの transcriptionText を時刻順に並べる。
 * 終了で同じセッションを会話後ビューで開く。
 */
const LiveConversationView: React.FC = () => {
  const { recordingData, stopRecording, recordingFile } = useRecordingContext()
  const { select, refreshConversations } = useWorkspace()
  const sessionId = recordingFile?.sessionId ?? null
  const { marks, addMark, removeMarks } = useSessionMarks(sessionId)
  const [now, setNow] = useState(() => Date.now())
  const [toast, setToast] = useState<string | null>(null)
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])

  const showToast = useCallback((message: string) => {
    setToast(message)
    if (toastTimer.current) clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(null), 2000)
  }, [])

  // 録音チャンクの文字起こしテキストを会話行に変換（時刻順）
  const lines = useMemo<ConversationLine[]>(() => {
    const start = recordingData.startTime.getTime()
    const chunkDur = recordingData.recordingSettings.chunkDuration || 5
    return recordingData.chunks
      .filter((c) => c.transcriptionText && c.transcriptionText.trim().length > 0)
      .map((c) => {
        const offset = Math.max(0, (c.timestamp.getTime() - start) / 1000)
        return {
          start: offset,
          end: offset + chunkDur,
          text: c.transcriptionText!.trim(),
          speaker: sourceSpeaker(c.sourceId),
          sourceId: c.sourceId ?? ''
        }
      })
      .sort((a, b) => a.start - b.start)
  }, [recordingData.chunks, recordingData.startTime, recordingData.recordingSettings.chunkDuration])

  const promptInput = {
    title: '',
    memo: undefined,
    startedAt: recordingData.startTime,
    lines,
    marks
  }

  const { bodyRef, handleBodyMouseUp, toolbar } = useSelectionToolbar({
    lines,
    marks,
    canMark: sessionId !== null,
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

  const handleStop = async (): Promise<void> => {
    await stopRecording()
    refreshConversations()
    if (sessionId) {
      select({ kind: 'session', sessionId })
    }
  }

  const elapsed = (now - recordingData.startTime.getTime()) / 1000
  const level = Math.min(1, Math.max(0, recordingData.audioLevel))

  return (
    <>
      <div className="mhead">
        <div className="trow">
          <span className="title">{formatTitleDate(recordingData.startTime)}</span>
          <span className="sp" />
          <div className="recinfo">
            <span className="volmeter" data-testid="volume-meter" aria-label="音量">
              <i style={{ width: `${level * 100}%` }} />
            </span>
            <span className="recbadge" data-testid="rec-badge">
              ● {formatElapsed(elapsed)}
            </span>
            <button className="stopbtn" data-testid="stop-recording" onClick={() => { void handleStop() }}>
              終了
            </button>
          </div>
        </div>
      </div>
      <div className="track">
        <div className="pos" style={{ width: '100%' }} />
      </div>
      <ConversationBody
        ref={bodyRef}
        lines={lines}
        marks={marks}
        startedAt={recordingData.startTime}
        onMouseUp={handleBodyMouseUp}
        live
        autoScroll
      />
      <div className="livebar" data-testid="live-toolbar">
        <button className="ai" data-testid="ideas-button" onClick={handleIdeas}>
          案を出す
        </button>
      </div>
      {toolbar}
      {toast && (
        <div className="toast" data-testid="toast">
          {toast}
        </div>
      )}
    </>
  )
}

export default LiveConversationView
