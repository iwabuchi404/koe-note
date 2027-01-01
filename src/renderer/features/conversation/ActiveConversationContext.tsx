import React, { createContext, useLayoutEffect, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { SessionMark } from '@shared/session'
import type { TranscriptResult } from '@shared/transcript'
import type { ConversationLine } from '@shared/conversation'
import {
  addBlock,
  createDefaultPack,
  deriveMarksFromPacks,
  duplicateBlock as duplicateBlockPure,
  moveBlock as moveBlockPure,
  moveBlockTo as moveBlockToPure,
  removeBlock as removeBlockPure,
  resolveContextPacks,
  resolveQuoteText,
  updateBlock as updateBlockPure,
  type BasePromptPresetId,
  type ContextPack,
  type MemoContextBlock,
  type MemoLabel,
  type QuoteContextBlock,
  type QuoteTag
} from '@shared/contextBlocks'
import { defaultConversationTitle } from '@shared/conversationList'
import { useWorkspace } from '@renderer/features/workspace/WorkspaceContext'
import { useRecordingContext } from '@renderer/features/recording/RecordingContext'
import { useConversationData } from './useConversationData'
import type { ConversationData } from './useConversationData'
import { useSessionContextPacks } from './useSessionContextPacks'
import { useSessionMeta } from './useSessionMeta'
import { isLiveSelection } from './liveSelection'

const overlapsRange = (a: { start: number; end: number }, b: { start: number; end: number }): boolean =>
  a.start < b.end && b.start < a.end

const sourceSpeaker = (sourceId: string | undefined): ConversationLine['speaker'] =>
  sourceId === 'microphone' ? 'me' : sourceId === 'desktop' ? 'other' : null

/**
 * 先頭パックだけを差し替えるヘルパー（Step 1 は単一パック運用）
 *
 * パック未生成（録音開始直後の読込完了前など）では既定パックを種にする。
 * ここで追加を落とすと、録音開始直後のワンキー印が消えてしまうため。
 */
const mutateFirstPack = (
  packs: ContextPack[],
  mutate: (pack: ContextPack) => ContextPack
): ContextPack[] => {
  if (packs.length === 0) return [mutate(createDefaultPack())]
  return [mutate(packs[0]), ...packs.slice(1)]
}

/** ブロック保存の状態。saved は短時間で消えるが failed は再試行まで残す */
export type BlockSaveState = 'saving' | 'saved' | 'failed'

export interface ActiveConversationValue {
  /** 会話中（ライブ表示中）か */
  loadingMessage: string | null
  live: boolean
  /** 選択中の会話データ（会話中・未選択・読込中は null） */
  data: ConversationData | null
  error: string | null
  /** 表示中の発言列（会話後はマージ済み、会話中はライブ） */
  lines: ConversationLine[]
  /** 本文ハイライト用の印。SSOT は引用ブロックで、ここは導出値 */
  marks: SessionMark[]
  title: string
  memo: string | undefined
  startedAt: Date | null
  /** 印・メモ・タイトル編集不可（旧形式・未選択） */
  readOnly: boolean
  updateSessionMeta: (meta: {
    title?: string
    memo?: string
  }) => Promise<void>
  /** 右ペインのコンテキストノート先頭パック（未選択・旧形式以外で利用可能） */
  activePack: ContextPack | null
  /** ベース用途・カスタム指示・全文添付の更新 */
  updateActivePack: (patch: {
    basePromptPreset?: BasePromptPresetId
    customPrompt?: string
    includeFullTranscript?: boolean
  }) => void
  /** 引用ブロックの追加。重なる既存引用があるときはタグの更新になる */
  addQuoteBlock: (input: { tag: QuoteTag; start: number; end: number }) => void
  /** 空のメモブロックを末尾へ追加し id を返す（即フォーカス用）。不可時は null */
  addMemoBlock: (label?: MemoLabel, atSeconds?: number) => string | null
  updateBlock: (
    id: string,
    patch: Partial<Pick<MemoContextBlock, 'text' | 'label'>> & Partial<Pick<QuoteContextBlock, 'note' | 'tag'>>
  ) => void
  moveBlock: (id: string, direction: -1 | 1) => void
  /** DnD 用の任意位置移動（index は除去後基準） */
  reorderBlock: (id: string, index: number) => void
  duplicateBlock: (id: string) => void
  removeBlock: (id: string) => void
  /** 範囲に重なる引用ブロックを外す（互換 API） */
  removeMarks: (range: { start: number; end: number }) => void
  /** 中央本文の該当行へスクロール（右ペインからのジャンプ用） */
  scrollToLine: (index: number) => void
  /** ブロック単位の保存状態（会話後の永続化のみ。キー不在=保存要求なし） */
  blockSaveStates: Record<string, BlockSaveState>
  /** 失敗したブロック保存の再試行。現在の内容で保存し直す */
  retryBlockSave: (blockId: string) => void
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
 * 中央・右が別々に sessionLoad すると印・ブロックの更新が同期しないため、
 * ここを唯一のデータソースにする。
 * 印（marks）は引用ブロックから導出する派生値で、SSOT は meta.contextPacks。
 */
export const ActiveConversationProvider: React.FC<{ children: React.ReactNode }> = ({
  children
}) => {
  const { selection, refreshConversations } = useWorkspace()
  const { isRecording, recordingData, recordingFile, phase, protectedSessionId, saveHealth } = useRecordingContext()
  const live = isLiveSelection(isRecording, selection, recordingFile?.sessionId ?? null)
  const saving = (phase === 'stopping' || phase === 'finalizing') &&
    selection?.kind === 'session' && selection.sessionId === protectedSessionId
  // 録音の確定後にだけ保存済み会話を取得する。別の会話は録音中も閲覧できる。
  const post = useConversationData(live || saving ? null : selection)
  const sessionId = isRecording ? recordingFile?.sessionId ?? null : null
  const livePacks = useSessionContextPacks(sessionId)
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

  // 録音はバックグラウンド進行。ライブ表示にするのは「録音中セッションを選択中」のときだけで、
  // 過去の会話を選んでいる間は会話後ビューを開ける（録音は継続する）
  const data = live ? null : post.data
  const lines = live ? liveLines : data?.lines ?? []
  const readOnly = live ? sessionId === null : (data?.readOnly ?? true)

  // コンテキストノートのパック列（Step 1 は先頭のみ操作）
  const packs = useMemo<ContextPack[]>(() => {
    if (live) return livePacks.packs
    if (!data?.session) return []
    return resolveContextPacks(data.session.meta)
  }, [live, livePacks.packs, data?.session])

  const activePack = packs[0] ?? null

  // 印は引用ブロックから導出する（本文ハイライト・帯・プロンプト共通の SSOT）
  const marks = useMemo(() => deriveMarksFromPacks(packs), [packs])

  // ブロック単位の保存状態。gen は編集のたびに進み、
  // 完了時に gen が変わっていなければその保存で確定したとみなす。
  // 会話を切り替えても消さない: 未保存の内容はセッション単位で復帰するため、
  // 失敗表示は切り替え後も意味を持つ（A1）。
  // 直列化はセッション単位なので、成功による失敗表示の解除も同じセッションに限る
  const [blockSaveStates, setBlockSaveStates] = useState<
    Record<string, { state: BlockSaveState; sessionId: string }>
  >({})
  const blockSaveGenRef = useRef(new Map<string, number>())

  const trackBlockSave = useCallback((blockId: string, save: Promise<void>, sessionId: string): void => {
    const gen = (blockSaveGenRef.current.get(blockId) ?? 0) + 1
    blockSaveGenRef.current.set(blockId, gen)
    setBlockSaveStates((prev) => ({ ...prev, [blockId]: { state: 'saving', sessionId } }))
    save.then(
      () => {
        // 保存はセッション単位で直列化されているため、同じセッションでは
        // この成功でそれより前の編集はすべてディスクに乗っている。
        // 先行する失敗表示は内容が救済済みなので消す（他セッションの分は消さない）
        setBlockSaveStates((prev) => {
          const next = Object.fromEntries(
            Object.entries(prev).filter(
              ([, entry]) => !(entry.state === 'failed' && entry.sessionId === sessionId)
            )
          )
          if (blockSaveGenRef.current.get(blockId) !== gen) return next
          return { ...next, [blockId]: { state: 'saved', sessionId } }
        })
        // 成功表示だけは短時間で消す。失敗は入力を守るため残す
        setTimeout(() => {
          if (blockSaveGenRef.current.get(blockId) !== gen) return
          setBlockSaveStates((prev) => {
            if (prev[blockId]?.state !== 'saved') return prev
            const next = { ...prev }
            delete next[blockId]
            return next
          })
        }, 2500)
      },
      () => {
        if (blockSaveGenRef.current.get(blockId) !== gen) return
        setBlockSaveStates((prev) => ({ ...prev, [blockId]: { state: 'failed', sessionId } }))
      }
    )
  }, [])

  // セッション単位の編集状態。最新の mutation 内容と版・未保存の編集に関わる
  // ブロックを保持し、最新の保存が成功したときだけ手放す。会話の切り替えで破棄しない（A1）:
  // 保存失敗の確定が切り替えより遅れても、戻ったときに正しい内容へ復帰できる
  interface SessionEditState {
    packs: ContextPack[]
    revision: number
    // 未保存の編集に関わったブロックの累積。失敗の確定を待たずに mutation 時点で
    // 記録する: 復帰時の再保存がこれらの表示を引き継ぐため、完了待ちの保存が
    // 遅れて失敗しても再保存の成否で表示が更新される
    blockIds: Set<string>
  }
  const sessionEditsRef = useRef(new Map<string, SessionEditState>())
  const editRevisionRef = useRef(0)

  // 会話後パックの永続化。contextPacks と導出 marks を同じパッチで書き、
  // session.json を直接読む経路（検索等）とも整合させる
  // 連続した編集は React の再描画を待たずに次の mutation が走りうるため、
  // render 時点の data ではなくセッション単位の最新編集状態を基にする
  const mutatePostPacks = useCallback(
    (
      mutator: (packs: ContextPack[]) => ContextPack[],
      affectedBlockIds: string[] = []
    ): Promise<void> | null => {
      if (!data?.session || data.readOnly) return null
      const sid = data.session.id
      const base = sessionEditsRef.current.get(sid)?.packs ?? resolveContextPacks(data.session.meta)
      const next = mutator(base)
      editRevisionRef.current += 1
      const revision = editRevisionRef.current
      const blockIds = new Set(sessionEditsRef.current.get(sid)?.blockIds ?? [])
      for (const id of affectedBlockIds) blockIds.add(id)
      sessionEditsRef.current.set(sid, { packs: next, revision, blockIds })
      const save = post.updateSessionMeta({ contextPacks: next, marks: deriveMarksFromPacks(next) })
      // 成否の管理はビューの状態（会話切り替え）に関係なく行う。
      // 保存はセッション単位で直列化されているため、成功すればそれより前の内容は
      // すべてディスクに乗っている
      save.then(
        () => {
          // 最新の編集の保存が成功したときだけ手放す。
          // より新しい編集が進行中なら、それ自身の保存が成否を確定させる
          const entry = sessionEditsRef.current.get(sid)
          if (entry?.revision === revision) sessionEditsRef.current.delete(sid)
        },
        // 失敗時に記録するものはない: 編集に関わるブロックは mutation 時点で
        // 記録済みで、エントリは成功するまで残る。表示の更新は trackBlockSave が行う
        () => {}
      )
      for (const id of affectedBlockIds) trackBlockSave(id, save, sid)
      return save
    },
    [data, post, trackBlockSave]
  )

  // 編集状態の残る会話へ戻ってきたとき、内容を復帰して保存を確定させる。
  // 完了待ち・失敗のどちらでも発行する: 完了待ちなら直列化で後続に乗り、
  // 失敗していればそのまま再試行になる（成功済みなら重複判定で省かれる）。
  // 関わったブロックすべてを追跡対象にするため、先行する保存の遅延失敗は
  // 世代照合で表示に出ず、この再保存の成否が表示を決める。
  // 発火は会話を開いたときだけに制限する（再試行の失敗でループさせない）
  useEffect(() => {
    const sid = data?.session?.id
    if (!sid || live || data?.readOnly) return
    const entry = sessionEditsRef.current.get(sid)
    if (!entry) return
    mutatePostPacks((packs) => packs, [...entry.blockIds])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.session?.id])

  const mutatePacks = useCallback(
    (
      mutator: (packs: ContextPack[]) => ContextPack[],
      affectedBlockIds: string[] = []
    ): Promise<void> | null => {
      if (live) {
        livePacks.mutatePacks(mutator)
        return null
      }
      return mutatePostPacks(mutator, affectedBlockIds)
    },
    [live, livePacks, mutatePostPacks]
  )

  // 失敗した保存の再試行。永続化はパック全体の書き換えなので、
  // 現在の内容をそのまま保存し直せば対象ブロックの最新テキストも含まれる
  const retryBlockSave = useCallback(
    (blockId: string): void => {
      mutatePostPacks((packs) => packs, [blockId])
    },
    [mutatePostPacks]
  )

  const linesRef = useRef<ConversationLine[]>(lines)
  linesRef.current = lines

  const addQuoteBlock = useCallback(
    (input: { tag: QuoteTag; start: number; end: number }): void => {
      if (readOnly) return
      mutatePacks((packs) =>
        mutateFirstPack(packs, (pack) => {
          // 重なる既存引用があるときはタグの更新（1行1印の踏襲）
          const existing = pack.blocks.find(
            (b): b is QuoteContextBlock => b.type === 'quote' && overlapsRange(b, input)
          )
          if (existing) {
            return { ...pack, blocks: updateBlockPure(pack.blocks, existing.id, { tag: input.tag }) }
          }
          const probe: QuoteContextBlock = {
            id: crypto.randomUUID(),
            type: 'quote',
            tag: input.tag,
            start: input.start,
            end: input.end,
            createdAt: new Date().toISOString()
          }
          // 退避用テキスト: 現在の行から解決できる範囲をスナップショットする
          const resolved = resolveQuoteText(probe, linesRef.current)
          const block: QuoteContextBlock = resolved.text
            ? { ...probe, fallbackText: resolved.text }
            : probe
          return { ...pack, blocks: addBlock(pack.blocks, block) }
        })
      )
    },
    [readOnly, mutatePacks]
  )

  const addMemoBlock = useCallback(
    (label: MemoLabel = 'note', atSeconds?: number): string | null => {
      if (readOnly) return null
      const id = crypto.randomUUID()
      mutatePacks(
        (packs) =>
          mutateFirstPack(packs, (pack) => ({
            ...pack,
            blocks: addBlock(pack.blocks, {
              id,
              type: 'memo',
              label,
              text: '',
              ...(atSeconds !== undefined ? { atSeconds } : {}),
              createdAt: new Date().toISOString()
            })
          })),
        [id]
      )
      return id
    },
    [readOnly, mutatePacks]
  )

  const updateBlock = useCallback(
    (
      id: string,
      patch: Partial<Pick<MemoContextBlock, 'text' | 'label'>> & Partial<Pick<QuoteContextBlock, 'note' | 'tag'>>
    ): void => {
      if (readOnly) return
      mutatePacks(
        (packs) =>
          mutateFirstPack(packs, (pack) => ({ ...pack, blocks: updateBlockPure(pack.blocks, id, patch) })),
        [id]
      )
    },
    [readOnly, mutatePacks]
  )

  const moveBlock = useCallback(
    (id: string, direction: -1 | 1): void => {
      if (readOnly) return
      mutatePacks((packs) =>
        mutateFirstPack(packs, (pack) => ({ ...pack, blocks: moveBlockPure(pack.blocks, id, direction) }))
      )
    },
    [readOnly, mutatePacks]
  )

  const reorderBlock = useCallback(
    (id: string, index: number): void => {
      if (readOnly) return
      mutatePacks((packs) =>
        mutateFirstPack(packs, (pack) => ({ ...pack, blocks: moveBlockToPure(pack.blocks, id, index) }))
      )
    },
    [readOnly, mutatePacks]
  )

  const duplicateBlock = useCallback(
    (id: string): void => {
      if (readOnly) return
      mutatePacks((packs) =>
        mutateFirstPack(packs, (pack) => ({
          ...pack,
          blocks: duplicateBlockPure(pack.blocks, id, crypto.randomUUID())
        }))
      )
    },
    [readOnly, mutatePacks]
  )

  const removeBlock = useCallback(
    (id: string): void => {
      if (readOnly) return
      mutatePacks((packs) =>
        mutateFirstPack(packs, (pack) => ({ ...pack, blocks: removeBlockPure(pack.blocks, id) }))
      )
    },
    [readOnly, mutatePacks]
  )

  const updateActivePack = useCallback(
    (patch: {
      basePromptPreset?: BasePromptPresetId
      customPrompt?: string
      includeFullTranscript?: boolean
    }): void => {
      if (readOnly) return
      mutatePacks((packs) => mutateFirstPack(packs, (pack) => ({ ...pack, ...patch })))
    },
    [readOnly, mutatePacks]
  )

  const updateSessionMeta = useCallback(
    async (meta: { title?: string; memo?: string }): Promise<void> => {
      if (live) {
        // 会話中も当該セッションの title/memo を永続化
        liveMeta.update({ title: meta.title, memo: meta.memo })
        if (meta.title !== undefined) refreshConversations()
        return
      }
      await post.updateSessionMeta(meta)
    },
    [live, liveMeta, post, refreshConversations]
  )

  // 互換 API: 範囲に重なる引用ブロックを外す
  const removeMarks = useCallback(
    (range: { start: number; end: number }): void => {
      if (readOnly) return
      mutatePacks((packs) =>
        mutateFirstPack(packs, (pack) => ({
          ...pack,
          blocks: pack.blocks.filter(
            (b) => !(b.type === 'quote' && overlapsRange(b, range))
          )
        }))
      )
    },
    [readOnly, mutatePacks]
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

  // ContextPane へは表示中セッションの分だけを単純な形で出す
  const visibleBlockSaveStates: Record<string, BlockSaveState> = {}
  for (const [id, entry] of Object.entries(blockSaveStates)) {
    if (entry.sessionId === data?.session?.id) visibleBlockSaveStates[id] = entry.state
  }

  const value: ActiveConversationValue = {
    loadingMessage: null,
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
    activePack,
    updateActivePack,
    addQuoteBlock,
    addMemoBlock,
    updateBlock,
    moveBlock,
    reorderBlock,
    duplicateBlock,
    removeBlock,
    removeMarks,
    scrollToLine,
    blockSaveStates: visibleBlockSaveStates,
    retryBlockSave,
    toast,
    showToast,
    selectTranscript: post.selectTranscript,
    reloadConversation: post.reload,
    updateTranscript: post.updateTranscript
  }

  // 確定済みの表示を中央・右ペインで一緒に保持する。保存先を決める
  // データには使わず、読み込み中は両ペインの入力を止める。
  const lastView = useRef<ActiveConversationValue | null>(null)
  let loadingMessage: string | null = null
  if (phase === 'starting') loadingMessage = '会話を開始しています…'
  else if (saving) {
    loadingMessage = saveHealth === 'actionRequired' ? '保存先を確認してください' : '録音を保存しています…'
  } else if (post.loading) loadingMessage = '会話を読み込んでいます…'
  useLayoutEffect(() => {
    if (!loadingMessage) lastView.current = live || data ? value : null
  })
  const displayed = loadingMessage
    ? { ...(lastView.current ?? value), loadingMessage, error: null }
    : value

  return (
    <ActiveConversationContext.Provider value={displayed}>
      {children}
    </ActiveConversationContext.Provider>
  )
}
