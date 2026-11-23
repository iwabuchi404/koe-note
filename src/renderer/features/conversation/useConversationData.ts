import { useCallback, useEffect, useState } from 'react'
import type { Session, SessionMark, SessionMeta } from '@shared/session'
import type { ConversationLine } from '@shared/conversation'
import { legacyToConversationLines, mergeConversation } from '@shared/conversation'
import type { ConversationSelection } from '@renderer/features/workspace/WorkspaceContext'

/** 会話後ビューに必要なデータ一式（session/legacy を揃えた形） */
export interface ConversationData {
  /** セッションなら Session 全体（印・メモの更新に使う） */
  session: Session | null
  /** 旧形式は true（メモ・印の変更不可） */
  readOnly: boolean
  title: string
  startedAt: Date
  durationSeconds: number
  lines: ConversationLine[]
  marks: SessionMark[]
  memo: string | undefined
  /** loadAudioFile に渡す音声の相対パス */
  audioPath: string | null
}

const toIsoDate = (iso: string): Date => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? new Date(0) : d
}

/**
 * 選択中の会話データを読み込む
 *
 * session: sessions:load → 各 transcript を sessions:loadTranscript → mergeConversation
 * legacy:  transcription:load → legacyToConversationLines（閲覧専用）
 */
export function useConversationData(selection: ConversationSelection | null): {
  data: ConversationData | null
  error: string | null
  /** meta（title/memo/marks）更新後に session を再反映する */
  updateSessionMeta: (meta: Partial<Pick<SessionMeta, 'title' | 'memo' | 'marks'>>) => Promise<void>
} {
  const [data, setData] = useState<ConversationData | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!selection) {
      setData(null)
      setError(null)
      return
    }
    let cancelled = false
    setData(null)
    setError(null)

    const load = async (): Promise<void> => {
      try {
        if (selection.kind === 'session') {
          const session = await window.electronAPI.sessionLoad(selection.sessionId)
          const transcripts = await Promise.all(
            session.transcripts.map((ref) =>
              window.electronAPI
                .sessionLoadTranscript(session.id, ref.id)
                .catch(() => null)
            )
          )
          const lines = mergeConversation(
            transcripts.filter((t) => t !== null),
            session.sources
          )
          if (cancelled) return
          const startedAt = toIsoDate(session.recording.startedAt || session.createdAt)
          setData({
            session,
            readOnly: false,
            title: session.meta?.title?.trim() || '',
            startedAt,
            durationSeconds: session.recording.durationSeconds,
            lines,
            marks: session.meta?.marks ?? [],
            memo: session.meta?.memo,
            audioPath: `sessions/${session.id}`
          })
        } else {
          const file = await window.electronAPI.loadTranscriptionFile(selection.transcriptionPath)
          if (cancelled) return
          const legacyTitle = selection.filename.replace(/\.[^.]+$/, '')
          setData({
            session: null,
            readOnly: true,
            title: legacyTitle,
            startedAt: toIsoDate(file.metadata?.transcribedAt ?? ''),
            durationSeconds: file.metadata?.duration ?? 0,
            lines: legacyToConversationLines(file),
            marks: [],
            memo: undefined,
            audioPath: selection.filePath
          })
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e))
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [selection])

  const updateSessionMeta = useCallback(
    async (meta: Partial<Pick<SessionMeta, 'title' | 'memo' | 'marks'>>) => {
      if (!selection || selection.kind !== 'session') return
      await window.electronAPI.sessionUpdate(selection.sessionId, { meta })
      const session = await window.electronAPI.sessionLoad(selection.sessionId)
      setData((prev) =>
        prev && prev.session
          ? {
              ...prev,
              session,
              title: session.meta?.title?.trim() ?? '',
              memo: session.meta?.memo,
              marks: session.meta?.marks ?? []
            }
          : prev
      )
    },
    [selection]
  )

  return { data, error, updateSessionMeta }
}
