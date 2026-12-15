// @vitest-environment jsdom
/**
 * ConversationPane - 再生（シーク・2トラック同期・倍速・ショートカット・印行ツールバー）
 */
import { describe, it, expect, vi } from 'vitest'
import { act, screen, waitFor, fireEvent } from '@testing-library/react'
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
  it('再生位置の帯をクリック/ドラッグするとシークする', async () => {
    api.sessionLoad = vi.fn().mockResolvedValue(markedSession)
    api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)

    await renderPane()
    await act(async () => {
      probe.ws!.select({ kind: 'session', sessionId: SESSION_ID })
    })
    // 音声読込完了（再生ボタンが出る）まで待つ
    await waitFor(() => {
      expect(screen.getByTestId('play-toggle')).toBeTruthy()
    })

    // 帯の矩形を 100px 幅として中央（50%）をクリック → 10秒×0.5=5秒へ
    // jsdom には PointerEvent が無いため MouseEvent で pointer* 型を作る
    const track = screen.getByTestId('track')
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue({
      left: 0, right: 100, width: 100, top: 0, bottom: 4, height: 4, x: 0, y: 0,
      toJSON: () => ({})
    } as DOMRect)
    const ptr = (type: string, clientX: number, buttons = 1) =>
      new MouseEvent(type, { bubbles: true, cancelable: true, clientX, buttons })
    fireEvent(track, ptr('pointerdown', 50))
    await waitFor(() => {
      expect(screen.getByTestId('play-position').textContent).toContain('0:05')
    })

    // ドラッグ（pointermove with buttons=1）でさらに進める → 8秒
    fireEvent(track, ptr('pointermove', 80))
    await waitFor(() => {
      expect(screen.getByTestId('play-position').textContent).toContain('0:08')
    })

    // 範囲外はクランプ（左端より左 → 0秒）
    fireEvent(track, ptr('pointerdown', -20))
    await waitFor(() => {
      expect(screen.getByTestId('play-position').textContent).toContain('0:00')
    })
  })

  it('ST-3: separate 録音は2トラック読み込みで行クリック即再生・倍速・ショートカットが効く', async () => {
    api.sessionLoad = vi.fn().mockResolvedValue(separateSession)
    api.sessionLoadTranscript = vi.fn().mockImplementation((_sid: string, tid: string) =>
      Promise.resolve(separateTranscripts[tid])
    )

    await renderPane()
    await act(async () => {
      probe.ws!.select({ kind: 'session', sessionId: SESSION_ID })
    })
    await waitFor(() => {
      expect(screen.getByTestId('play-toggle')).toBeTruthy()
    })

    // マイクとPC音声の2トラックが読み込まれる
    const loads = vi.mocked(api.loadAudioFile).mock.calls
    expect(loads).toHaveLength(2)
    expect(loads.map((c) => c[1]).sort()).toEqual(['desktop', 'microphone'])

    // 行クリック → その行の開始位置から即再生（停止状態から再生へ）
    const lineEl = document.querySelector('[data-i="1"]')!
    expect(lineEl.textContent).toBe('相手の発言')
    await act(async () => {
      fireEvent.click(lineEl)
    })
    await waitFor(() => {
      expect(screen.getByTestId('play-position').textContent).toContain('0:03')
    })
    expect(screen.getByTestId('play-toggle').getAttribute('aria-label')).toBe('一時停止')
    // 再生位置（3秒）を含む行が .playing でハイライトされる
    expect(document.querySelector('[data-i="1"]')!.className).toContain('playing')
    expect(document.querySelector('[data-i="0"]')!.className).not.toContain('playing')

    // 倍速ボタン: 1 → 1.25 → 1.5 → 2 → 1
    const rate = screen.getByTestId('play-rate')
    expect(rate.textContent).toBe('1x')
    await act(async () => { fireEvent.click(rate) })
    expect(rate.textContent).toBe('1.25x')
    await act(async () => { fireEvent.click(rate) })
    expect(rate.textContent).toBe('1.5x')
    await act(async () => { fireEvent.click(rate) })
    expect(rate.textContent).toBe('2x')
    await act(async () => { fireEvent.click(rate) })
    expect(rate.textContent).toBe('1x')

    // キーボード: Space で一時停止 → 再押下で再生、←/→ で ±5秒
    await act(async () => {
      fireEvent.keyDown(window, { key: ' ' })
    })
    expect(screen.getByTestId('play-toggle').getAttribute('aria-label')).toBe('再生')
    await act(async () => {
      fireEvent.keyDown(window, { key: 'ArrowRight' })
    })
    await waitFor(() => {
      expect(screen.getByTestId('play-position').textContent).toContain('0:08')
    })
    await act(async () => {
      fireEvent.keyDown(window, { key: 'ArrowLeft' })
    })
    await waitFor(() => {
      expect(screen.getByTestId('play-position').textContent).toContain('0:03')
    })
  })

  it('ST-3: 印付き行クリックで「▶ 再生」ツールバーが出て印先頭から再生できる', async () => {
    api.sessionLoad = vi.fn().mockResolvedValue(markedSession)
    api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)

    await renderPane()
    await act(async () => {
      probe.ws!.select({ kind: 'session', sessionId: SESSION_ID })
    })
    await waitFor(() => {
      expect(screen.getByTestId('play-toggle')).toBeTruthy()
    })

    // 印のある行（data-i=1: 4-7秒, 決定）をクリック → ツールバーに「▶ 再生」
    const markedLine = document.querySelector('[data-i="1"]')!
    await act(async () => {
      fireEvent.mouseUp(markedLine)
      // handleBodyMouseUp は setTimeout(0) で遅延実行
      await new Promise((r) => setTimeout(r, 0))
    })
    await waitFor(() => {
      expect(screen.getByTestId('toolbar-play')).toBeTruthy()
    })

    await act(async () => {
      fireEvent.click(screen.getByTestId('toolbar-play'))
    })
    // 印先頭（4秒）から再生開始
    await waitFor(() => {
      expect(screen.getByTestId('play-position').textContent).toContain('0:04')
    })
    expect(screen.getByTestId('play-toggle').getAttribute('aria-label')).toBe('一時停止')
  })
})
