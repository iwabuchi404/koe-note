// @vitest-environment jsdom
import React, { useRef, useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import PortalMenu from '@renderer/shared/PortalMenu'

/**
 * PortalMenu（ポータル描画メニュー）
 * - ボディ直下へ描画されスクロール領域でクリップされない
 * - 外クリック / Escape で閉じ、アンカークリックでは閉じない（トグルに委ねる）
 */

const Harness: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const btnRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  return (
    <div>
      <button
        ref={btnRef}
        data-testid="anchor"
        onClick={() => setOpen((v) => !v)}
      >
        open
      </button>
      {open && (
        <PortalMenu anchor={btnRef.current} onClose={onClose} testId="portal-menu">
          <button type="button">メニュー項目</button>
        </PortalMenu>
      )}
    </div>
  )
}

describe('PortalMenu', () => {
  it('アンカークリックで開き、メニューが document.body 直下へポータル描画される', () => {
    render(<Harness onClose={() => undefined} />)
    fireEvent.click(screen.getByTestId('anchor'))
    const menu = screen.getByTestId('portal-menu')
    // スクロールコンテナ内ではなく body 直下にあること（クリップ回避の根拠）
    expect(menu.parentElement).toBe(document.body)
    expect(menu.style.position).toBe('fixed')
  })

  it('メニュー外の mousedown で onClose が呼ばれる', () => {
    const onClose = vi.fn()
    render(<Harness onClose={onClose} />)
    fireEvent.click(screen.getByTestId('anchor'))
    fireEvent.mouseDown(document.body)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('Escape で onClose が呼ばれる', () => {
    const onClose = vi.fn()
    render(<Harness onClose={onClose} />)
    fireEvent.click(screen.getByTestId('anchor'))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('メニュー内クリックでは閉じない', () => {
    const onClose = vi.fn()
    render(<Harness onClose={onClose} />)
    fireEvent.click(screen.getByTestId('anchor'))
    fireEvent.mouseDown(screen.getByText('メニュー項目'))
    expect(onClose).not.toHaveBeenCalled()
  })

  it('アンカー自身の mousedown では閉じない（ボタンのトグル動作に委ねる）', () => {
    const onClose = vi.fn()
    render(<Harness onClose={onClose} />)
    fireEvent.click(screen.getByTestId('anchor'))
    fireEvent.mouseDown(screen.getByTestId('anchor'))
    expect(onClose).not.toHaveBeenCalled()
  })
})
