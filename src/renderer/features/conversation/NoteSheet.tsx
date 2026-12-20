import React, { useCallback, useRef, useState } from 'react'

/**
 * ノートペインのオーバーレイシート（指示を調整 / プレビュー用）
 *
 * 右ペイン（.right は position: relative）の下端に absolute で重ねて表示し、
 * ブロック一覧のレイアウトを動かさない。下端のハンドルで高さを変えられる。
 */

interface ResizableHeight {
  height: number
  handleProps: {
    onMouseDown: (e: React.MouseEvent) => void
  }
}

/** ドラッグハンドルで高さを変えられるようにする */
function useResizableHeight(initial: number): ResizableHeight {
  const [height, setHeight] = useState(initial)
  const dragState = useRef<{ startY: number; startHeight: number } | null>(null)

  const onMouseDown = useCallback((e: React.MouseEvent): void => {
    e.preventDefault()
    // ドラッグ開始時の高さは state ではなく実要素から取る（リサイズ途中の再開に対応）
    const body = e.currentTarget.previousElementSibling as HTMLElement | null
    dragState.current = { startY: e.clientY, startHeight: body?.offsetHeight ?? initial }

    const onMove = (ev: MouseEvent): void => {
      if (!dragState.current) return
      const next = dragState.current.startHeight + (ev.clientY - dragState.current.startY)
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

  return { height, handleProps: { onMouseDown } }
}

interface NoteSheetProps {
  title: string
  /** 初期高さ（px） */
  initialHeight: number
  onClose: () => void
  closeTestId: string
  children: React.ReactNode
}

/** ペイン下端に重なるオーバーレイシート（ヘッダー＋閉じる＋リサイズハンドルつき） */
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
      <div className="xsection-body" style={{ height: resize.height }}>
        {children}
      </div>
      <div className="xsection-resize" data-testid={`${closeTestId}-resize`} {...resize.handleProps} />
    </div>
  )
}

export default NoteSheet
