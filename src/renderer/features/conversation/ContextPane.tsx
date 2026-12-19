import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ConversationLine } from '@shared/conversation'
import {
  BASE_PROMPT_PRESET_LABEL,
  createDefaultPack,
  MEMO_LABEL_TEXT,
  QUOTE_TAG_LABEL,
  resolveQuoteText,
  type BasePromptPresetId,
  type ContextBlock,
  type MemoContextBlock,
  type MemoLabel,
  type QuoteContextBlock,
  type QuoteTag
} from '@shared/contextBlocks'
import { BASE_PROMPT_PRESETS, buildContextPackPrompt, formatLineTimePrefix } from '@shared/prompts'
import { useActiveConversation } from './ActiveConversationContext'

const pad2 = (n: number): string => String(n).padStart(2, '0')

/** 種別バッジの循環順（クリックで次へ進む） */
const QUOTE_TAG_CYCLE: QuoteTag[] = ['important', 'decision', 'question', 'none']
const MEMO_LABEL_CYCLE: MemoLabel[] = ['note', 'correction', 'context']

const nextInCycle = <T,>(cycle: T[], current: T): T =>
  cycle[(cycle.indexOf(current) + 1) % cycle.length]

/** m:ss 形式（録音中メモの関連時刻表示用） */
const formatSeconds = (seconds: number): string => {
  const total = Math.max(0, Math.round(seconds))
  return `${Math.floor(total / 60)}:${pad2(total % 60)}`
}

/**
 * 右ペイン: コンテキストノート（旧「記録」パネルの刷新）
 *
 * ベースプロンプト用途を選び、引用ブロック・メモブロックを並べ替えて
 * 成形済みプロンプトをワンクリックでコピーする（doc/context-builder-plan.md §3.1）。
 * ブロック操作の SSOT は ActiveConversationContext。
 */
const ContextPane: React.FC = () => {
  const {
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

  // カスタム指示の展開トグル
  const [promptEditorOpen, setPromptEditorOpen] = useState(false)

  // コピー内容プレビューの展開トグル
  const [previewOpen, setPreviewOpen] = useState(false)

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

  // DnD 並べ替え: ドラッグ中のブロック id
  const dragIdRef = useRef<string | null>(null)
  const [dropTarget, setDropTarget] = useState<{ id: string; before: boolean } | null>(null)

  const handleDrop = (targetId: string, before: boolean): void => {
    const dragId = dragIdRef.current
    setDropTarget(null)
    if (!dragId || dragId === targetId) return
    const ids = blocks.map((b) => b.id).filter((id) => id !== dragId)
    const targetIndex = ids.indexOf(targetId)
    if (targetIndex < 0) return
    reorderBlock(dragId, before ? targetIndex : targetIndex + 1)
  }

  return (
    <>
      <div className="rhead">
        <h3>ノート</h3>
        <span className="n" data-testid="note-block-count">
          {blocks.length > 0 ? blocks.length : ''}
        </span>
        <span className="sp" />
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
        <div className="basebar">
          <label className="basebar-label">用途</label>
          <select
            className="basebar-select"
            data-testid="base-preset-select"
            value={preset}
            onChange={(e) => {
              const next = e.target.value as BasePromptPresetId
              setPreset(next)
              updateActivePack({ basePromptPreset: next })
            }}
          >
            {(Object.keys(BASE_PROMPT_PRESET_LABEL) as BasePromptPresetId[]).map((id) => (
              <option key={id} value={id}>
                {BASE_PROMPT_PRESET_LABEL[id]}
              </option>
            ))}
          </select>
          {!readOnly && (
            <button
              className={`basebar-tune${promptEditorOpen ? ' open' : ''}`}
              data-testid="custom-prompt-toggle"
              title="この会話専用の指示文を上書きします"
              onClick={() => setPromptEditorOpen((v) => !v)}
            >
              指示を調整
            </button>
          )}
        </div>
      )}
      {pack && promptEditorOpen && !readOnly && (
        <CustomPromptEditor
          key={`${pack.id}-${preset}`}
          customPrompt={pack.customPrompt}
          presetRequest={BASE_PROMPT_PRESETS[preset].request}
          onCommit={(text) => updateActivePack({ customPrompt: text })}
        />
      )}

      <div className="rbody">
        {blocks.length === 0 && (
          <p className="rempty" data-testid="note-empty-guide">
            本文を選択して追加するか、上の「＋ メモ」でメモを書けます（録音中は M: 重要 / D: 決定）。
            このままコピーすると会話全体を渡せます。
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
              dropTarget={dropTarget}
              onJump={(index) => scrollToLine(index)}
              onCycleTag={() => updateBlock(block.id, { tag: nextInCycle(QUOTE_TAG_CYCLE, block.tag) })}
              onNoteCommit={(note) => updateBlock(block.id, { note })}
              onMove={(dir) => moveBlock(block.id, dir)}
              onDuplicate={() => duplicateBlock(block.id)}
              onRemove={() => removeBlock(block.id)}
              dragIdRef={dragIdRef}
              setDropTarget={setDropTarget}
              onDrop={handleDrop}
            />
          ) : (
            <MemoBlockCard
              key={block.id}
              block={block}
              readOnly={readOnly}
              autoFocus={focusBlockId === block.id}
              dropTarget={dropTarget}
              onCycleLabel={() =>
                updateBlock(block.id, { label: nextInCycle(MEMO_LABEL_CYCLE, block.label) })
              }
              onCommit={(text) => updateBlock(block.id, { text })}
              onDeleteIfEmpty={() => removeBlock(block.id)}
              onMove={(dir) => moveBlock(block.id, dir)}
              onDuplicate={() => duplicateBlock(block.id)}
              onRemove={() => removeBlock(block.id)}
              dragIdRef={dragIdRef}
              setDropTarget={setDropTarget}
              onDrop={handleDrop}
            />
          )
        )}
      </div>

      {pack && (
        <div className="rfoot">
          <div className="nfoot-row">
            <label className="nfullcheck" data-testid="include-full-label">
              <input
                type="checkbox"
                data-testid="include-full-transcript"
                checked={blocks.length === 0 ? true : includeFull}
                disabled={blocks.length === 0}
                onChange={(e) => {
                  setIncludeFull(e.target.checked)
                  updateActivePack({ includeFullTranscript: e.target.checked })
                }}
              />
              会話全体もあわせて渡す
            </label>
            <button
              className={`npreview-toggle${previewOpen ? ' open' : ''}`}
              data-testid="preview-toggle"
              onClick={() => setPreviewOpen((v) => !v)}
            >
              プレビュー
            </button>
          </div>
          {blocks.length === 0 && (
            <p className="nfullnote">ブロック未追加のため会話全体を対象にします</p>
          )}
          {previewOpen && (
            <pre className="npreview" data-testid="copy-preview">
              {previewText}
            </pre>
          )}
          <button
            className="sum"
            data-testid="copy-for-ai"
            disabled={lines.length === 0 && blocks.length === 0}
            title="ブロックと会話を成形した AI 向けプロンプトをコピーします"
            onClick={handleCopy}
          >
            AI 用にコピー · {BASE_PROMPT_PRESET_LABEL[preset]}
          </button>
        </div>
      )}
    </>
  )
}

/* ---------- カスタム指示エディタ ---------- */

interface CustomPromptEditorProps {
  customPrompt: string | undefined
  presetRequest: string
  onCommit: (text: string) => void
}

/** 「指示を調整」の展開 textarea。空に戻すとプリセット既定文言へ復帰する */
const CustomPromptEditor: React.FC<CustomPromptEditorProps> = ({
  customPrompt,
  presetRequest,
  onCommit
}) => {
  return (
    <div className="cprompt">
      <textarea
        className="cprompt-input"
        data-testid="custom-prompt-input"
        rows={3}
        defaultValue={customPrompt ?? presetRequest}
        placeholder={presetRequest}
        onBlur={(e) => onCommit(e.target.value.trim())}
        onKeyDown={(e) => {
          if (e.key === 'Escape') e.currentTarget.blur()
        }}
      />
      <p className="cprompt-hint">空にするとプリセットの既定文言に戻ります</p>
    </div>
  )
}

/* ---------- カード共通: アクション・DnD ハンドラ ---------- */

interface CardActionProps {
  readOnly: boolean
  onMove: (dir: -1 | 1) => void
  onDuplicate: () => void
  onRemove: () => void
}

/** ホバー/フォーカス時に出す並べ替え・複製・削除ボタン */
const CardActions: React.FC<CardActionProps & { testPrefix: string }> = ({
  readOnly,
  onMove,
  onDuplicate,
  onRemove,
  testPrefix
}) => {
  if (readOnly) return null
  return (
    <span className="cactions">
      <button data-testid={`${testPrefix}-up`} title="上へ移動" onClick={() => onMove(-1)}>
        ↑
      </button>
      <button data-testid={`${testPrefix}-down`} title="下へ移動" onClick={() => onMove(1)}>
        ↓
      </button>
      <button data-testid={`${testPrefix}-duplicate`} title="複製" onClick={onDuplicate}>
        複製
      </button>
      <button data-testid={`${testPrefix}-remove`} title="削除" onClick={onRemove}>
        ×
      </button>
    </span>
  )
}

interface DragProps {
  dragIdRef: React.MutableRefObject<string | null>
  setDropTarget: (target: { id: string; before: boolean } | null) => void
  onDrop: (targetId: string, before: boolean) => void
  dropTarget: { id: string; before: boolean } | null
}

/** カードの DnD ハンドラをまとめて作る */
const useCardDnD = (id: string, readOnly: boolean, drag: DragProps) => {
  const { dragIdRef, setDropTarget, onDrop } = drag
  return {
    draggable: !readOnly,
    onDragStart: (e: React.DragEvent) => {
      dragIdRef.current = id
      e.dataTransfer.effectAllowed = 'move'
    },
    onDragOver: (e: React.DragEvent) => {
      if (!dragIdRef.current || dragIdRef.current === id) return
      e.preventDefault()
      const rect = e.currentTarget.getBoundingClientRect()
      const before = e.clientY < rect.top + rect.height / 2
      setDropTarget({ id, before })
    },
    onDragLeave: () => setDropTarget(null),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault()
      const rect = e.currentTarget.getBoundingClientRect()
      const before = e.clientY < rect.top + rect.height / 2
      onDrop(id, before)
    },
    onDragEnd: () => {
      dragIdRef.current = null
      setDropTarget(null)
    }
  }
}

/* ---------- 引用ブロックカード ---------- */

interface QuoteBlockCardProps extends DragProps {
  block: QuoteContextBlock
  lines: ConversationLine[]
  startedAt: Date | null
  readOnly: boolean
  onJump: (index: number) => void
  onCycleTag: () => void
  onNoteCommit: (note: string) => void
  onMove: (dir: -1 | 1) => void
  onDuplicate: () => void
  onRemove: () => void
}

const QuoteBlockCard: React.FC<QuoteBlockCardProps> = ({
  block,
  lines,
  startedAt,
  readOnly,
  onJump,
  onCycleTag,
  onNoteCommit,
  onMove,
  onDuplicate,
  onRemove,
  ...drag
}) => {
  const dnd = useCardDnD(block.id, readOnly, drag)
  const resolved = resolveQuoteText(block, lines)
  const lineIndex = resolved.firstLine ? lines.indexOf(resolved.firstLine) : -1
  const timeLabel =
    resolved.firstLine && startedAt
      ? formatLineTimePrefix(resolved.firstLine, startedAt)
      : `[${formatSeconds(block.start)}]`

  const dropClass =
    drag.dropTarget?.id === block.id ? (drag.dropTarget.before ? ' drop-before' : ' drop-after') : ''

  return (
    <div
      className={`cblock quote tag-${block.tag}${dropClass}`}
      data-testid={`quote-block-${block.id}`}
      {...dnd}
    >
      <div className="cblock-head">
        {!readOnly ? (
          <button
            className={`ctag tag-${block.tag}`}
            data-testid={`quote-tag-${block.id}`}
            title="クリックで種別を切替（重要→決定→疑問→引用）"
            onClick={onCycleTag}
          >
            {QUOTE_TAG_LABEL[block.tag]}
          </button>
        ) : (
          <span className={`ctag tag-${block.tag}`}>{QUOTE_TAG_LABEL[block.tag]}</span>
        )}
        <span className="ctime">{timeLabel.replace(/[[\]]/g, '')}</span>
        <CardActions
          readOnly={readOnly}
          onMove={onMove}
          onDuplicate={onDuplicate}
          onRemove={onRemove}
          testPrefix={`quote-${block.id}`}
        />
      </div>
      <button
        className="ctext"
        data-testid={`quote-text-${block.id}`}
        title={lineIndex >= 0 ? 'クリックで本文の発言へジャンプ' : '本文に対応する発言がありません'}
        disabled={lineIndex < 0}
        onClick={() => lineIndex >= 0 && onJump(lineIndex)}
      >
        {resolved.text || '（本文未解決）'}
      </button>
      {!readOnly && (
        <input
          className="cnote"
          data-testid={`quote-note-${block.id}`}
          defaultValue={block.note ?? ''}
          placeholder="補足・訂正を追加…"
          key={`note-${block.id}`}
          onBlur={(e) => {
            if (e.target.value !== (block.note ?? '')) onNoteCommit(e.target.value.trim())
          }}
          onKeyDown={(e) => {
            // IME 変換確定の Enter で確定しないようガード（UP-2）
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur()
            if (e.key === 'Escape') {
              e.currentTarget.value = block.note ?? ''
              e.currentTarget.blur()
            }
          }}
        />
      )}
      {readOnly && block.note && <p className="cnote-readonly">{block.note}</p>}
    </div>
  )
}

/* ---------- メモブロックカード ---------- */

interface MemoBlockCardProps extends DragProps {
  block: MemoContextBlock
  readOnly: boolean
  autoFocus: boolean
  onCycleLabel: () => void
  onCommit: (text: string) => void
  /** 空のまま blur した新規ブロックを消す */
  onDeleteIfEmpty: () => void
  onMove: (dir: -1 | 1) => void
  onDuplicate: () => void
  onRemove: () => void
}

const MemoBlockCard: React.FC<MemoBlockCardProps> = ({
  block,
  readOnly,
  autoFocus,
  onCycleLabel,
  onCommit,
  onDeleteIfEmpty,
  onMove,
  onDuplicate,
  onRemove,
  ...drag
}) => {
  const dnd = useCardDnD(block.id, readOnly, drag)
  const dropClass =
    drag.dropTarget?.id === block.id ? (drag.dropTarget.before ? ' drop-before' : ' drop-after') : ''

  // 内容行数を min-height に反映する（MemoField と同じ仕組み）
  const autoGrow = (el: HTMLTextAreaElement | null): void => {
    if (!el) return
    el.style.minHeight = '0px'
    el.style.minHeight = `${el.scrollHeight}px`
  }

  return (
    <div
      className={`cblock memo label-${block.label}${dropClass}`}
      data-testid={`memo-block-${block.id}`}
      {...dnd}
    >
      <div className="cblock-head">
        {!readOnly ? (
          <button
            className={`ctag memolabel-${block.label}`}
            data-testid={`memo-label-${block.id}`}
            title="クリックで種別を切替（メモ→訂正→背景）"
            onClick={onCycleLabel}
          >
            {MEMO_LABEL_TEXT[block.label]}
          </button>
        ) : (
          <span className={`ctag memolabel-${block.label}`}>{MEMO_LABEL_TEXT[block.label]}</span>
        )}
        {block.atSeconds !== undefined && (
          <span className="ctime">{formatSeconds(block.atSeconds)}</span>
        )}
        <CardActions
          readOnly={readOnly}
          onMove={onMove}
          onDuplicate={onDuplicate}
          onRemove={onRemove}
          testPrefix={`memo-${block.id}`}
        />
      </div>
      {readOnly ? (
        <p className="cmemo-readonly">{block.text}</p>
      ) : (
        <textarea
          className="cmemo"
          data-testid={`memo-text-${block.id}`}
          rows={1}
          defaultValue={block.text}
          placeholder="メモを書く（例: ここは正しくは XXX）"
          autoFocus={autoFocus}
          ref={autoGrow}
          onInput={(e) => autoGrow(e.currentTarget)}
          onBlur={(e) => {
            const text = e.target.value
            // 空のまま blur した新規（未保存テキスト）ブロックは自動削除してゴミを残さない
            if (!text.trim() && !block.text) {
              onDeleteIfEmpty()
              return
            }
            if (text !== block.text) onCommit(text.trim())
          }}
          onKeyDown={(e) => {
            // Enter は改行。Ctrl+Enter / Cmd+Enter で確定（onBlur でも保存される）
            // IME 変換確定の Enter で編集を途中確定しないようガード（UP-2）
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
              e.preventDefault()
              e.currentTarget.blur()
            }
            if (e.key === 'Escape') e.currentTarget.blur()
          }}
        />
      )}
    </div>
  )
}

export default ContextPane
