// @vitest-environment jsdom
/**
 * ConversationHeaderMeta - タイトル編集の鉛筆ボタン
 */
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { TitleField } from '@renderer/features/conversation/ConversationHeaderMeta'

describe('TitleField', () => {
  it('鉛筆ボタンで編集入力に切り替わる', () => {
    render(<TitleField displayTitle="朝会メモ" onCommit={vi.fn()} />)
    fireEvent.click(screen.getByTestId('title-edit-btn'))
    expect(screen.getByTestId('title-input')).toBeTruthy()
  })

  it('readOnly では鉛筆ボタンを出さない', () => {
    render(<TitleField displayTitle="朝会メモ" readOnly onCommit={vi.fn()} />)
    expect(screen.queryByTestId('title-edit-btn')).toBeNull()
  })
})

describe('TitleField（UP-2: IME 対策）', () => {
  it('IME 変換中の Enter では確定しない', () => {
    const onCommit = vi.fn()
    render(<TitleField displayTitle="朝会メモ" onCommit={onCommit} />)
    fireEvent.click(screen.getByTestId('title-edit-btn'))
    const input = screen.getByTestId('title-input')
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    // 変換確定 Enter では編集が終わらず commit もされない
    expect(onCommit).not.toHaveBeenCalled()
    expect(screen.getByTestId('title-input')).toBeTruthy()
  })

  it('IME 変換中でない Enter では確定する', () => {
    const onCommit = vi.fn()
    render(<TitleField displayTitle="朝会メモ" onCommit={onCommit} />)
    fireEvent.click(screen.getByTestId('title-edit-btn'))
    const input = screen.getByTestId('title-input') as HTMLInputElement
    fireEvent.change(input, { target: { value: '昼会メモ' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onCommit).toHaveBeenCalledWith('昼会メモ')
  })

  it('key が変わると編集中でも新しい会話のタイトルにリセットされる', () => {
    const { rerender } = render(
      <TitleField key="sess-a" displayTitle="会話A" onCommit={vi.fn()} />
    )
    fireEvent.click(screen.getByTestId('title-edit-btn'))
    const input = screen.getByTestId('title-input') as HTMLInputElement
    fireEvent.change(input, { target: { value: '編集中の文字' } })
    // 別会話へ切替（key 変更）→ 編集状態と入力が破棄される
    rerender(<TitleField key="sess-b" displayTitle="会話B" onCommit={vi.fn()} />)
    expect(screen.queryByTestId('title-input')).toBeNull()
    expect(screen.getByTestId('conversation-title').textContent).toBe('会話B')
  })
})
