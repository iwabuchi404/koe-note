import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

/**
 * ボディ直下へ描画する固定位置メニュー（ポータル）
 *
 * スクロールコンテナ内の `overflow` でメニューがクリップされる問題を避けるため、
 * アンカー要素のビューポート座標を基準に position: fixed で配置する。
 * - アンカー直下に収まらない場合は上側へ反転し、画面端でクランプ
 * - メニュー外クリック / Escape / スクロール / リサイズで閉じる
 *   （アンカー自体のクリックはトグル動作に委ねるため閉じない）
 */

interface PortalMenuProps {
  /** 位置基準かつ外クリック判定から除外するアンカー要素（null なら描画しない） */
  anchor: HTMLElement | null
  onClose: () => void
  className?: string
  testId?: string
  children: React.ReactNode
}

const GAP = 4
const EDGE = 8

export const PortalMenu: React.FC<PortalMenuProps> = ({
  anchor,
  onClose,
  className,
  testId,
  children
}) => {
  const menuRef = useRef<HTMLDivElement>(null)
  // 計測前に一瞬見えないよう、初回は不可視で配置してから確定する
  const [style, setStyle] = useState<React.CSSProperties>({ visibility: 'hidden' })

  useLayoutEffect(() => {
    if (!anchor) return
    const update = (): void => {
      const menu = menuRef.current
      if (!menu) return
      const rect = anchor.getBoundingClientRect()
      const mw = menu.offsetWidth
      const mh = menu.offsetHeight
      const vw = window.innerWidth
      const vh = window.innerHeight
      // 下側に収まるか、下側の方が広ければ下。足りなければ上へ反転
      const spaceBelow = vh - rect.bottom - GAP - EDGE
      const spaceAbove = rect.top - GAP - EDGE
      let top: number
      if (mh <= spaceBelow || spaceBelow >= spaceAbove) {
        top = Math.min(rect.bottom + GAP, Math.max(EDGE, vh - mh - EDGE))
      } else {
        top = Math.max(rect.top - GAP - mh, EDGE)
      }
      // 右端をアンカー右端に揃えつつ画面内へクランプ
      const left = Math.max(EDGE, Math.min(rect.right - mw, vw - mw - EDGE))
      setStyle({ top, left, visibility: 'visible' })
    }
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [anchor, children])

  useEffect(() => {
    if (!anchor) return
    const onDown = (e: MouseEvent): void => {
      const target = e.target as Node
      if (menuRef.current?.contains(target)) return
      if (anchor.contains(target)) return
      onClose()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    // スクロールでアンカー位置が動くとメニューが浮くため閉じる（ネスト捕捉のため capture）
    const onScroll = (): void => onClose()
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [anchor, onClose])

  if (!anchor) return null
  return createPortal(
    <div
      ref={menuRef}
      className={className}
      data-testid={testId}
      style={{ position: 'fixed', zIndex: 1000, ...style }}
    >
      {children}
    </div>,
    document.body
  )
}

export default PortalMenu
