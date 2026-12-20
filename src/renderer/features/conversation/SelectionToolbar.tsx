import React from 'react'

interface SelectionToolbarProps {
  /** .main 内での配置（px） */
  left: number
  top: number
  /** 「解説」を出すか（テキスト選択時のみ） */
  showExplain: boolean
  /** 「外す」を出すか（対象行に印があるときのみ） */
  showUnmark: boolean
  /** 引用操作を出すか（旧形式＝閲覧専用では false） */
  canMark: boolean
  onExplain: () => void
  onUnmark: () => void
  /** ラベルなし引用として右ペインのノートへ追加（テキスト選択時のみ） */
  onQuote?: () => void
  /** 印付き行からの再生（会話後のみ。未指定ならボタンを出さない） */
  onPlayFrom?: () => void
  refCb?: React.Ref<HTMLDivElement>
}

/**
 * 本文をなぞったときの黒い丸いバー
 *
 * テキスト選択時: [解説] [ノートへ引用]
 * 引用/印付き行クリック時: [▶ 再生]（会話後のみ） [外す]
 * タグ付けは右ペインのカード上のチップで行う。
 */
const SelectionToolbar: React.FC<SelectionToolbarProps> = ({
  left,
  top,
  showExplain,
  showUnmark,
  canMark,
  onExplain,
  onUnmark,
  onQuote,
  onPlayFrom,
  refCb
}) => {
  // バー上の mousedown で本文選択を解除しない（mock と同じく preventDefault）
  const hold = (e: React.MouseEvent): void => e.preventDefault()
  return (
    <div
      className="fbar"
      ref={refCb}
      style={{ left, top }}
      data-testid="selection-toolbar"
      onMouseDown={(e) => e.preventDefault()}
    >
      {onPlayFrom && (
        <button className="ai" data-testid="toolbar-play" onMouseDown={hold} onClick={onPlayFrom}>
          ▶ 再生
        </button>
      )}
      {showExplain && (
        <button className="ai" data-testid="explain-button" title="選択した発言を AI に説明させるプロンプトをコピーします" onMouseDown={hold} onClick={onExplain}>
          解説
        </button>
      )}
      {canMark && onQuote && showExplain && (
        <button
          data-testid="quote-to-note"
          title="選択範囲をラベルなし引用として右ペインのノートへ追加します"
          onMouseDown={hold}
          onClick={onQuote}
        >
          ノートへ引用
        </button>
      )}
      {showUnmark && (
        <button data-testid="unmark" onMouseDown={hold} onClick={onUnmark}>
          外す
        </button>
      )}
    </div>
  )
}

export default SelectionToolbar
