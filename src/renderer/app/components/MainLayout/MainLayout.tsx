import React, { useCallback, useState } from 'react'
import ConversationList from '@renderer/features/library/ConversationList'
import ConversationPane from '@renderer/features/conversation/ConversationPane'
import ContextPane from '@renderer/features/conversation/ContextPane'
import { ActiveConversationProvider } from '@renderer/features/conversation/ActiveConversationContext'
import { useWorkspace } from '@renderer/features/workspace/WorkspaceContext'
import { useRecordingContext } from '@renderer/features/recording/RecordingContext'

/** ペイン幅の制限（px） */
const LEFT_MIN = 160
const LEFT_MAX = 480
const RIGHT_MIN = 200
const RIGHT_MAX = 560
const LS_LEFT = 'koeNote_paneLeft'
const LS_RIGHT = 'koeNote_paneRight'

const clamp = (v: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, v))

/** localStorage 永続化つきペイン幅 */
const usePaneWidth = (
  key: string,
  initial: number,
  min: number,
  max: number
): [number, (v: number) => void] => {
  const [width, setWidth] = useState(() => {
    try {
      const v = Number(localStorage.getItem(key))
      if (Number.isFinite(v) && v > 0) return clamp(v, min, max)
    } catch {
      // localStorage が使えない環境では既定値
    }
    return initial
  })
  const set = useCallback(
    (v: number) => {
      const next = clamp(v, min, max)
      setWidth(next)
      try {
        localStorage.setItem(key, String(next))
      } catch {
        // 永続化失敗は無視（幅は維持される）
      }
    },
    [key, min, max]
  )
  return [width, set]
}

/**
 * メインレイアウト（3ペイン）
 * 左: 会話一覧 / 中央: 会話（主役・最も明るい面）/ 右: 記録
 * タブ機構は廃止。「選択中の会話」と「録音中か」だけで画面が決まる。
 * 中央・右が同じ会話データを共有するため ActiveConversationProvider で包む。
 * 左右ペインは境界ドラッグで幅を変えられる（localStorage に保持）。
 */
const MainLayout: React.FC = () => {
  const [leftW, setLeftW] = usePaneWidth(LS_LEFT, 230, LEFT_MIN, LEFT_MAX)
  const [rightW, setRightW] = usePaneWidth(LS_RIGHT, 270, RIGHT_MIN, RIGHT_MAX)
  const { selection } = useWorkspace()
  const { isRecording } = useRecordingContext()
  // UP-3: 未選択かつ非録音時は記録ペインを出さず 2 ペインにする
  const twoPane = !selection && !isRecording

  // ハンドルのドラッグ開始: 押下中のポインタ移動で幅を更新する
  const beginDrag =
    (side: 'left' | 'right') =>
    (e: React.PointerEvent<HTMLDivElement>): void => {
      const startX = e.clientX
      const startW = side === 'left' ? leftW : rightW
      const set = side === 'left' ? setLeftW : setRightW
      const el = e.currentTarget
      el.setPointerCapture?.(e.pointerId)
      document.body.classList.add('col-resizing')
      const onMove = (ev: PointerEvent) => {
        const dx = ev.clientX - startX
        set(side === 'left' ? startW + dx : startW - dx)
      }
      const onUp = () => {
        el.removeEventListener('pointermove', onMove)
        el.removeEventListener('pointerup', onUp)
        document.body.classList.remove('col-resizing')
      }
      el.addEventListener('pointermove', onMove)
      el.addEventListener('pointerup', onUp)
    }

  return (
    <div
      className="cols"
      data-testid="main-layout"
      data-two-pane={twoPane || undefined}
      style={{
        gridTemplateColumns: twoPane
          ? `${leftW}px 6px 1fr`
          : `${leftW}px 6px 1fr 6px ${rightW}px`
      }}
    >
      <nav className="left" aria-label="会話一覧">
        <ConversationList />
      </nav>
      <div className="col-resize" data-testid="resize-left" onPointerDown={beginDrag('left')} />
      <ActiveConversationProvider>
        <main className="main">
          <ConversationPane />
        </main>
        {!twoPane && (
          <>
            <div className="col-resize" data-testid="resize-right" onPointerDown={beginDrag('right')} />
            <aside className="right" aria-label="ノート">
              <ContextPane />
            </aside>
          </>
        )}
      </ActiveConversationProvider>
    </div>
  )
}

export default MainLayout
