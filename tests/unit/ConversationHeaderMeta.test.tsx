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
