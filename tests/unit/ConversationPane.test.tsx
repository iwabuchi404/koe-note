// @vitest-environment jsdom
/**
 * ConversationPane - 会話中→会話後の遷移（S5 完了条件）
 *
 * - 録音開始で会話中ビュー（経過時間・終了・案を出す・音量メーター）
 * - 文字起こし結果がライブ本文に並ぶ
 * - 終了すると同じセッションが会話後ビューで開く
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, render, screen, waitFor, fireEvent } from '@testing-library/react'
import type { ChunkReadyEvent, RecordingStats } from '@renderer/features/recording/services/AudioWorkletRecordingService'
import type { ChunkTranscriptionResult } from '@shared/types'
import {
  RecordingProvider,
  useRecordingContext,
  type AdvancedRecordingConfig
} from '@renderer/features/recording/RecordingContext'
import { WorkspaceProvider, useWorkspace } from '@renderer/features/workspace/WorkspaceContext'
import { SettingsProvider } from '@renderer/features/settings/SettingsContext'
import { ActiveConversationProvider } from '@renderer/features/conversation/ActiveConversationContext'
import ConversationPane from '@renderer/features/conversation/ConversationPane'
import RecordsPane from '@renderer/features/conversation/RecordsPane'
import { defaultConversationTitle } from '@shared/conversationList'
import { createMockElectronAPI } from '@renderer/shared/utils/MockElectronAPI'
import type { Session } from '@shared/session'
import type { TranscriptionJob } from '@shared/transcriptionJob'
import React from 'react'

// ---- AudioWorkletRecordingService のモック ----
const serviceState = vi.hoisted(() => ({
  /** true の間 startWithConfig を失敗させる（開始失敗バナーの検証用） */
  failStart: false,
  instances: [] as Array<{
    onChunkReady: (event: ChunkReadyEvent) => Promise<void>
    onError: (error: Error) => void
    onStatsUpdate: (stats: RecordingStats) => void
    onTranscriptionResult: (result: ChunkTranscriptionResult) => Promise<void>
    onTranscriptionProgress: (progress: unknown) => void
    setTranscriptionConfig: ReturnType<typeof vi.fn>
    setChunkSizeThreshold: ReturnType<typeof vi.fn>
    setOutputFormat: ReturnType<typeof vi.fn>
    startWithConfig: ReturnType<typeof vi.fn>
    stop: ReturnType<typeof vi.fn>
  }>
}))

vi.mock('@renderer/features/recording/services/AudioWorkletRecordingService', () => ({
  AudioWorkletRecordingService: class {
    onChunkReady: (event: ChunkReadyEvent) => Promise<void>
    onError: (error: Error) => void
    onStatsUpdate: (stats: RecordingStats) => void
    onTranscriptionResult: (result: ChunkTranscriptionResult) => Promise<void>
    onTranscriptionProgress: (progress: unknown) => void
    setTranscriptionConfig = vi.fn()
    setChunkSizeThreshold = vi.fn()
    setOutputFormat = vi.fn()
    startWithConfig = vi.fn().mockImplementation(() =>
      serviceState.failStart
        ? Promise.reject(new Error('start failed'))
        : Promise.resolve(undefined)
    )
    stop = vi.fn().mockResolvedValue(new Blob(['final']))

    constructor(
      onChunkReady: (event: ChunkReadyEvent) => Promise<void>,
      onError: (error: Error) => void,
      onStatsUpdate: (stats: RecordingStats) => void,
      onTranscriptionResult: (result: ChunkTranscriptionResult) => Promise<void>,
      onTranscriptionProgress: (progress: unknown) => void
    ) {
      this.onChunkReady = onChunkReady
      this.onError = onError
      this.onStatsUpdate = onStatsUpdate
      this.onTranscriptionResult = onTranscriptionResult
      this.onTranscriptionProgress = onTranscriptionProgress
      serviceState.instances.push(this)
    }
  }
}))

const sessionStore = vi.hoisted(() => ({
  createSession: vi.fn(),
  appendChunk: vi.fn(),
  updateSession: vi.fn(),
  saveTranscript: vi.fn()
}))

vi.mock('@renderer/features/recording/services/IpcSessionStore', () => ({
  IpcSessionStore: class {
    createSession = sessionStore.createSession
    appendChunk = sessionStore.appendChunk
    updateSession = sessionStore.updateSession
    saveTranscript = sessionStore.saveTranscript
  }
}))

const SESSION_ID = '20261115_134200_x4f2'

const finishedSession: Session = {
  version: 2,
  id: SESSION_ID,
  createdAt: new Date().toISOString(),
  state: 'completed',
  recording: {
    startedAt: new Date().toISOString(),
    endedAt: new Date().toISOString(),
    durationSeconds: 10
  },
  sources: [
    {
      id: 'microphone',
      kind: 'microphone',
      enabled: true,
      audio: {
        dir: 'audio/microphone',
        format: 'mp3',
        encoding: { sampleRate: 44100, channels: 1, bitDepth: 16, mp3BitrateKbps: 128 },
        chunks: []
      }
    }
  ],
  transcripts: [],
  meta: {}
}

// 印付きセッション（S6 記録パネル用）
const markedSession: Session = {
  ...finishedSession,
  transcripts: [
    {
      id: 'tr-1',
      file: 'transcripts/tr-1.json',
      mode: 'post',
      engine: 'faster-whisper',
      model: 'small',
      sourceId: 'microphone',
      language: 'ja',
      status: 'completed',
      createdAt: new Date().toISOString()
    }
  ],
  meta: {
    marks: [
      { id: 'm1', kind: 'decision', start: 4, end: 7 },
      { id: 'm2', kind: 'important', start: 8, end: 11 }
    ]
  }
}

const markedTranscript = {
  version: 1 as const,
  id: 'tr-1',
  sessionId: SESSION_ID,
  mode: 'post' as const,
  engine: 'faster-whisper',
  model: 'small',
  sourceId: 'microphone',
  language: 'ja',
  status: 'completed' as const,
  createdAt: new Date().toISOString(),
  edited: false,
  segments: [
    { start: 0, end: 3, text: '最初の発言です' },
    { start: 4, end: 7, text: 'これが決定事項です' },
    { start: 8, end: 11, text: 'これは重要な話です' }
  ]
}

// separate（マイク＋PC音声）セッション（ST-3 同期再生用）
const separateSession: Session = {
  ...markedSession,
  // 印の無い行をクリックして即再生を検証するため marks は持たせない
  meta: {},
  sources: [
    {
      id: 'microphone',
      kind: 'microphone',
      enabled: true,
      audio: {
        dir: 'audio/microphone',
        format: 'mp3',
        encoding: { sampleRate: 44100, channels: 1, bitDepth: 16, mp3BitrateKbps: 128 },
        chunks: [
          { file: 'audio/microphone/chunk_000.mp3', bytes: 1000, audioOffsetSeconds: 0, durationSeconds: 10, recordedAt: new Date().toISOString(), chunkNumber: 1 }
        ]
      }
    },
    {
      id: 'desktop',
      kind: 'desktop',
      enabled: true,
      audio: {
        dir: 'audio/desktop',
        format: 'mp3',
        encoding: { sampleRate: 44100, channels: 1, bitDepth: 16, mp3BitrateKbps: 128 },
        chunks: [
          { file: 'audio/desktop/chunk_000.mp3', bytes: 1000, audioOffsetSeconds: 0, durationSeconds: 10, recordedAt: new Date().toISOString(), chunkNumber: 1 }
        ]
      }
    }
  ],
  transcripts: [
    { ...markedSession.transcripts[0], id: 'tr-mic', file: 'transcripts/tr-mic.json', mode: 'live', sourceId: 'microphone' },
    { ...markedSession.transcripts[0], id: 'tr-pc', file: 'transcripts/tr-pc.json', mode: 'live', sourceId: 'desktop' }
  ]
}

const separateTranscripts: Record<string, typeof markedTranscript> = {
  'tr-mic': { ...markedTranscript, id: 'tr-mic', mode: 'live', sourceId: 'microphone', segments: [{ start: 0, end: 3, text: '自分の発言' }] },
  'tr-pc': { ...markedTranscript, id: 'tr-pc', mode: 'live', sourceId: 'desktop', segments: [{ start: 3, end: 6, text: '相手の発言' }] }
}

// 同一ソースに live+post が並ぶセッション（ST-5 重複表示検証用）
const dupSession: Session = {
  ...markedSession,
  meta: {},
  transcripts: [
    { ...markedSession.transcripts[0], id: 'tr-live', file: 'transcripts/tr-live.json', mode: 'live' },
    { ...markedSession.transcripts[0], id: 'tr-post', file: 'transcripts/tr-post.json', mode: 'post' }
  ]
}

const dupTranscripts: Record<string, typeof markedTranscript> = {
  'tr-live': { ...markedTranscript, id: 'tr-live', mode: 'live', segments: [{ start: 0, end: 3, text: '重複する発言' }] },
  'tr-post': { ...markedTranscript, id: 'tr-post', mode: 'post', segments: [{ start: 0, end: 3, text: '重複する発言' }] }
}


const probe: {
  ctx: ReturnType<typeof useRecordingContext> | null
  ws: ReturnType<typeof useWorkspace> | null
} = { ctx: null, ws: null }
const Probe: React.FC = () => {
  probe.ctx = useRecordingContext()
  probe.ws = useWorkspace()
  return null
}

const makeConfig = (): AdvancedRecordingConfig => ({
  recordingSettings: {
    source: 'microphone',
    chunkSize: 64,
    chunkDuration: 3.0,
    chunkSizeMode: 'duration',
    format: 'mp3'
  },
  transcriptionSettings: {
    enabled: true,
    serverUrl: 'ws://localhost:8770',
    language: 'ja',
    model: 'small'
  }
})

const lastService = () => serviceState.instances[serviceState.instances.length - 1]

const emitChunkAndTranscription = async (text: string, chunkNumber = 1) => {
  await act(async () => {
    await lastService().onChunkReady({
      chunk: new Blob([new Uint8Array(100)]),
      chunkNumber,
      timestamp: Date.now(),
      size: 100
    })
  })
  await act(async () => {
    await lastService().onTranscriptionResult({
      chunkNumber,
      text,
      segments: [],
      timestamp: Date.now()
    })
  })
}

let api: ReturnType<typeof createMockElectronAPI>

describe('ConversationPane（S5: 会話中→会話後）', () => {
  beforeEach(() => {
    serviceState.instances = []
    serviceState.failStart = false
    window.localStorage.clear()
    vi.clearAllMocks()
    sessionStore.createSession.mockResolvedValue({ id: SESSION_ID })
    sessionStore.appendChunk.mockResolvedValue({ file: 'audio/microphone/chunk_000.mp3' })
    sessionStore.updateSession.mockResolvedValue(undefined)
    sessionStore.saveTranscript.mockResolvedValue(undefined)
    probe.ctx = null
    probe.ws = null

    api = createMockElectronAPI()
    api.sessionLoad = vi.fn().mockResolvedValue(finishedSession)
    api.sessionLoadTranscript = vi.fn().mockResolvedValue({
      version: 1,
      id: 'live-001',
      sessionId: SESSION_ID,
      mode: 'live',
      engine: 'faster-whisper',
      model: 'small',
      sourceId: 'microphone',
      language: 'ja',
      status: 'completed',
      createdAt: new Date().toISOString(),
      edited: false,
      segments: []
    })
    api.sessionUpdate = vi.fn().mockResolvedValue(undefined)
    api.sessionDelete = vi.fn().mockResolvedValue(undefined)
    api.loadAudioFile = vi.fn().mockResolvedValue('data:audio/mpeg;base64,AAAA')
    window.electronAPI = api
  })

  const renderPane = async () => {
    await act(async () => {
      render(
        <SettingsProvider>
          <WorkspaceProvider>
            <RecordingProvider>
              <ActiveConversationProvider>
                <Probe />
                <ConversationPane />
                <RecordsPane />
              </ActiveConversationProvider>
            </RecordingProvider>
          </WorkspaceProvider>
        </SettingsProvider>
      )
    })
  }

  it('録音開始→ライブ表示→終了で同じ会話が会話後で開く', async () => {
    await renderPane()

    // 空状態
    expect(screen.getByTestId('new-conversation-empty')).toBeTruthy()

    // 録音開始 → 会話中ビュー
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    expect(screen.getByTestId('rec-badge')).toBeTruthy()
    expect(screen.getByTestId('stop-recording')).toBeTruthy()
    expect(screen.getByTestId('volume-meter')).toBeTruthy()
    expect(screen.getByTestId('ideas-button')).toBeTruthy()

    // 文字起こし結果がライブ本文に出る
    await emitChunkAndTranscription('ライブの発言です')
    await waitFor(() => {
      expect(screen.getByText('ライブの発言です')).toBeTruthy()
    })

    // 終了 → 会話後ビューで同じセッションが開く
    await act(async () => {
      screen.getByTestId('stop-recording').click()
    })
    await waitFor(() => {
      expect(screen.getByTestId('conversation-title')).toBeTruthy()
    })
    expect(api.sessionLoad).toHaveBeenCalledWith(SESSION_ID)
    // 会話中 UI は消える
    expect(screen.queryByTestId('rec-badge')).toBeNull()
    expect(screen.queryByTestId('ideas-button')).toBeNull()
  })

  it('ST-1: 空状態の開始ボタンに音源ラベルが出る（保存済み選択を反映）', async () => {
    window.localStorage.setItem('koeNote_sourceChoice', 'both')
    await renderPane()
    expect(screen.getByTestId('new-conversation-empty').textContent).toBe('● 新しい会話 · 両方')
  })

  it('ST-1: 開始失敗でエラーバナーが出て × で閉じられる', async () => {
    serviceState.failStart = true
    await renderPane()

    await act(async () => {
      await expect(probe.ctx!.startRecording(makeConfig())).rejects.toThrow()
    })

    // ライブビューは開かず、代わりにエラーバナーが出る
    expect(screen.queryByTestId('rec-badge')).toBeNull()
    const banner = screen.getByTestId('start-error')
    expect(banner.textContent).toContain('[microphone] 録音開始失敗')

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '閉じる' }))
    })
    expect(screen.queryByTestId('start-error')).toBeNull()
  })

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
    api.sessionLoad.mockClear()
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

    // プロンプト（まとめる）のヘッダーにも同じ値を使う
    await act(async () => {
      screen.getByTestId('summarize').click()
    })
    await waitFor(() => {
      expect(writeText).toHaveBeenCalled()
    })
    expect(writeText.mock.calls[0][0]).toContain(`会議「${expected}」`)
  })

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
    const loads = api.loadAudioFile.mock.calls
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

  it('S6: 印が決定→重要の順で記録パネルに並び、まとめるでコピー', async () => {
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

    // 件数と並び順（決定→重要）
    await waitFor(() => {
      expect(screen.getByTestId('record-count').textContent).toBe('2')
    })
    const body = screen.getByTestId('record-item-1').closest('.rbody')!
    const groupNames = [...body.querySelectorAll('.gh')].map((el) => el.textContent)
    expect(groupNames).toEqual(['決定', '重要'])
    expect(screen.getByTestId('record-item-1').textContent).toContain('これが決定事項です')
    expect(screen.getByTestId('record-item-2').textContent).toContain('これは重要な話です')

    // まとめる → 印接頭辞つきプロンプトをコピー
    await act(async () => {
      screen.getByTestId('summarize').click()
    })
    await waitFor(() => {
      expect(writeText).toHaveBeenCalled()
    })
    const copied = writeText.mock.calls[0][0] as string
    expect(copied).toContain('【決定】')
    expect(copied).toContain('【重要】')
    expect(copied).toContain('これが決定事項です')
  })

  it('ST-4: 上スクロール中は自動追従せず「↓ 最新へ」で復帰できる', async () => {
    await renderPane()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    await emitChunkAndTranscription('1行目です', 1)
    await emitChunkAndTranscription('2行目です', 2)

    const body = screen.getByTestId('conversation-body')
    // jsdom はレイアウトを持たないためスクロール寸法を差し込む
    Object.defineProperty(body, 'scrollHeight', { value: 1000, configurable: true })
    Object.defineProperty(body, 'clientHeight', { value: 200, configurable: true })

    // 下端に追従中は「最新へ」は出ない
    expect(screen.queryByTestId('jump-latest')).toBeNull()

    // 上へ読み返す（下端から 800px 離れる）→ 追従解除
    body.scrollTop = 0
    fireEvent.scroll(body)
    await waitFor(() => {
      expect(screen.getByTestId('jump-latest')).toBeTruthy()
    })

    // 新しい行が来ても追従しない（読み返し位置を維持）
    await emitChunkAndTranscription('3行目です', 3)
    expect(body.scrollTop).toBe(0)

    // 「↓ 最新へ」で最下部へ戻り追従再開
    await act(async () => {
      fireEvent.click(screen.getByTestId('jump-latest'))
    })
    expect(body.scrollTop).toBe(1000)
    await waitFor(() => {
      expect(screen.queryByTestId('jump-latest')).toBeNull()
    })

    // 追従復帰後は新しい行でまた最下部へ進む
    body.scrollTop = 500
    Object.defineProperty(body, 'scrollHeight', { value: 1200, configurable: true })
    await emitChunkAndTranscription('4行目です', 4)
    expect(body.scrollTop).toBe(1200)
  })

  it('ST-4: 会話中にタイトルと複数行メモを保存できる', async () => {
    await renderPane()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    expect(screen.getByTestId('rec-badge')).toBeTruthy()

    // タイトルその場編集: クリック→入力→Enter で sessionUpdate
    await act(async () => {
      fireEvent.click(screen.getByTestId('conversation-title'))
    })
    const titleInput = screen.getByTestId('title-input')
    fireEvent.change(titleInput, { target: { value: 'ライブ中に決めたタイトル' } })
    await act(async () => {
      fireEvent.keyDown(titleInput, { key: 'Enter' })
    })
    await waitFor(() => {
      expect(api.sessionUpdate).toHaveBeenCalledWith(SESSION_ID, {
        meta: { title: 'ライブ中に決めたタイトル' }
      })
    })

    // メモ: 「＋ メモ」→ textarea に複数行入力 → blur で保存
    await act(async () => {
      fireEvent.click(screen.getByTestId('memo-toggle'))
    })
    const memo = screen.getByTestId('memo-input')
    expect(memo.tagName).toBe('TEXTAREA')
    fireEvent.change(memo, { target: { value: '1行目のメモ\n2行目のメモ' } })
    await act(async () => {
      fireEvent.blur(memo)
    })
    await waitFor(() => {
      expect(api.sessionUpdate).toHaveBeenCalledWith(SESSION_ID, {
        meta: { memo: '1行目のメモ\n2行目のメモ' }
      })
    })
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
    const sourceIds = api.transcriptionEnqueueJob.mock.calls.map(
      (c) => (c[0].target as { sourceId: string }).sourceId
    )
    expect(sourceIds.sort()).toEqual(['desktop', 'microphone'])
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
      const calls = api.sessionSaveTranscript.mock.calls.map((c) => (c[1] as { id: string }).id)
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
  })

  describe('ワンキー印（MT-3）', () => {
    const lastMarkCall = () =>
      api.sessionUpdate.mock.calls
        .map(([, patch]) => patch)
        .filter((p) => p?.meta?.marks)
        .at(-1)!.meta!.marks

    it('録音中の「重要」ボタンで直近の発言に印が付く', async () => {
      await renderPane()
      await act(async () => {
        await probe.ctx!.startRecording(makeConfig())
      })
      await emitChunkAndTranscription('印を付けたい発言')
      await waitFor(() => expect(screen.getByText('印を付けたい発言')).toBeTruthy())

      await act(async () => {
        screen.getByTestId('quickmark-important').click()
      })
      await waitFor(() => {
        expect(api.sessionUpdate).toHaveBeenCalledWith(
          SESSION_ID,
          expect.objectContaining({
            meta: expect.objectContaining({
              marks: expect.arrayContaining([expect.objectContaining({ kind: 'important' })])
            })
          })
        )
      })
      // 直近行（チャンク1 = 0〜3秒）の範囲で印が付く
      const mark = lastMarkCall()[0]
      expect(mark.start).toBeGreaterThanOrEqual(0)
      expect(mark.start).toBeLessThan(1)
      expect(mark.end - mark.start).toBeCloseTo(3, 0)
    })

    it('D キーで「決定」の印が付き、入力欄フォーカス中は無効', async () => {
      await renderPane()
      await act(async () => {
        await probe.ctx!.startRecording(makeConfig())
      })
      await waitFor(() => expect(screen.getByTestId('rec-badge')).toBeTruthy())

      await act(async () => {
        fireEvent.keyDown(window, { key: 'd' })
      })
      await waitFor(() => {
        const marks = lastMarkCall()
        expect(marks.some((m) => m.kind === 'decision')).toBe(true)
      })

      // メモ入力中のキー押下は印を付けない
      api.sessionUpdate.mockClear()
      await act(async () => {
        screen.getByTestId('memo-toggle').click()
      })
      const memo = screen.getByTestId('memo-input')
      await act(async () => {
        fireEvent.keyDown(memo, { key: 'm' })
      })
      expect(api.sessionUpdate.mock.calls.some(([, p]) => p?.meta?.marks)).toBe(false)
    })

    it('行がまだ無いときは直近5秒の時間窓で印が付く', async () => {
      await renderPane()
      await act(async () => {
        await probe.ctx!.startRecording(makeConfig())
      })
      await waitFor(() => expect(screen.getByTestId('rec-badge')).toBeTruthy())

      await act(async () => {
        screen.getByTestId('quickmark-decision').click()
      })
      await waitFor(() => {
        const marks = lastMarkCall()
        expect(marks.some((m) => m.kind === 'decision')).toBe(true)
      })
      // 録音直後は経過時間 <5秒なので start=0〜現在時刻の窓になる
      const mark = lastMarkCall()[0]
      expect(mark.start).toBe(0)
      expect(mark.end).toBeGreaterThan(0)
      expect(mark.end - mark.start).toBeLessThanOrEqual(5)
    })
  })
})
