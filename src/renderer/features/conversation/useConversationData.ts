import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Session, SessionMark, SessionMeta } from '@shared/session'
import { mergeSessionMeta } from '@shared/session'
import type { TranscriptResult } from '@shared/transcript'
import { audioSourceIdsForPlayback, selectRepresentativeTranscripts } from '@shared/transcript'
import type { ConversationLine } from '@shared/conversation'
import { legacyToConversationLines, mergeConversation } from '@shared/conversation'
import { latestDiarizationBySource } from '@shared/diarization'
import { applySpeakers } from '@shared/speakerAssign'
import type { SpeakerTrack } from '@shared/speakerAssign'
import { defaultConversationTitle } from '@shared/conversationList'
import type { ConversationSelection } from '@renderer/features/workspace/WorkspaceContext'
import { useWorkspace } from '@renderer/features/workspace/WorkspaceContext'

/** 会話後ビューに必要なデータ一式（session/legacy を揃えた形） */
export interface ConversationData {
  /** セッションなら Session 全体（印・メモの更新に使う） */
  session: Session | null
  /** 旧形式は true（メモ・印の変更不可） */
  readOnly: boolean
  title: string
  /** タイトル未設定時の表示用タイトル（一覧と同じ「M/D HH:mm の会話」） */
  displayTitle: string
  startedAt: Date
  durationSeconds: number
  lines: ConversationLine[]
  marks: SessionMark[]
  memo: string | undefined
  /** loadAudioFile に渡す音声の相対パス */
  audioPath: string | null
  /** 同期再生する音声ソース ID 一覧（旧形式は [] = 単一ファイル読込） */
  audioSourceIds: string[]
  /** 読み込み済みの transcript（欠け補完の判定に使う。旧形式は空） */
  loadedTranscripts: TranscriptResult[]
  /** 表示対象の transcript（null=すべてマージ。旧形式は常に null） */
  activeTranscriptId: string | null
}

const toIsoDate = (iso: string): Date => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? new Date(0) : d
}

/** セッションの読み込み結果（lines は activeTranscriptId から導出するため持たない） */
interface LoadedSession {
  session: Session
  transcripts: TranscriptResult[]
  /** ソースごとの最新の話者分離結果（表示時の話者割り当て用。無ければ空） */
  speakerTracks: SpeakerTrack[]
}

/**
 * 選択中の会話データを読み込む
 *
 * session: sessions:load → 各 transcript を sessions:loadTranscript → mergeConversation
 * （activeTranscriptId を選ぶとその transcript のみを表示）
 * legacy:  transcription:load → legacyToConversationLines（閲覧専用）
 */
export function useConversationData(selection: ConversationSelection | null): {
  loading: boolean
  data: ConversationData | null
  error: string | null
  /** meta（title/memo/contextPacks）更新後に session を再反映する */
  updateSessionMeta: (meta: Partial<Pick<SessionMeta, 'title' | 'memo' | 'marks' | 'contextPacks' | 'speakerNames'>>) => Promise<void>
  /** transcript / セッション更新後に読み直す（再文字起こし・欠け補完の完了時） */
  reload: () => Promise<void>
  /** 表示する transcript を切り替える（null=すべて） */
  selectTranscript: (transcriptId: string | null) => void
  /** transcript を置き換えて永続化する（発言のインライン修正・MT-5） */
  updateTranscript: (transcript: TranscriptResult) => Promise<void>
} {
  const [loadedSession, setLoadedSession] = useState<LoadedSession | null>(null)
  const [legacyLines, setLegacyLines] = useState<ConversationData | null>(null)
  const [activeTranscriptId, setActiveTranscriptId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  // reload() で読み直すためのキー
  const [reloadKey, setReloadKey] = useState(0)

  const [resolved, setResolved] = useState<{ selection: ConversationSelection | null; reloadKey: number } | null>(null)
  const loading = !!selection && (resolved?.selection !== selection || resolved.reloadKey !== reloadKey)

  // transcript 選択は別の会話を選んだときだけリセットする。
  // reloadKey（ジョブ完了・手動リロード）では保持し、
  // 再文字起こし完了後の新 transcript 切替を巻き込まないようにする
  useEffect(() => {
    setActiveTranscriptId(null)
  }, [selection])

  useEffect(() => {
    if (!selection) {
      setLoadedSession(null)
      setLegacyLines(null)
      setResolved(null)
      setError(null)
      return
    }
    let cancelled = false
    // 同じ会話の再読込では表示・編集状態を維持する。
    if (resolved?.selection !== selection) {
      setLoadedSession(null)
      setLegacyLines(null)
    }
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
          // ソースごとの最新の話者分離を読む（表示時に発言へ割り当てる）
          const diarizationRefs = [...latestDiarizationBySource(session.diarizations ?? []).values()]
          const speakerTracks = (
            await Promise.all(
              diarizationRefs.map((ref) =>
                window.electronAPI
                  .sessionLoadDiarization(session.id, ref.id)
                  .catch(() => null)
              )
            )
          )
            .filter((d): d is NonNullable<typeof d> => d !== null)
            .map((d) => ({
              sourceId: d.sourceId,
              diarizationId: d.id,
              segments: d.segments,
              speakerCount: new Set(d.segments.map((s) => s.speaker)).size
            }))
          if (cancelled) return
          setLoadedSession({
            session,
            transcripts: transcripts.filter((t): t is TranscriptResult => t !== null),
            speakerTracks
          })
        } else {
          const file = await window.electronAPI.loadTranscriptionFile(selection.transcriptionPath)
          if (cancelled) return
          const title = selection.filename.replace(/\.[^.]+$/, '')
          setLegacyLines({
            session: null,
            readOnly: true,
            title,
            displayTitle: title,
            startedAt: toIsoDate(file.metadata?.transcribedAt ?? ''),
            durationSeconds: file.metadata?.duration ?? 0,
            lines: legacyToConversationLines(file),
            marks: [],
            memo: undefined,
            audioPath: selection.filePath,
            audioSourceIds: [],
            loadedTranscripts: [],
            activeTranscriptId: null
          })
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e))
      } finally {
        if (!cancelled) setResolved({ selection, reloadKey })
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [selection, reloadKey])

  // session データ + 選択 transcript → 表示用データ
  const data = useMemo<ConversationData | null>(() => {
    if (legacyLines) return legacyLines
    if (!loadedSession) return null
    const { session, transcripts, speakerTracks } = loadedSession
    // 「すべて」表示はソースごとの代表1本ずつ（live+post の二重表示を防ぐ）
    const shown = activeTranscriptId
      ? transcripts.filter((t) => t.id === activeTranscriptId)
      : selectRepresentativeTranscripts(transcripts)
    const title = session.meta?.title?.trim() || ''
    const startedAt = toIsoDate(session.recording.startedAt || session.createdAt)
    return {
      session,
      readOnly: false,
      title,
      displayTitle: title || defaultConversationTitle(startedAt.getTime()),
      startedAt,
      durationSeconds: session.recording.durationSeconds,
      lines: applySpeakers(
        mergeConversation(shown, session.sources),
        speakerTracks,
        session.sources,
        session.meta?.speakerNames
      ),
      marks: session.meta?.marks ?? [],
      memo: session.meta?.memo,
      audioPath: `sessions/${session.id}`,
      audioSourceIds: audioSourceIdsForPlayback(shown, session.sources),
      loadedTranscripts: transcripts,
      activeTranscriptId
    }
  }, [loadedSession, legacyLines, activeTranscriptId])

  // meta 保存の直列化と世代管理。
  // contextPacks は全体書き換えなので、同じセッションへの書き込みが並走すると
  // 完了順によって古い内容で上書きされうる。セッションごとに直列化して防ぐ。
  const saveChainsRef = useRef(new Map<string, Promise<void>>())
  // ローカル編集の版。保存完了時により新しい編集があれば、古い応答で上書きしない
  const editRevisionRef = useRef(0)
  // 最後に書き込み成功したパッチ（同一内容の重複送信を省く。失敗時は記録しない）
  const lastSavedPatchRef = useRef(new Map<string, string>())

  const updateSessionMeta = useCallback(
    async (meta: Partial<Pick<SessionMeta, 'title' | 'memo' | 'marks' | 'contextPacks' | 'speakerNames'>>) => {
      if (!selection || selection.kind !== 'session') return
      // 保存先は要求時点のセッションに固定する。会話を切り替えても保存は元の会話に完了させ、
      // 結果の表示反映だけを切り替え先に載せない
      const targetSessionId = selection.sessionId
      editRevisionRef.current += 1
      const revision = editRevisionRef.current
      // ブロック並べ替え等の操作感を損なわないよう先にローカル反映し、
      // 永続化後にサーバー側の正で上書きする
      setLoadedSession((prev) =>
        prev && prev.session.id === targetSessionId
          ? { ...prev, session: mergeSessionMeta(prev.session, meta) }
          : prev
      )
      const chain = saveChainsRef.current.get(targetSessionId) ?? Promise.resolve()
      const run = chain.catch(() => undefined).then(async () => {
        // 直前に成功した保存と同じ内容なら送らない（blur の二重発火など）
        const patchKey = JSON.stringify(meta)
        if (lastSavedPatchRef.current.get(targetSessionId) === patchKey) return
        await window.electronAPI.sessionUpdate(targetSessionId, { meta })
        lastSavedPatchRef.current.set(targetSessionId, patchKey)
        // 再読込は表示をサーバー側の正に合わせるための best-effort。
        // 書き込みは成功しているため、ここが失敗しても保存失敗にはしない
        // （失敗表示にすると、再試行が重複判定で省かれ未読込のまま成功表示になる）
        try {
          const session = await window.electronAPI.sessionLoad(targetSessionId)
          // 表示反映は同じ会話を開いていて、より新しい編集がない場合だけ
          setLoadedSession((prev) => {
            if (!prev || prev.session.id !== targetSessionId) return prev
            if (editRevisionRef.current !== revision) return prev
            return { ...prev, session }
          })
        } catch {
          // 楽観反映のままにする。次の編集やジョブ完了時の再読込で追いつく
        }
      })
      saveChainsRef.current.set(targetSessionId, run)
      try {
        await run
      } finally {
        if (saveChainsRef.current.get(targetSessionId) === run) {
          saveChainsRef.current.delete(targetSessionId)
        }
      }
    },
    [selection]
  )

  const reload = useCallback(async () => {
    setReloadKey((k) => k + 1)
  }, [])

  // 表示中セッションの文字起こしジョブが完了したら自動で読み直す
  // （欠け補完・別画面からの再文字起こしも反映される）
  const { refreshConversations } = useWorkspace()
  const sessionId = selection?.kind === 'session' ? selection.sessionId : null
  useEffect(() => {
    if (!sessionId) return
    return window.electronAPI.onTranscriptionJobUpdate((job) => {
      if (job.status !== 'completed') return
      const target = job.target
      if (
        (target.type === 'session' || target.type === 'session-fill' || target.type === 'diarize') &&
        target.sessionId === sessionId
      ) {
        void reload()
        refreshConversations()
      }
    })
  }, [sessionId, reload, refreshConversations])

  // 発言のインライン修正: 該当 transcript を置き換えて保存（MT-5）
  const updateTranscript = useCallback(
    async (transcript: TranscriptResult): Promise<void> => {
      if (!selection || selection.kind !== 'session') return
      await window.electronAPI.sessionSaveTranscript(selection.sessionId, transcript)
      setLoadedSession((prev) =>
        prev && prev.session.id === selection.sessionId
          ? {
              ...prev,
              transcripts: prev.transcripts.map((t) => (t.id === transcript.id ? transcript : t))
            }
          : prev
      )
    },
    [selection]
  )

  return { loading, data, error, updateSessionMeta, reload, selectTranscript: setActiveTranscriptId, updateTranscript }
}
