// @vitest-environment jsdom
/**
 * SelectionToolbar - 本文選択時の黒い丸バー（NS-2 以降）
 *
 * 固定する挙動:
 *   - テキスト選択時は [解説][ノートへ引用] のみ（印ボタンは廃止）
 *   - onQuote 指定時かつテキスト選択時のみ「ノートへ引用」を出す
 *   - 引用/印付き行クリック時（showUnmark）は「外す」を出す
 *   - onPlayFrom 指定時のみ「▶ 再生」を出す
 */
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import React from 'react'
import SelectionToolbar from '@renderer/features/conversation/SelectionToolbar'

const baseProps = {
  left: 10,
  top: 10,
  showExplain: true,
  showUnmark: false,
  canMark: true,
  onExplain: vi.fn(),
  onUnmark: vi.fn()
}

describe('SelectionToolbar', () => {
  it('テキスト選択時は [解説][ノートへ引用] を出し、印ボタンは出さない', () => {
    render(<SelectionToolbar {...baseProps} onQuote={vi.fn()} />)

    expect(screen.getByTestId('explain-button')).toBeTruthy()
    expect(screen.getByTestId('quote-to-note')).toBeTruthy()
    expect(screen.queryByTestId('mark-important')).toBeNull()
    expect(screen.queryByTestId('mark-decision')).toBeNull()
    expect(screen.queryByTestId('mark-question')).toBeNull()
  })

  it('onQuote 指定時は「ノートへ引用」を出しクリックで通知する', () => {
    const onQuote = vi.fn()
    render(<SelectionToolbar {...baseProps} onQuote={onQuote} />)

    fireEvent.click(screen.getByTestId('quote-to-note'))
    expect(onQuote).toHaveBeenCalledTimes(1)
  })

  it('onQuote 未指定なら「ノートへ引用」は出ない', () => {
    render(<SelectionToolbar {...baseProps} />)
    expect(screen.queryByTestId('quote-to-note')).toBeNull()
  })

  it('showExplain=false（引用行クリック）なら「ノートへ引用」「解説」は出ない', () => {
    const onQuote = vi.fn()
    render(<SelectionToolbar {...baseProps} showExplain={false} onQuote={onQuote} />)
    expect(screen.queryByTestId('quote-to-note')).toBeNull()
    expect(screen.queryByTestId('explain-button')).toBeNull()
  })

  it('canMark=false なら引用ボタンは出ない', () => {
    render(<SelectionToolbar {...baseProps} canMark={false} onQuote={vi.fn()} />)
    expect(screen.queryByTestId('quote-to-note')).toBeNull()
  })

  it('showUnmark で「外す」を出しクリックで通知する', () => {
    const onUnmark = vi.fn()
    render(<SelectionToolbar {...baseProps} showUnmark={true} onUnmark={onUnmark} />)
    fireEvent.click(screen.getByTestId('unmark'))
    expect(onUnmark).toHaveBeenCalledTimes(1)
  })

  it('onPlayFrom 指定時のみ「▶ 再生」を出す', () => {
    const onPlayFrom = vi.fn()
    const { unmount } = render(<SelectionToolbar {...baseProps} onPlayFrom={onPlayFrom} />)
    fireEvent.click(screen.getByTestId('toolbar-play'))
    expect(onPlayFrom).toHaveBeenCalledTimes(1)
    unmount()

    render(<SelectionToolbar {...baseProps} />)
    expect(screen.queryByTestId('toolbar-play')).toBeNull()
  })
})
