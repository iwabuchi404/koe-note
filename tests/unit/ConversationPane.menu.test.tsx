// @vitest-environment jsdom
/**
 * ConversationPane - メニュー・ジョブ完了リロード・重複解消・再文字起こし
 */
import { describe, it, expect, vi } from 'vitest'
import { act, screen, waitFor, fireEvent } from '@testing-library/react'
import type { Session } from '@shared/session'
import type { TranscriptionJob } from '@shared/transcriptionJob'
import {
  SESSION_ID,
  api,
  probe,
  markedSession,
  markedTranscript,
  separateSession,
  separateTranscripts,
  dupSession,
  dupTranscripts,
  renderPane
} from '../helpers/conversationPaneHarness'

describe('ConversationPane（S5: 会話中→会話後）', () => {
  it('ST-2: 表示中セッションのジョブ完了で自動リロード・他セッションは無視', async () => {
    // ジョブ更新イベントをテスト側から発火できるよう購読コールバックを捕まえる
    let jobListener: ((job: TranscriptionJob) => void) | null = null
    api.onTranscriptionJobUpdate = vi.fn((cb: (job: TranscriptionJob) => void) => {
      jobListener = cb
      return () => { jobListener = null }
    })
    api.sessionLoad = vi.fn().mockResolvedValue(markedSession)
    api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)

    await renderPane()
    await act(async () => {
      probe.ws!.select({ kind: 'session', sessionId: SESSION_ID })
    })
    await waitFor(() => {
      expect(screen.getByTestId('conversation-title')).toBeTruthy()
    })
    expect(jobListener).not.toBeNull()

    // 他セッションの完了は無視する
    vi.mocked(api.sessionLoad).mockClear()
    act(() => {
      jobListener!({
        id: 'j-other',
        target: { type: 'session-fill', sessionId: 'other_session', sourceId: 'microphone', transcriptId: 'live-001' },
        engine: 'faster-whisper',
        model: 'small',
        language: 'ja',
        status: 'completed',
        createdAt: new Date().toISOString()
      })
    })
    // running 状態でもリロードしない
    act(() => {
      jobListener!({
        id: 'j-run',
        target: { type: 'session', sessionId: SESSION_ID, sourceId: 'microphone' },
        engine: 'faster-whisper',
        model: 'small',
        language: 'ja',
        status: 'running',
        createdAt: new Date().toISOString()
      })
    })
    expect(api.sessionLoad).not.toHaveBeenCalled()

    // 表示中セッションの完了ジョブ → 読み直し
    act(() => {
      jobListener!({
        id: 'j-fill',
        target: { type: 'session-fill', sessionId: SESSION_ID, sourceId: 'microphone', transcriptId: 'live-001' },
        engine: 'faster-whisper',
        model: 'small',
        language: 'ja',
        status: 'completed',
        createdAt: new Date().toISOString()
      })
    })
    await waitFor(() => {
      expect(api.sessionLoad).toHaveBeenCalledWith(SESSION_ID)
    })
  })

  it('S7: 「⋯」メニュー — transcript 切替・全文コピー・削除', async () => {
    // 2 transcript のセッション（切替が出る条件）
    const session2: Session = {
      ...markedSession,
      transcripts: [
        ...markedSession.transcripts,
        { ...markedSession.transcripts[0], id: 'tr-2', file: 'transcripts/tr-2.json', mode: 'post', model: 'large' }
      ]
    }
    api.sessionLoad = vi.fn().mockResolvedValue(session2)
    const tr2 = { ...markedTranscript, id: 'tr-2', segments: [{ start: 0, end: 3, text: '別エンジンの結果' }] }
    api.sessionLoadTranscript = vi.fn().mockImplementation((_sid: string, tid: string) =>
      Promise.resolve(tid === 'tr-2' ? tr2 : markedTranscript)
    )
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.assign(navigator, { clipboard: { writeText } })

    await renderPane()
    await act(async () => {
      probe.ws!.select({ kind: 'session', sessionId: SESSION_ID })
    })
    await waitFor(() => {
      expect(screen.getByTestId('conversation-title')).toBeTruthy()
    })

    // メニューを開く → transcript 切替が出る
    await act(async () => {
      screen.getByTestId('conversation-menu').click()
    })
    expect(screen.getByTestId('transcript-all')).toBeTruthy()
    // S10: ラベルに音源が含まれる（tr-1/tr-2 は microphone ソース）
    expect(screen.getByTestId('transcript-tr-1').textContent).toContain('マイク')
    expect(screen.getByTestId('transcript-tr-2').textContent).toContain('マイク')
    // tr-2 だけを表示
    await act(async () => {
      screen.getByTestId('transcript-tr-2').click()
    })
    await waitFor(() => {
      expect(screen.getByText('別エンジンの結果')).toBeTruthy()
    })
    expect(screen.queryByText('最初の発言です')).toBeNull()

    // 全文コピー（表示中の transcript のみ）
    await act(async () => {
      screen.getByTestId('conversation-menu').click()
    })
    await act(async () => {
      screen.getByTestId('menu-copy').click()
    })
    await waitFor(() => {
      expect(writeText).toHaveBeenCalled()
    })
    expect(writeText.mock.calls[0][0]).toContain('別エンジンの結果')
    expect(writeText.mock.calls[0][0]).not.toContain('最初の発言です')

    // 削除 → 確認パネル → sessionDelete + 選択解除
    await act(async () => {
      screen.getByTestId('conversation-menu').click()
    })
    await act(async () => {
      screen.getByTestId('menu-delete').click()
    })
    await act(async () => {
      screen.getByTestId('delete-go').click()
    })
    await waitFor(() => {
      expect(api.sessionDelete).toHaveBeenCalledWith(SESSION_ID)
    })
    expect(probe.ws!.selection).toBeNull()
  })

  it('ST-5: 同一ソースの live+post が「すべて」で二重表示されない', async () => {
    api.sessionLoad = vi.fn().mockResolvedValue(dupSession)
    api.sessionLoadTranscript = vi.fn().mockImplementation((_sid: string, tid: string) =>
      Promise.resolve(dupTranscripts[tid])
    )

    await renderPane()
    await act(async () => {
      probe.ws!.select({ kind: 'session', sessionId: SESSION_ID })
    })
    await waitFor(() => {
      expect(screen.getByTestId('conversation-title')).toBeTruthy()
    })

    // post が代表選出され、同じ発言テキストは1行だけ出る
    const matches = screen.getAllByText('重複する発言')
    expect(matches).toHaveLength(1)
  })

  it('ST-5: 「すべて」音源の再文字起こしは有効な全ソースへジョブを投入する', async () => {
    api.sessionLoad = vi.fn().mockResolvedValue(separateSession)
    api.sessionLoadTranscript = vi.fn().mockImplementation((_sid: string, tid: string) =>
      Promise.resolve(separateTranscripts[tid])
    )
    let jobSeq = 0
    api.transcriptionEnqueueJob = vi.fn().mockImplementation((req) =>
      Promise.resolve({
        id: `job-${++jobSeq}`,
        target: req.target,
        engine: req.engine ?? 'faster-whisper',
        model: req.model ?? 'small',
        language: req.language ?? 'ja',
        status: 'queued',
        createdAt: new Date().toISOString()
      })
    )

    await renderPane()
    await act(async () => {
      probe.ws!.select({ kind: 'session', sessionId: SESSION_ID })
    })
    await waitFor(() => {
      expect(screen.getByTestId('conversation-title')).toBeTruthy()
    })

    // ⋯ メニュー → 再文字起こし…
    await act(async () => {
      fireEvent.click(screen.getByTestId('conversation-menu'))
    })
    await act(async () => {
      fireEvent.click(screen.getByTestId('menu-retranscribe'))
    })

    // 対象音源セレクタが出て既定は「すべて」
    const sourceSelect = screen.getByTestId('retranscribe-source') as HTMLSelectElement
    expect(sourceSelect.value).toBe('all')

    await act(async () => {
      fireEvent.click(screen.getByTestId('retranscribe-go'))
    })
    await waitFor(() => {
      expect(api.transcriptionEnqueueJob).toHaveBeenCalledTimes(2)
    })
    const sourceIds = vi.mocked(api.transcriptionEnqueueJob).mock.calls.map(
      (c) => (c[0].target as { sourceId: string }).sourceId
    )
    expect(sourceIds.sort()).toEqual(['desktop', 'microphone'])
  })
})
