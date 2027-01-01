// @vitest-environment jsdom
import React from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import LoadingOverlay from '@renderer/shared/LoadingOverlay'
import type { Session } from '@shared/session'
import {
  api, probe, renderPane, markedSession, markedTranscript, makeConfig,
  emitChunkAndTranscription, lastService, SESSION_ID
} from '../helpers/conversationPaneHarness'

const select = (sessionId: string) => act(async () => {
  probe.ws!.select({ kind: 'session', sessionId })
})

afterEach(() => { vi.useRealTimers() })

it('短い処理では表示せず、待機が続く間は文言だけを更新する', () => {
  vi.useFakeTimers()
  const view = (loading: boolean, message: string) => (
    <LoadingOverlay loading={loading} message={message}><p>本文</p></LoadingOverlay>
  )
  const { rerender } = render(view(true, '読み込み中'))
  act(() => { vi.advanceTimersByTime(199) })
  expect(screen.queryByRole('status')).toBeNull()
  rerender(view(false, '読み込み中'))
  act(() => { vi.advanceTimersByTime(300) })
  expect(screen.queryByRole('status')).toBeNull()
  rerender(view(true, '保存中'))
  act(() => { vi.advanceTimersByTime(200) })
  expect(screen.getByRole('status').textContent).toBe('保存中')
  rerender(view(true, '確定中'))
  expect(screen.getByRole('status').textContent).toBe('確定中')
  rerender(view(false, '確定中'))
  expect(screen.queryByRole('status')).toBeNull()
})

it('A→B→C で両ペインを維持し、B の遅い応答は C を置き換えない', async () => {
  vi.useFakeTimers()
  let finishB!: (s: Session) => void
  api.sessionLoad = vi.fn(async (id: string) => id === 'B'
    ? new Promise<Session>(resolve => { finishB = resolve })
    : { ...markedSession, id, meta: { ...markedSession.meta, title: id } })
  api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)
  await renderPane()
  await select('A')
  const title = screen.getByTestId('conversation-title')
  const quote = screen.getByTestId('quote-text-legacy-mark-m1')
  await select('B')
  expect(screen.getByTestId('conversation-title')).toBe(title)
  expect(screen.getByTestId('quote-text-legacy-mark-m1')).toBe(quote)
  expect(title.closest('[inert]')).toBeTruthy()
  expect(quote.closest('[inert]')).toBeTruthy()
  expect(screen.queryByText('会話を読み込んでいます…')).toBeNull()
  act(() => { vi.advanceTimersByTime(250) })
  expect(screen.getByText('会話を読み込んでいます…')).toBeTruthy()
  await select('C')
  await act(async () => { finishB({ ...markedSession, id: 'B' }) })
  expect(screen.getByTestId('conversation-title').textContent).toBe('C')
  expect(document.querySelector('[inert]')).toBeNull()
})

it('録音停止中は本文を残し、別会話を選んだら保存完了後もその会話を保つ', async () => {
  vi.useFakeTimers()
  api.sessionLoad = vi.fn(async (id: string) => ({ ...markedSession, id, meta: { title: id } }))
  await renderPane()
  await act(async () => { await probe.ctx!.startRecording(makeConfig()) })
  await select(SESSION_ID)
  await emitChunkAndTranscription('最後のひとこと')
  let finish!: (b: Blob) => void
  lastService().stop.mockImplementation(() => new Promise<Blob>(resolve => { finish = resolve }))
  await act(async () => { fireEvent.click(screen.getByTestId('stop-recording')) })
  act(() => { vi.advanceTimersByTime(250) })
  expect(screen.getByText('最後のひとこと')).toBeTruthy()
  expect(screen.getByText('録音を保存しています…')).toBeTruthy()
  await select('B')
  await act(async () => { finish(new Blob()) })
  expect(screen.getByTestId('conversation-title').textContent).toBe('B')
  expect(screen.queryByText('録音を保存しています…')).toBeNull()
})
