// @vitest-environment jsdom
/**
 * ConversationPane - タイトル・印一覧・発言のインライン修正
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, screen, waitFor, fireEvent } from '@testing-library/react'
import type { Session } from '@shared/session'
import { defaultConversationTitle } from '@shared/conversationList'
import {
  SESSION_ID,
  api,
  probe,
  markedSession,
  markedTranscript,
  separateSession,
  separateTranscripts,
  renderPane
} from '../helpers/conversationPaneHarness'

describe('ConversationPane（S5: 会話中→会話後）', () => {
  it('S10: タイトル未設定のセッションは生成タイトルを表示・編集でき、プロンプトにも使われる', async () => {
    const startedAt = '2026-11-20T09:30:00'
    const untitled: Session = {
      ...markedSession,
      recording: { startedAt, endedAt: '2026-11-20T09:40:00', durationSeconds: 600 },
      meta: {}
    }
    api.sessionLoad = vi.fn().mockResolvedValue(untitled)
    api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.assign(navigator, { clipboard: { writeText } })

    await renderPane()
    await act(async () => {
      probe.ws!.select({ kind: 'session', sessionId: SESSION_ID })
    })
    await waitFor(() => {
      expect(screen.getByTestId('conversation-title')).toBeTruthy()
    })

    // 一覧と同じ「M/D HH:mm の会話」をヘッダーに表示
    const expected = defaultConversationTitle(new Date(startedAt).getTime())
    const titleEl = screen.getByTestId('conversation-title')
    expect(titleEl.textContent).toBe(expected)

    // クリックで編集モードに入れる（初期値は表示タイトル）
    await act(async () => {
      titleEl.click()
    })
    const input = screen.getByTestId('title-input') as HTMLInputElement
    expect(input.value).toBe(expected)

    // プロンプト（AI 用にコピー）のヘッダーにも同じ値を使う
    await act(async () => {
      screen.getByTestId('copy-for-ai').click()
    })
    await waitFor(() => {
      expect(writeText).toHaveBeenCalled()
    })
    expect(writeText.mock.calls[0][0]).toContain(`会議「${expected}」`)
  })

  it('S6: 旧 marks は引用ブロックへ変換されノートに並び、AI 用にコピーできる', async () => {
    api.sessionLoad = vi.fn().mockResolvedValue(markedSession)
    api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.assign(navigator, { clipboard: { writeText } })

    await renderPane()
    await act(async () => {
      probe.ws!.select({ kind: 'session', sessionId: SESSION_ID })
    })
    await waitFor(() => {
      expect(screen.getByTestId('conversation-title')).toBeTruthy()
    })

    // 旧 meta.marks（決定・重要）が引用ブロックとして時刻順に並ぶ
    await waitFor(() => {
      expect(screen.getByTestId('note-block-count').textContent).toBe('2')
    })
    expect(screen.getByTestId('quote-tag-legacy-mark-m1').textContent).toBe('決定')
    expect(screen.getByTestId('quote-tag-legacy-mark-m2').textContent).toBe('重要')
    expect(screen.getByTestId('quote-text-legacy-mark-m1').textContent).toContain('これが決定事項です')
    expect(screen.getByTestId('quote-text-legacy-mark-m2').textContent).toContain('これは重要な話です')

    // AI 用にコピー → 印接頭辞つきプロンプトをコピー
    await act(async () => {
      screen.getByTestId('copy-for-ai').click()
    })
    await waitFor(() => {
      expect(writeText).toHaveBeenCalled()
    })
    const copied = writeText.mock.calls[0][0] as string
    expect(copied).toContain('【決定】')
    expect(copied).toContain('【重要】')
    expect(copied).toContain('これが決定事項です')
  })

  describe('発言のインライン修正（MT-5）', () => {
    beforeEach(() => {
      api.sessionSaveTranscript = vi.fn().mockResolvedValue(undefined)
    })

    it('ダブルクリックで編集開始 → Enter で transcript を保存して表示更新', async () => {
      api.sessionLoad = vi.fn().mockResolvedValue(markedSession)
      api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)
      await renderPane()
      await act(async () => {
        probe.ws!.select({ kind: 'session', sessionId: SESSION_ID })
      })
      await waitFor(() => expect(screen.getByText('最初の発言です')).toBeTruthy())

      fireEvent.doubleClick(screen.getByText('最初の発言です'))
      const editor = screen.getByTestId('line-edit') as HTMLTextAreaElement
      fireEvent.change(editor, { target: { value: '最初の発言です（修正）' } })
      fireEvent.keyDown(editor, { key: 'Enter' })

      await waitFor(() =>
        expect(api.sessionSaveTranscript).toHaveBeenCalledWith(
          SESSION_ID,
          expect.objectContaining({
            id: 'tr-1',
            edited: true,
            segments: expect.arrayContaining([
              expect.objectContaining({ text: '最初の発言です（修正）' })
            ])
          })
        )
      )
      // 表示も更新される
      await waitFor(() => expect(screen.getByText('最初の発言です（修正）')).toBeTruthy())
    })

    it('「すべて」表示でも対象 transcript にだけ書き戻す', async () => {
      api.sessionLoad = vi.fn().mockResolvedValue(separateSession)
      api.sessionLoadTranscript = vi.fn().mockImplementation((_sid: string, tid: string) =>
        Promise.resolve(separateTranscripts[tid])
      )
      await renderPane()
      await act(async () => {
        probe.ws!.select({ kind: 'session', sessionId: SESSION_ID })
      })
      await waitFor(() => expect(screen.getByText('相手の発言')).toBeTruthy())

      fireEvent.doubleClick(screen.getByText('相手の発言'))
      const editor = screen.getByTestId('line-edit') as HTMLTextAreaElement
      fireEvent.change(editor, { target: { value: '相手の発言（修正）' } })
      fireEvent.keyDown(editor, { key: 'Enter' })

      await waitFor(() =>
        expect(api.sessionSaveTranscript).toHaveBeenCalledWith(
          SESSION_ID,
          expect.objectContaining({
            id: 'tr-pc',
            edited: true,
            segments: [expect.objectContaining({ text: '相手の発言（修正）' })]
          })
        )
      )
      // tr-mic は保存対象にならない
      const calls = vi.mocked(api.sessionSaveTranscript).mock.calls.map(
        (c) => (c[1] as { id: string }).id
      )
      expect(calls).toEqual(['tr-pc'])
    })

    it('Escape で取消（保存しない）', async () => {
      api.sessionLoad = vi.fn().mockResolvedValue(markedSession)
      api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)
      await renderPane()
      await act(async () => {
        probe.ws!.select({ kind: 'session', sessionId: SESSION_ID })
      })
      await waitFor(() => expect(screen.getByText('最初の発言です')).toBeTruthy())

      fireEvent.doubleClick(screen.getByText('最初の発言です'))
      const editor = screen.getByTestId('line-edit') as HTMLTextAreaElement
      fireEvent.change(editor, { target: { value: '書き換えた' } })
      fireEvent.keyDown(editor, { key: 'Escape' })

      expect(screen.queryByTestId('line-edit')).toBeNull()
      expect(api.sessionSaveTranscript).not.toHaveBeenCalled()
    })

    it('IME 変換中の Enter では確定しない（UP-2）', async () => {
      api.sessionLoad = vi.fn().mockResolvedValue(markedSession)
      api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)
      await renderPane()
      await act(async () => {
        probe.ws!.select({ kind: 'session', sessionId: SESSION_ID })
      })
      await waitFor(() => expect(screen.getByText('最初の発言です')).toBeTruthy())

      fireEvent.doubleClick(screen.getByText('最初の発言です'))
      const editor = screen.getByTestId('line-edit')
      fireEvent.keyDown(editor, { key: 'Enter', isComposing: true })

      // 編集は継続し保存もされない
      expect(screen.getByTestId('line-edit')).toBeTruthy()
      expect(api.sessionSaveTranscript).not.toHaveBeenCalled()
    })
  })
})
