// @vitest-environment jsdom
/**
 * ConversationBody - 話者分離のターン表示・名前リネーム（DZ-4）
 */
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import React from 'react'
import ConversationBody from '@renderer/features/conversation/ConversationBody'
import type { ConversationLine } from '@shared/conversation'

const startedAt = new Date('2026-11-15T13:42:00')

const line = (overrides: Partial<ConversationLine>): ConversationLine => ({
  start: 0,
  end: 1,
  text: 'テスト',
  speaker: 'other',
  sourceId: 'desktop',
  ...overrides
})

const renderBody = (
  lines: ConversationLine[],
  props: Partial<React.ComponentProps<typeof ConversationBody>> = {}
) =>
  render(
    <ConversationBody
      lines={lines}
      marks={[]}
      startedAt={startedAt}
      {...props}
    />
  )

describe('ConversationBody 話者ターン（DZ-4）', () => {
  it('話者ラベルが変わる位置でターンが分かれる', () => {
    const lines = [
      line({ speakerKey: 'desktop#dia-001#0', speakerName: '相手 1', start: 0 }),
      line({ speakerKey: 'desktop#dia-001#0', speakerName: '相手 1', start: 2 }),
      line({ speakerKey: 'desktop#dia-001#1', speakerName: '相手 2', start: 4 }),
      line({ speakerKey: 'desktop#dia-001#0', speakerName: '相手 1', start: 6 })
    ]
    const { container } = renderBody(lines)
    const turns = container.querySelectorAll('.turn')
    // 相手1 ×2行 → 相手2 → 相手1 で 3 ターン
    expect(turns).toHaveLength(3)
    expect(screen.getAllByText('相手 1')).toHaveLength(2)
    expect(screen.getByText('相手 2')).toBeTruthy()
  })

  it('同じ名前を付けた話者は 1 つのターンにまとまる', () => {
    const lines = [
      line({ speakerKey: 'desktop#dia-001#0', speakerName: '田中さん', start: 0 }),
      line({ speakerKey: 'desktop#dia-001#1', speakerName: '田中さん', start: 2 })
    ]
    const { container } = renderBody(lines)
    // speakerKey は別だが同名なので 1 ターン
    expect(container.querySelectorAll('.turn')).toHaveLength(1)
    expect(container.querySelectorAll('.turn p.ln')).toHaveLength(2)
  })

  it('話者分離なしの行は従来どおり自分/相手で分かれる', () => {
    const lines = [
      line({ speaker: 'me', start: 0 }),
      line({ speaker: 'other', start: 2 })
    ]
    const { container } = renderBody(lines)
    expect(container.querySelectorAll('.turn')).toHaveLength(2)
    expect(screen.getByText('自分')).toBeTruthy()
    expect(screen.getByText('相手')).toBeTruthy()
  })

  it('名前クリック → 入力 → Enter で onSpeakerRename がターン内の全キーに呼ばれる', () => {
    const onSpeakerRename = vi.fn()
    const lines = [
      line({ speakerKey: 'desktop#dia-001#0', speakerName: '田中さん', start: 0 }),
      line({ speakerKey: 'desktop#dia-001#1', speakerName: '田中さん', start: 2 })
    ]
    renderBody(lines, { onSpeakerRename })

    fireEvent.click(screen.getByTestId('speaker-name'))
    const input = screen.getByTestId('speaker-name-input') as HTMLInputElement
    expect(input.value).toBe('田中さん')

    fireEvent.change(input, { target: { value: '田中 太郎' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(onSpeakerRename).toHaveBeenCalledTimes(2)
    expect(onSpeakerRename).toHaveBeenCalledWith('desktop#dia-001#0', '田中 太郎')
    expect(onSpeakerRename).toHaveBeenCalledWith('desktop#dia-001#1', '田中 太郎')
    // 確定後は入力が閉じる
    expect(screen.queryByTestId('speaker-name-input')).toBeNull()
  })

  it('IME 変換確定中の Enter では確定しない', () => {
    const onSpeakerRename = vi.fn()
    const lines = [
      line({ speakerKey: 'desktop#dia-001#0', speakerName: '相手 1', start: 0 })
    ]
    renderBody(lines, { onSpeakerRename })

    fireEvent.click(screen.getByTestId('speaker-name'))
    const input = screen.getByTestId('speaker-name-input')
    fireEvent.change(input, { target: { value: '山田' } })
    // isComposing = true の Enter は無視する
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    expect(onSpeakerRename).not.toHaveBeenCalled()
  })

  it('Escape で取り消し（onSpeakerRename は呼ばれない）', () => {
    const onSpeakerRename = vi.fn()
    const lines = [
      line({ speakerKey: 'desktop#dia-001#0', speakerName: '相手 1', start: 0 })
    ]
    renderBody(lines, { onSpeakerRename })

    fireEvent.click(screen.getByTestId('speaker-name'))
    const input = screen.getByTestId('speaker-name-input')
    fireEvent.change(input, { target: { value: '別の名前' } })
    fireEvent.keyDown(input, { key: 'Escape' })

    expect(onSpeakerRename).not.toHaveBeenCalled()
    expect(screen.queryByTestId('speaker-name-input')).toBeNull()
  })

  it('空文字で確定すると名前の削除として onSpeakerRename に空文字が渡る', () => {
    const onSpeakerRename = vi.fn()
    const lines = [
      line({ speakerKey: 'desktop#dia-001#0', speakerName: '田中さん', start: 0 })
    ]
    renderBody(lines, { onSpeakerRename })

    fireEvent.click(screen.getByTestId('speaker-name'))
    const input = screen.getByTestId('speaker-name-input')
    fireEvent.change(input, { target: { value: '  ' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(onSpeakerRename).toHaveBeenCalledWith('desktop#dia-001#0', '')
  })

  it('speakerKey がないターンは名前クリックできない', () => {
    const onSpeakerRename = vi.fn()
    const lines = [line({ speaker: 'other', start: 0 })]
    renderBody(lines, { onSpeakerRename })
    expect(screen.queryByTestId('speaker-name')).toBeNull()
  })

  it('onSpeakerRename 未指定なら名前はクリックできない', () => {
    const lines = [
      line({ speakerKey: 'desktop#dia-001#0', speakerName: '相手 1', start: 0 })
    ]
    renderBody(lines)
    expect(screen.queryByTestId('speaker-name')).toBeNull()
  })

  it('変更不要な確定（同じ名前）では onSpeakerRename を呼ばない', () => {
    const onSpeakerRename = vi.fn()
    const lines = [
      line({ speakerKey: 'desktop#dia-001#0', speakerName: '田中さん', start: 0 })
    ]
    renderBody(lines, { onSpeakerRename })

    fireEvent.click(screen.getByTestId('speaker-name'))
    const input = screen.getByTestId('speaker-name-input')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSpeakerRename).not.toHaveBeenCalled()
  })
})
