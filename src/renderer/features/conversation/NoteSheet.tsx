import React, { useCallback, useRef, useState } from 'react'

/**
 * ノートペインのオーバーレイシート（指示を調整 / プレビュー用）
 *
 * 下部バー（.rfoot）の上端に接して absolute で重ね、ブロック一覧のレイアウトを動かさない。
 * コピーボタンと状態表示は隠さない。上端のハンドルを上へドラッグすると高くなる。
 */

interface ResizableHeight {
  height: number
  bodyRef: React.RefObject<HTMLDivElement>
  handleProps: {
    onMouseDown: (e: React.MouseEvent) => void
  }
}

/** ドラッグハンドルで高さを変えられるようにする */
function useResizableHeight(initial: number): ResizableHeight {
  const [height, setHeight] = useState(initial)
  const dragState = useRef<{ startY: number; startHeight: number } | null>(null)

  const bodyRef = useRef<HTMLDivElement>(null)

  const onMouseDown = useCallback((e: React.MouseEvent): void => {
    e.preventDefault()
    // ドラッグ開始時の高さは state ではなく実要素から取る（リサイズ途中の再開に対応）
    dragState.current = { startY: e.clientY, startHeight: bodyRef.current?.offsetHeight ?? initial }

    const onMove = (ev: MouseEvent): void => {
      if (!dragState.current) return
      // シートは下端固定で上へ伸びるため、上へドラッグ（clientY 減少）で高くなる
      const next = dragState.current.startHeight - (ev.clientY - dragState.current.startY)
      setHeight(Math.max(60, Math.min(next, window.innerHeight * 0.6)))
    }
    const onUp = (): void => {
      dragState.current = null
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
    // initial は呼び出し側で固定値のため依存配列は空でよい
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return { height, bodyRef, handleProps: { onMouseDown } }
}

interface NoteSheetProps {
  title: string
  /** 初期高さ（px） */
  initialHeight: number
  onClose: () => void
  closeTestId: string
  children: React.ReactNode
}

/** 下部バーの上に重なるオーバーレイシート（リサイズハンドル＋ヘッダー＋閉じる） */
const NoteSheet: React.FC<NoteSheetProps> = ({
  title,
  initialHeight,
  onClose,
  closeTestId,
  children
}) => {
  const resize = useResizableHeight(initialHeight)
  return (
    <div className="xsection xsheet" data-testid="note-sheet">
      <div className="xsection-resize xsheet-resize" data-testid={`${closeTestId}-resize`} {...resize.handleProps} />
      <div className="xsection-head">
        <span className="xsection-title">{title}</span>
        <span className="sp" />
        <button
          className="xsection-close"
          data-testid={closeTestId}
          title="閉じる"
          onClick={onClose}
        >
          ×
        </button>
      </div>
      <div className="xsection-body" ref={resize.bodyRef} style={{ height: resize.height }}>
        {children}
      </div>
    </div>
  )
}

export default NoteSheet
