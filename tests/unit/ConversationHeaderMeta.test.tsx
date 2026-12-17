// @vitest-environment jsdom
/**
 * ConversationHeaderMeta - タイトル編集の鉛筆ボタン
 */
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { TitleField, MemoField } from '@renderer/features/conversation/ConversationHeaderMeta'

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

describe('MemoField（UP-2）', () => {
  it('空メモを開いて未入力のまま blur すると折りたたまれる', () => {
    const onCommit = vi.fn()
    render(<MemoField memo={undefined} onCommit={onCommit} />)
    fireEvent.click(screen.getByTestId('memo-toggle'))
    const textarea = screen.getByTestId('memo-input') as HTMLTextAreaElement
    fireEvent.blur(textarea)
    // 「＋ メモ」ボタン表示に戻る
    expect(screen.queryByTestId('memo-input')).toBeNull()
    expect(screen.getByTestId('memo-toggle')).toBeTruthy()
  })

  it('入力済みなら blur 後も閉じず commit される', () => {
    const onCommit = vi.fn()
    render(<MemoField memo={undefined} onCommit={onCommit} />)
    fireEvent.click(screen.getByTestId('memo-toggle'))
    const textarea = screen.getByTestId('memo-input') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: '覚え書き' } })
    fireEvent.blur(textarea)
    expect(onCommit).toHaveBeenCalledWith('覚え書き')
    expect(screen.getByTestId('memo-input')).toBeTruthy()
  })

  it('IME 変換中の Ctrl+Enter では確定しない', () => {
    const onCommit = vi.fn()
    render(<MemoField memo="既存メモ" onCommit={onCommit} />)
    const textarea = screen.getByTestId('memo-input')
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true, isComposing: true })
    expect(onCommit).not.toHaveBeenCalled()
  })

  it('key が変わると開いていた空メモがリセットされる', () => {
    const { rerender } = render(
      <MemoField key="sess-a" memo={undefined} onCommit={vi.fn()} />
    )
    fireEvent.click(screen.getByTestId('memo-toggle'))
    expect(screen.getByTestId('memo-input')).toBeTruthy()
    rerender(<MemoField key="sess-b" memo={undefined} onCommit={vi.fn()} />)
    expect(screen.queryByTestId('memo-input')).toBeNull()
  })
})
