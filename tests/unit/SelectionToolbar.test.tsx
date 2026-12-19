// @vitest-environment jsdom
/**
 * SelectionToolbar - 本文選択時の黒い丸バー
 *
 * 固定する挙動:
 *   - 重要/決定/疑問の 3 種の印ボタンを出し、クリックで kind を通知する
 *   - onQuote 指定時かつテキスト選択時のみ「ノートへ引用」を出す
 *   - 印付き行クリック時（showUnmark）は「外す」を出す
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
  onMark: vi.fn(),
  onUnmark: vi.fn()
}

describe('SelectionToolbar', () => {
  it('重要・決定・疑問の 3 ボタンを出し、クリックで kind を通知する', () => {
    const onMark = vi.fn()
    render(<SelectionToolbar {...baseProps} onMark={onMark} />)

    fireEvent.click(screen.getByTestId('mark-important'))
    expect(onMark).toHaveBeenLastCalledWith('important')
    fireEvent.click(screen.getByTestId('mark-decision'))
    expect(onMark).toHaveBeenLastCalledWith('decision')
    fireEvent.click(screen.getByTestId('mark-question'))
    expect(onMark).toHaveBeenLastCalledWith('question')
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

  it('showExplain=false（印付き行クリック）なら「ノートへ引用」「解説」は出ない', () => {
    const onQuote = vi.fn()
    render(<SelectionToolbar {...baseProps} showExplain={false} onQuote={onQuote} />)
    expect(screen.queryByTestId('quote-to-note')).toBeNull()
    expect(screen.queryByTestId('explain-button')).toBeNull()
  })

  it('canMark=false なら印ボタンも引用ボタンも出ない', () => {
    render(<SelectionToolbar {...baseProps} canMark={false} onQuote={vi.fn()} />)
    expect(screen.queryByTestId('mark-important')).toBeNull()
    expect(screen.queryByTestId('mark-question')).toBeNull()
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
