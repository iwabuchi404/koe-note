// @vitest-environment jsdom
/**
 * 検索ヒットからの行ジャンプのフォーカス移動（reliability-plan 0.5c / A8）
 *
 * 固定する挙動:
 *   - ジャンプ先の行へスクロール・ハイライトするだけでなくフォーカスが移る
 *   - キーボード利用者・スクリーンリーダーが移動先の行内容を把握できるようにするため
 */
import { describe, it, expect, vi } from 'vitest'
import { act, screen, waitFor } from '@testing-library/react'
import type { Session } from '@shared/session'
import { mergeSessionMeta } from '@shared/session'
import {
  SESSION_ID,
  api,
  probe,
  markedSession,
  markedTranscript,
  renderPane
} from '../helpers/conversationPaneHarness'

const mirrorSession = (initial: Session): void => {
  let current = initial
  api.sessionLoad = vi.fn().mockImplementation(() => Promise.resolve(current))
  api.sessionUpdate = vi.fn().mockImplementation((_id: string, patch: { meta?: Parameters<typeof mergeSessionMeta>[1] }) => {
    if (patch?.meta) current = mergeSessionMeta(current, patch.meta)
    return Promise.resolve(undefined)
  })
}

describe('searchHitFocus', () => {
  it('本文ヒットのジャンプで対象行にフォーカスが移りハイライトが付く', async () => {
    mirrorSession({ ...markedSession, meta: {} })
    api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)
    await renderPane()

    await act(async () => {
      probe.ws!.select({ kind: 'session', sessionId: SESSION_ID })
    })
    await waitFor(() => {
      expect(screen.getByTestId('conversation-title')).toBeTruthy()
    })
    // 本文が描画されるまで待つ
    await waitFor(() => {
      expect(document.querySelectorAll('.ln').length).toBe(3)
    })

    // start=8 のヒットは「これは重要な話です」の行（index 2）
    await act(async () => {
      probe.ws!.focusConversation({
        kind: 'session',
        key: SESSION_ID,
        transcriptId: null,
        start: 8
      })
    })

    await waitFor(() => {
      const el = document.querySelector('.ln[data-i="2"]')
      expect(el?.classList.contains('search-hit')).toBe(true)
    })
    const target = document.querySelector<HTMLElement>('.ln[data-i="2"]')!
    expect(document.activeElement).toBe(target)
    expect(target.textContent).toContain('これは重要な話です')
    // ジャンプ先としてフォーカスできるよう tabindex が引かれている
    expect(target.getAttribute('tabindex')).toBe('-1')
  })
})
