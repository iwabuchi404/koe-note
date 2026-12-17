import React, { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react'
import type { SessionMark, SessionMarkKind } from '@shared/session'
import type { TranscriptResult } from '@shared/transcript'
import type { ConversationLine } from '@shared/conversation'
import { defaultConversationTitle } from '@shared/conversationList'
import { useWorkspace } from '@renderer/features/workspace/WorkspaceContext'
import { useRecordingContext } from '@renderer/features/recording/RecordingContext'
import { useConversationData } from './useConversationData'
import type { ConversationData } from './useConversationData'
import { useSessionMarks } from './useSessionMarks'
import { useSessionMeta } from './useSessionMeta'

const overlaps = (m: SessionMark, range: { start: number; end: number }): boolean =>
  range.start < m.end && m.start < range.end

const sourceSpeaker = (sourceId: string | undefined): ConversationLine['speaker'] =>
  sourceId === 'microphone' ? 'me' : sourceId === 'desktop' ? 'other' : null

export interface ActiveConversationValue {
  /** 会話中（ライブ表示中）か */
  live: boolean
  /** 選択中の会話データ（会話中・未選択・読込中は null） */
  data: ConversationData | null
  error: string | null
  /** 表示中の発言列（会話後はマージ済み、会話中はライブ） */
  lines: ConversationLine[]
  marks: SessionMark[]
  title: string
  memo: string | undefined
  startedAt: Date | null
  /** 印・メモ・タイトル編集不可（旧形式・未選択） */
  readOnly: boolean
  updateSessionMeta: (meta: {
    title?: string
    memo?: string
    marks?: SessionMark[]
  }) => Promise<void>
  addMark: (mark: { kind: SessionMarkKind; start: number; end: number }) => void
  removeMarks: (range: { start: number; end: number }) => void
  /** 中央本文の該当行へスクロール（記録パネルからのジャンプ用） */
  scrollToLine: (index: number) => void
  /** コピー結果のトースト（中央ペイン上部に2秒表示） */
  toast: string | null
  showToast: (message: string) => void
  /** 表示する transcript を切り替える（null=すべて。セッションのみ） */
  selectTranscript: (transcriptId: string | null) => void
  /** 選択中の会話を読み直す（再文字起こし・欠け補完の反映用） */
  reloadConversation: () => Promise<void>
  /** transcript を置き換えて永続化する（発言のインライン修正・MT-5。セッションのみ） */
  updateTranscript: (transcript: TranscriptResult) => Promise<void>
}

const ActiveConversationContext = createContext<ActiveConversationValue | null>(null)

export const useActiveConversation = (): ActiveConversationValue => {
  const ctx = useContext(ActiveConversationContext)
  if (!ctx) throw new Error('useActiveConversation must be used within ActiveConversationProvider')
  return ctx
}

/**
 * 表示中の会話（選択中 or 録音中）を中央・右ペインで共有する
 *
 * 中央・右が別々に sessionLoad すると印の更新が同期しないため、
 * ここを唯一のデータソースにする。
 */
export const ActiveConversationProvider: React.FC<{ children: React.ReactNode }> = ({
  children
}) => {
  const { selection, refreshConversations } = useWorkspace()
  const { isRecording, recordingData, recordingFile } = useRecordingContext()
  const post = useConversationData(selection)
  const sessionId = isRecording ? recordingFile?.sessionId ?? null : null
  const liveMarks = useSessionMarks(sessionId)
  const liveMeta = useSessionMeta(sessionId)

  // 会話中: 録音チャンクの文字起こしテキストを時刻順の会話行に変換
  const liveLines = useMemo<ConversationLine[]>(() => {
    const start = recordingData.startTime.getTime()
    const chunkDur = recordingData.recordingSettings.chunkDuration || 5
    return recordingData.chunks
      .filter((c) => c.transcriptionText && c.transcriptionText.trim().length > 0)
      .map((c) => {
        // SD-3: 無音切りの可変長チャンクでは実測の offset/duration を優先し、
        // ライブ行の時刻と録音中 M/D 印がズレないようにする。
        // 未指定（旧来の固定長モック等）のみ従来計算へフォールバック
        const offset = c.offsetSeconds ?? Math.max(0, (c.timestamp.getTime() - start) / 1000)
        const dur = c.durationSeconds ?? chunkDur
        return {
          start: offset,
          end: offset + dur,
          text: c.transcriptionText!.trim(),
          speaker: sourceSpeaker(c.sourceId),
          sourceId: c.sourceId ?? ''
        }
      })
      .sort((a, b) => a.start - b.start)
  }, [recordingData.chunks, recordingData.startTime, recordingData.recordingSettings.chunkDuration])

  const live = isRecording
  const data = live ? null : post.data
  const lines = live ? liveLines : data?.lines ?? []
  const marks = live ? liveMarks.marks : data?.marks ?? []
  const readOnly = live ? sessionId === null : (data?.readOnly ?? true)

  const updateSessionMeta = useCallback(
    async (meta: { title?: string; memo?: string; marks?: SessionMark[] }): Promise<void> => {
      if (live) {
        // 会話中も当該セッションの title/memo を永続化（marks は useSessionMarks 側）
        liveMeta.update({ title: meta.title, memo: meta.memo })
        if (meta.title !== undefined) refreshConversations()
        return
      }
      await post.updateSessionMeta(meta)
    },
    [live, liveMeta, post, refreshConversations]
  )

  const addMark = useCallback(
    (mark: { kind: SessionMarkKind; start: number; end: number }): void => {
      if (live) {
        liveMarks.addMark(mark)
        return
      }
      if (!data || data.readOnly) return
      // 1行1印: 対象に重なる既存の印は置き換える
      const next = [
        ...data.marks.filter((m) => !overlaps(m, mark)),
        { ...mark, id: crypto.randomUUID() }
      ]
      void post.updateSessionMeta({ marks: next })
    },
    [live, liveMarks, data, post]
  )

  const removeMarks = useCallback(
    (range: { start: number; end: number }): void => {
      if (live) {
        liveMarks.removeMarks(range)
        return
      }
      if (!data || data.readOnly) return
      void post.updateSessionMeta({ marks: data.marks.filter((m) => !overlaps(m, range)) })
    },
    [live, liveMarks, data, post]
  )

  const scrollToLine = useCallback((index: number): void => {
    document
      .querySelector(`.body .ln[data-i="${index}"]`)
      ?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [])

  const [toast, setToast] = useState<string | null>(null)
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const showToast = useCallback((message: string): void => {
    setToast(message)
    if (toastTimer.current) clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(null), 2000)
  }, [])

  const value: ActiveConversationValue = {
    live,
    data,
    error: live ? null : post.error,
    lines,
    marks,
    // 未設定タイトルは一覧と同じ生成値を使う（ヘッダー・プロンプト共通）
    title: live
      ? liveMeta.title || defaultConversationTitle(recordingData.startTime.getTime())
      : data?.displayTitle ?? '',
    memo: live ? liveMeta.memo : data?.memo,
    startedAt: live ? recordingData.startTime : data?.startedAt ?? null,
    readOnly,
    updateSessionMeta,
    addMark,
    removeMarks,
    scrollToLine,
    toast,
    showToast,
    selectTranscript: post.selectTranscript,
    reloadConversation: post.reload,
    updateTranscript: post.updateTranscript
  }

  return (
    <ActiveConversationContext.Provider value={value}>
      {children}
    </ActiveConversationContext.Provider>
  )
}
