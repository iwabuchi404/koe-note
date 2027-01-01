import LoadingOverlay from '@renderer/shared/LoadingOverlay'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  BASE_PROMPT_PRESET_LABEL,
  createDefaultPack,
  moveBlockTo,
  type BasePromptPresetId,
  type MemoLabel,
  type QuoteTag
} from '@shared/contextBlocks'
import { buildContextPackPrompt } from '@shared/prompts'
import { useActiveConversation } from './ActiveConversationContext'
import QuoteBlockCard from './QuoteBlockCard'
import MemoBlockCard from './MemoBlockCard'
import NoteCopyBar from './NoteCopyBar'

/** 種別バッジの循環順（クリックで次へ進む。タグなし→重要→決定→疑問→タグなし） */
const QUOTE_TAG_CYCLE: QuoteTag[] = ['none', 'important', 'decision', 'question']
const MEMO_LABEL_CYCLE: MemoLabel[] = ['note', 'correction', 'context']

const nextInCycle = <T,>(cycle: T[], current: T): T =>
  cycle[(cycle.indexOf(current) + 1) % cycle.length]

/**
 * 右ペイン: ノート（旧「コンテキスト」パネルの簡素化）
 *
 * 引用ブロック・メモブロックの一覧が主役。コピー設定（用途・全文添付・
 * カスタム指示・プレビュー）は下部のコピーバーの ▾ メニューと
 * オーバーレイシートに集約し、常時表示はステータス行のみにする。
 * ブロック操作の SSOT は ActiveConversationContext。
 */
const ContextPane: React.FC = () => {
  const {
    data,
    loadingMessage,
    lines,
    marks,
    title,
    memo,
    startedAt,
    live,
    readOnly,
    activePack,
    updateActivePack,
    addMemoBlock,
    updateBlock,
    moveBlock,
    reorderBlock,
    duplicateBlock,
    removeBlock,
    scrollToLine,
    blockSaveStates,
    retryBlockSave,
    showToast
  } = useActiveConversation()

  // 旧形式などセッションが無い場合は編集できないが、
  // ベース切替・プレビュー・コピーを使えるようローカル既定パックにフォールバックする
  const pack = useMemo(
    () => activePack ?? (lines.length > 0 ? createDefaultPack() : null),
    [activePack, lines.length]
  )
  const blocks = useMemo(() => pack?.blocks ?? [], [pack])

  // ベース用途と全文添付はローカル state を介し、readOnly（旧形式）でも
  // コピー内容に反映できるようにする（永続化は updateActivePack 側で no-op になる）
  const [preset, setPreset] = useState<BasePromptPresetId>(activePack?.basePromptPreset ?? 'summary')
  const [includeFull, setIncludeFull] = useState(activePack?.includeFullTranscript !== false)
  useEffect(() => {
    setPreset(activePack?.basePromptPreset ?? 'summary')
    setIncludeFull(activePack?.includeFullTranscript !== false)
  }, [activePack?.basePromptPreset, activePack?.includeFullTranscript])

  // 新規メモ追加直後のフォーカス対象
  const [focusBlockId, setFocusBlockId] = useState<string | null>(null)

  const promptInput = useMemo(
    () => ({
      title,
      memo,
      startedAt: startedAt ?? new Date(),
      lines,
      marks
    }),
    [title, memo, startedAt, lines, marks]
  )

  // コピー・プレビューに使う実効パック（ローカル選択を反映）
  const effectivePack = useMemo(() => {
    if (!pack) return null
    return { ...pack, basePromptPreset: preset, includeFullTranscript: includeFull }
  }, [pack, preset, includeFull])

  const previewText = useMemo(
    () => (effectivePack ? buildContextPackPrompt(effectivePack, promptInput) : ''),
    [effectivePack, promptInput]
  )

  const handleAddMemo = (): void => {
    // 録音中は経過秒を関連時刻として付ける
    const atSeconds =
      live && startedAt ? Math.max(0, (Date.now() - startedAt.getTime()) / 1000) : undefined
    const id = addMemoBlock('note', atSeconds)
    if (id) setFocusBlockId(id)
  }

  const handleCopy = (): void => {
    if (!effectivePack) return
    void navigator.clipboard
      .writeText(previewText)
      .then(() => showToast(`「${BASE_PROMPT_PRESET_LABEL[preset]}」用にコピーしました`))
      .catch(() => showToast('コピーできませんでした'))
  }

  // DnD 並べ替え: ドラッグ中はカードがリアルタイムに入れ替わる
  const dragIdRef = useRef<string | null>(null)
  const [draggingId, setDraggingId] = useState<string | null>(null)

  // ドラッグ中のホバー位置へ即時に移動する（変化がないときは何もしない）
  const handleDragOverCard = useCallback(
    (targetId: string, before: boolean): void => {
      const dragId = dragIdRef.current
      if (!dragId || dragId === targetId) return
      const ids = blocks.map((b) => b.id).filter((id) => id !== dragId)
      const targetIndex = ids.indexOf(targetId)
      if (targetIndex < 0) return
      const insertIndex = before ? targetIndex : targetIndex + 1
      const next = moveBlockTo(blocks, dragId, insertIndex)
      if (next.every((b, i) => b.id === blocks[i].id)) return
      reorderBlock(dragId, insertIndex)
    },
    [blocks, reorderBlock]
  )

  const handleDragEnd = useCallback((): void => {
    dragIdRef.current = null
    setDraggingId(null)
  }, [])

  return (
    <LoadingOverlay loading={!!loadingMessage} silent>
      {pack && (
        <div className="rhead">
          <h3 className="rhead-title">ノート</h3>
        </div>
      )}

      <div className="rbody">
        {blocks.length === 0 && (
          <p className="rempty" data-testid="note-empty-guide">
            まだ引用やメモはありません
          </p>
        )}
        {blocks.map((block) =>
          block.type === 'quote' ? (
            <QuoteBlockCard
              key={block.id}
              block={block}
              lines={lines}
              startedAt={startedAt}
              readOnly={readOnly}
              draggingId={draggingId}
              onJump={(index) => scrollToLine(index)}
              onCycleTag={() => updateBlock(block.id, { tag: nextInCycle(QUOTE_TAG_CYCLE, block.tag) })}
              onNoteCommit={(note) => updateBlock(block.id, { note })}
              onMove={(dir) => moveBlock(block.id, dir)}
              onDuplicate={() => duplicateBlock(block.id)}
              onRemove={() => removeBlock(block.id)}
              dragIdRef={dragIdRef}
              setDraggingId={setDraggingId}
              onDragOverCard={handleDragOverCard}
              onDragEnd={handleDragEnd}
            />
          ) : (
            <MemoBlockCard
              key={block.id}
              block={block}
              readOnly={readOnly}
              autoFocus={focusBlockId === block.id}
              draggingId={draggingId}
              onCycleLabel={() =>
                updateBlock(block.id, { label: nextInCycle(MEMO_LABEL_CYCLE, block.label) })
              }
              onCommit={(text) => updateBlock(block.id, { text })}
              onDeleteIfEmpty={() => removeBlock(block.id)}
              saveState={blockSaveStates[block.id]}
              onRetrySave={() => retryBlockSave(block.id)}
              onMove={(dir) => moveBlock(block.id, dir)}
              onDuplicate={() => duplicateBlock(block.id)}
              onRemove={() => removeBlock(block.id)}
              dragIdRef={dragIdRef}
              setDraggingId={setDraggingId}
              onDragOverCard={handleDragOverCard}
              onDragEnd={handleDragEnd}
            />
          )
        )}
        {!readOnly && (
          <button
            className="note-addmemo"
            data-testid="add-memo-block"
            title="メモブロックを末尾へ追加します"
            onClick={handleAddMemo}
          >
            ＋ メモ
          </button>
        )}
      </div>

      {pack && (
        <NoteCopyBar
          key={data?.session?.id ?? data?.audioPath ?? 'live'}
          preset={preset}
          includeFull={includeFull}
          forceFullTranscript={blocks.length === 0}
          copyDisabled={lines.length === 0 && blocks.length === 0}
          previewText={previewText}
          customPrompt={pack.customPrompt}
          onPresetChange={(next) => {
            setPreset(next)
            // 調整済みの指示は切り替え前の用途向けなのでクリアする（状態表示の「調整済み」も消える）
            updateActivePack({ basePromptPreset: next, customPrompt: '' })
          }}
          onIncludeFullChange={(value) => {
            setIncludeFull(value)
            updateActivePack({ includeFullTranscript: value })
          }}
          onCustomPromptCommit={(text) => updateActivePack({ customPrompt: text })}
          onCopy={handleCopy}
        />
      )}
    </LoadingOverlay>
  )
}

export default ContextPane
