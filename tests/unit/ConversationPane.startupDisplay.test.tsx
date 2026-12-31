// @vitest-environment jsdom
/**
 * ケース5: ライブ画面から保存後の画面への遷移（1c）
 *
 * 録音開始中に受信した冒頭の発言が
 * - 開始完了後のライブ画面に表示される
 * - 停止後の会話画面でも（保存された transcript の再読込で）同じ発言が存在する
 * - 重複・欠落・順序逆転がない
 * ことを実際の React コンポーネントの表示で検証する。
 */
import { describe, it, expect, vi } from 'vitest'
import { act, screen, waitFor } from '@testing-library/react'
import {
  SESSION_ID,
  api,
  probe,
  makeConfig,
  renderPane,
  lastService,
  sessionStore,
  finishedSession
} from '../helpers/conversationPaneHarness'
import type { ChunkTranscriptionResult } from '@shared/types'

/** createSession を手動解決に差し替える */
const deferCreateSession = () => {
  let resolveCreate: (value: { id: string }) => void = () => undefined
  sessionStore.createSession.mockImplementation(
    () =>
      new Promise<{ id: string }>((resolve) => {
        resolveCreate = resolve
      })
  )
  return () => resolveCreate({ id: SESSION_ID })
}

const emitChunk = async (chunkNumber: number) => {
  await act(async () => {
    await lastService().onChunkReady({
      chunk: new Blob([new Uint8Array(100)]),
      chunkNumber,
      timestamp: Date.now(),
      size: 100,
      durationSeconds: 3.0
    })
  })
}

const emitTranscription = async (chunkNumber: number, text: string) => {
  await act(async () => {
    await lastService().onTranscriptionResult({
      chunkNumber,
      text,
      segments: [],
      timestamp: Date.now()
    } as ChunkTranscriptionResult)
  })
}

describe('ケース5: ライブ画面から保存後の画面への遷移', () => {
  it('開始中に受信した冒頭の発言がライブ表示に残り、停止後の会話画面にも同じ発言が存在する', async () => {
    // 保存された transcript を捕捉し、再読込（sessionLoadTranscript）が
    // 実際に保存された内容を返すようにする（ディスク再読込の模擬）
    const captured = { transcript: null as null | { segments: Array<{ start: number; end: number; text: string }> } }
    sessionStore.saveTranscript.mockImplementation((_sessionId: string, transcript: never) => {
      captured.transcript = JSON.parse(JSON.stringify(transcript)) as typeof captured.transcript
      return Promise.resolve(undefined)
    })
    // 停止後の再読込は live transcript を持つセッションを返す
    api.sessionLoad = vi.fn().mockResolvedValue({
      ...finishedSession,
      transcripts: [
        {
          id: 'live-001',
          file: 'transcripts/live-001.json',
          mode: 'live',
          engine: 'speech.cpp',
          model: 'small',
          sourceId: 'microphone',
          language: 'ja',
          status: 'completed',
          createdAt: new Date().toISOString()
        }
      ]
    })
    api.sessionLoadTranscript = vi.fn().mockImplementation(() => {
      const base = {
        version: 1,
        id: 'live-001',
        sessionId: SESSION_ID,
        mode: 'live',
        engine: 'speech.cpp',
        model: 'small',
        sourceId: 'microphone',
        language: 'ja',
        status: 'completed',
        createdAt: new Date().toISOString(),
        edited: false
      }
      return Promise.resolve(
        captured.transcript
          ? { ...base, segments: captured.transcript.segments }
          : { ...base, segments: [] }
      )
    })

    const resolveCreate = deferCreateSession()
    await renderPane()

    // 録音開始（セッション作成は保留中）
    let startPromise: Promise<string | null> | null = null
    await act(async () => {
      startPromise = probe.ctx!.startRecording(makeConfig())
    })
    await waitFor(() => expect(lastService()).toBeTruthy())

    // セッション作成の完了前に冒頭の発言が届く
    await emitChunk(1)
    await emitTranscription(1, '冒頭の発言です')
    await emitChunk(2)
    await emitTranscription(2, '続きの発言です')

    // 開始完了 → ライブ画面に冒頭の発言が表示される
    await act(async () => {
      resolveCreate()
    })
    await act(async () => {
      await startPromise
    })
    await waitFor(() => {
      expect(screen.getByText('冒頭の発言です')).toBeTruthy()
    })
    expect(screen.getByText('続きの発言です')).toBeTruthy()
    expect(screen.getByTestId('rec-badge')).toBeTruthy()

    // transcript の保存を待ってから停止する
    await waitFor(() => expect(captured.transcript).not.toBeNull())
    await waitFor(() => {
      const texts = captured.transcript!.segments.map((s) => s.text)
      expect(texts).toContain('冒頭の発言です')
      expect(texts).toContain('続きの発言です')
    })

    // 録音停止 → 会話後ビューで同じセッションが開く
    await act(async () => {
      screen.getByTestId('stop-recording').click()
    })
    await waitFor(() => {
      expect(screen.getByTestId('conversation-title')).toBeTruthy()
    })

    // 保存後の会話画面に同じ発言が存在する（重複・欠落・順序逆転なし）
    await waitFor(() => {
      expect(screen.getByText('冒頭の発言です')).toBeTruthy()
    })
    expect(screen.getByText('続きの発言です')).toBeTruthy()
    // 順序: 冒頭 → 続き
    const first = captured.transcript!.segments.find((s) => s.text === '冒頭の発言です')!
    const second = captured.transcript!.segments.find((s) => s.text === '続きの発言です')!
    expect(first.start).toBeLessThan(second.start)
    // 重複なし
    expect(
      captured.transcript!.segments.filter((s) => s.text === '冒頭の発言です')
    ).toHaveLength(1)
  })
})
