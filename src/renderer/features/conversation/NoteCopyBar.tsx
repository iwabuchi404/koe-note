import React, { useRef, useState } from 'react'
import { BASE_PROMPT_PRESET_LABEL, type BasePromptPresetId } from '@shared/contextBlocks'
import { BASE_PROMPT_PRESETS } from '@shared/prompts'
import { PortalMenu } from '@renderer/shared/PortalMenu'
import NoteSheet from './NoteSheet'

/**
 * ノートペイン下部のコピー集約バー
 *
 * ステータス行（現在の用途と添付範囲）＋分割ボタン [AI用にコピー | ▾]。
 * ▾ メニューに用途ラジオ・全文添付チェック・シート起動項目をまとめ、
 * 「指示を調整」「プレビュー」はオーバーレイシートで開く（一覧を動かさず、下部バーも隠さない）。
 * 用途を切り替えるとカスタム指示はクリアされる（呼び出し側 ContextPane）。
 */

interface NoteCopyBarProps {
  preset: BasePromptPresetId
  includeFull: boolean
  /** ブロック未追加時は全文添付が強制される */
  forceFullTranscript: boolean
  copyDisabled: boolean
  previewText: string
  customPrompt: string | undefined
  onPresetChange: (preset: BasePromptPresetId) => void
  onIncludeFullChange: (value: boolean) => void
  onCustomPromptCommit: (text: string) => void
  onCopy: () => void
}

type SheetKind = 'prompt' | 'preview' | null

const NoteCopyBar: React.FC<NoteCopyBarProps> = ({
  preset,
  includeFull,
  forceFullTranscript,
  copyDisabled,
  previewText,
  customPrompt,
  onPresetChange,
  onIncludeFullChange,
  onCustomPromptCommit,
  onCopy
}) => {
  const [menuOpen, setMenuOpen] = useState(false)
  const [sheet, setSheet] = useState<SheetKind>(null)
  const moreRef = useRef<HTMLButtonElement>(null)

  const effectiveFull = forceFullTranscript ? true : includeFull
  const tuned = customPrompt !== undefined && customPrompt.trim().length > 0
  const statusText = `${BASE_PROMPT_PRESET_LABEL[preset]}・${
    effectiveFull ? '会話全体を含む' : '会話全体を含まない'
  }${tuned ? '（調整済み）' : ''}`

  const openSheet = (kind: Exclude<SheetKind, null>): void => {
    setMenuOpen(false)
    setSheet(kind)
  }

  return (
    <>
      <div className="rfoot">
        <button
          className="nstatus"
          data-testid="copy-status"
          title="コピーの設定を開く"
          onClick={() => setMenuOpen((v) => !v)}
        >
          {statusText}
        </button>
        <div className="copybar">
          <button
            className="sum copybar-main"
            data-testid="copy-for-ai"
            disabled={copyDisabled}
            title="ブロックと会話を成形した AI 向けプロンプトをコピーします"
            onClick={onCopy}
          >
            AI 用にコピー
          </button>
          <button
            className="copybar-more"
            data-testid="copy-options-toggle"
            title="コピーの設定"
            ref={moreRef}
            onClick={() => setMenuOpen((v) => !v)}
          >
            ▾
          </button>
        </div>
        {sheet === 'prompt' && (
          <NoteSheet
            title="指示を調整"
            initialHeight={110}
            onClose={() => setSheet(null)}
            closeTestId="custom-prompt-close"
          >
            <div className="cprompt">
              <textarea
                className="cprompt-input"
                data-testid="custom-prompt-input"
                rows={3}
                key={preset}
                defaultValue={customPrompt || BASE_PROMPT_PRESETS[preset].request}
                placeholder={BASE_PROMPT_PRESETS[preset].request}
                onBlur={(e) => {
                    const text = e.target.value.trim()
                    // 既定文言から変えていなければ「調整なし」として保存する
                    onCustomPromptCommit(text === BASE_PROMPT_PRESETS[preset].request.trim() ? '' : text)
                  }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') e.currentTarget.blur()
                }}
              />
              <p className="cprompt-hint">空にするとプリセットの既定文言に戻ります</p>
            </div>
          </NoteSheet>
        )}
        {sheet === 'preview' && (
          <NoteSheet
            title="コピー内容プレビュー"
            initialHeight={180}
            onClose={() => setSheet(null)}
            closeTestId="preview-close"
          >
            <pre className="npreview" data-testid="copy-preview">
              {previewText}
            </pre>
          </NoteSheet>
        )}
      </div>

      {menuOpen && (
        <PortalMenu
          anchor={moreRef.current}
          onClose={() => setMenuOpen(false)}
          className="itemmenu copyopts"
          testId="copy-options-menu"
        >
          <div className="copyopts-group" role="radiogroup" aria-label="用途">
            {(Object.keys(BASE_PROMPT_PRESET_LABEL) as BasePromptPresetId[]).map((id) => (
              <label key={id} className="copyopts-item" data-testid={`copy-preset-${id}`}>
                <input
                  type="radio"
                  name="copy-preset"
                  checked={preset === id}
                  onChange={() => onPresetChange(id)}
                />
                {BASE_PROMPT_PRESET_LABEL[id]}
              </label>
            ))}
          </div>
          <div className="itemmenu-sep" />
          <label
            className="copyopts-item"
            data-testid="include-full-label"
            title={forceFullTranscript ? 'ブロック未追加のため会話全体を対象にします' : undefined}
          >
            <input
              type="checkbox"
              data-testid="include-full-transcript"
              checked={effectiveFull}
              disabled={forceFullTranscript}
              onChange={(e) => onIncludeFullChange(e.target.checked)}
            />
            会話全体もあわせて渡す
          </label>
          <div className="itemmenu-sep" />
          <button
            className="copyopts-item copyopts-action"
            data-testid="open-prompt-sheet"
            onClick={() => openSheet('prompt')}
          >
            指示を調整…
          </button>
          <button
            className="copyopts-item copyopts-action"
            data-testid="open-preview-sheet"
            onClick={() => openSheet('preview')}
          >
            プレビュー…
          </button>
        </PortalMenu>
      )}

    </>
  )
}

export default NoteCopyBar
