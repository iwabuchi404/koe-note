// @vitest-environment jsdom
/**
 * StatusBar - 文字起こし状態・キュー・エラー表示（S8 完了条件）
 *
 * - サーバー稼働＋選択モデル導入済み → 「文字起こし準備OK」
 * - 未導入 → 「モデル未インストール」でクリックするとモデル管理タブが開く
 * - アクティブな後処理ジョブ → 「文字起こし中 n/m」
 * - 失敗ジョブのエラー短文を表示
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import React from 'react'
import StatusBar from '@renderer/app/components/StatusBar/StatusBar'
import { SettingsProvider } from '@renderer/features/settings/SettingsContext'
import { SettingsModalProvider } from '@renderer/features/settings/SettingsModalContext'
import {
  RecordingProvider,
  useRecordingContext,
  type AdvancedRecordingConfig
} from '@renderer/features/recording/RecordingContext'
import { createMockElectronAPI } from '../mocks/mockElectronAPI'
import {
  mockAudioWorklet,
  resetMockAudioWorklet,
  resolvePendingStarts
} from '../mocks/audioWorklet'
import type { TranscriptionJob } from '@shared/transcriptionJob'

vi.mock('@renderer/features/recording/services/AudioWorkletRecordingService', async () => ({
  AudioWorkletRecordingService: (await import('../mocks/audioWorklet')).MockAudioWorkletRecordingService
}))

const job = (over: Partial<TranscriptionJob>): TranscriptionJob => ({
  id: 'job-1',
  target: { type: 'file', filePath: '/a.mp3' },
  engine: 'faster-whisper',
  model: 'small',
  language: 'ja',
  status: 'queued',
  createdAt: '2026-11-23T00:00:00Z',
  ...over
})

const probe: { ctx: ReturnType<typeof useRecordingContext> | null } = { ctx: null }
const Probe: React.FC = () => {
  probe.ctx = useRecordingContext()
  return null
}

const renderStatusBar = () =>
  render(
    <SettingsProvider>
      <RecordingProvider>
        <SettingsModalProvider>
          <Probe />
          <StatusBar />
        </SettingsModalProvider>
      </RecordingProvider>
    </SettingsProvider>
  )

const makeConfig = (): AdvancedRecordingConfig => ({
  recordingSettings: {
    source: 'microphone',
    chunkSize: 64,
    chunkDuration: 3.0,
    chunkSizeMode: 'duration',
    format: 'mp3'
  },
  transcriptionSettings: {
    enabled: false,
    serverUrl: 'ws://localhost:8770',
    language: 'ja',
    model: 'small'
  }
})

describe('StatusBar（S8: 状態表示）', () => {
  let api: ReturnType<typeof createMockElectronAPI>

  beforeEach(() => {
    api = createMockElectronAPI()
    ;(window as unknown as { electronAPI: typeof api }).electronAPI = api
    localStorage.clear()
    resetMockAudioWorklet()
    probe.ctx = null
  })

  it('faster-whisper: サーバー稼働＋モデル導入済みなら「文字起こし準備OK」', async () => {
    localStorage.setItem(
      'koeNote_transcriptionSettings',
      JSON.stringify({ engine: 'faster-whisper', model: 'small', language: 'ja' })
    )
    const startSpy = vi.fn(async () => undefined)
    api.speechStartServer = startSpy
    renderStatusBar()
    await waitFor(() =>
      expect(screen.getByTestId('transcription-status')).toHaveTextContent('文字起こし準備OK')
    )
    expect(screen.getByTestId('transcription-status').dataset.health).toBe('ok')
    expect(startSpy).not.toHaveBeenCalled()
  })

  it('faster-whisper: モデルありでサーバー停止時は遅延起動を1回試行する', async () => {
    localStorage.setItem(
      'koeNote_transcriptionSettings',
      JSON.stringify({ engine: 'faster-whisper', model: 'small', language: 'ja' })
    )
    let running = false
    api.speechGetServerStatus = async () => ({ isRunning: running })
    const startSpy = vi.fn(async () => {
      running = true
    })
    api.speechStartServer = startSpy
    renderStatusBar()
    await waitFor(() => expect(startSpy).toHaveBeenCalledTimes(1))
    await waitFor(() =>
      expect(screen.getByTestId('transcription-status')).toHaveTextContent('文字起こし準備OK')
    )
  })

  it('faster-whisper: 遅延起動に失敗したら server-stopped のまま', async () => {
    localStorage.setItem(
      'koeNote_transcriptionSettings',
      JSON.stringify({ engine: 'faster-whisper', model: 'small', language: 'ja' })
    )
    api.speechGetServerStatus = async () => ({ isRunning: false })
    const startSpy = vi.fn(async () => {
      throw new Error('起動失敗')
    })
    api.speechStartServer = startSpy
    renderStatusBar()
    await waitFor(() => expect(startSpy).toHaveBeenCalledTimes(1))
    const status = await screen.findByTestId('transcription-status')
    await waitFor(() => expect(status.dataset.health).toBe('server-stopped'))
    expect(status).toHaveTextContent('サーバー停止')
  })

  it('faster-whisper: モデル未導入なら遅延起動を試行しない', async () => {
    localStorage.setItem(
      'koeNote_transcriptionSettings',
      JSON.stringify({ engine: 'faster-whisper', model: 'small', language: 'ja' })
    )
    api.speechGetServerStatus = async () => ({ isRunning: false })
    api.getInstalledModels = async () => []
    const startSpy = vi.fn(async () => undefined)
    api.speechStartServer = startSpy
    renderStatusBar()
    const status = await screen.findByTestId('transcription-status')
    await waitFor(() => expect(status.dataset.health).toBe('model-missing'))
    expect(startSpy).not.toHaveBeenCalled()
  })

  it('既定設定（speech.cpp · kanaria-v1.0）を表示する', async () => {
    api.speechCppListModels = async () => [
      {
        name: 'kanaria-v1.0',
        label: 'Kanaria',
        task: 'recognition',
        languages: ['ja'],
        type: 'q4_k',
        sizeBytes: 100,
        fetched: true,
        partialBytes: 0,
        variants: [{ type: 'q4_k', sizeBytes: 100, fetched: true, partialBytes: 0 }]
      }
    ]
    renderStatusBar()
    await waitFor(() => expect(screen.getByTestId('statusbar-engine')).toHaveTextContent('speech.cpp · kanaria-v1.0'))
    await waitFor(() =>
      expect(screen.getByTestId('transcription-status')).toHaveTextContent('文字起こし準備OK')
    )
  })

  it('通常時（health ok）でも statusbar-engine クリックでモデル画面が開く', async () => {
    api.speechCppListModels = async () => [
      {
        name: 'kanaria-v1.0',
        label: 'Kanaria',
        task: 'recognition',
        languages: ['ja'],
        type: 'q4_k',
        sizeBytes: 100,
        fetched: true,
        partialBytes: 0,
        variants: [{ type: 'q4_k', sizeBytes: 100, fetched: true, partialBytes: 0 }]
      }
    ]
    renderStatusBar()
    await waitFor(() =>
      expect(screen.getByTestId('transcription-status')).toHaveTextContent('文字起こし準備OK')
    )
    screen.getByTestId('statusbar-engine').click()
    expect(await screen.findByTestId('settings-nav-models')).toBeTruthy()
  })

  it('選択モデルが未導入なら「モデル未インストール」になりクリックでモデル管理が開く', async () => {
    api.getInstalledModels = async () => ['small']
    renderStatusBar()
    const status = await screen.findByTestId('transcription-status')
    await waitFor(() => expect(status.dataset.health).toBe('model-missing'))
    expect(status).toHaveTextContent('モデル未インストール')

    status.click()
    expect(await screen.findByTestId('settings-nav-models')).toBeTruthy()
  })

  it('アクティブなジョブは「文字起こし中 n/m」と失敗ジョブのエラー短文を表示', async () => {
    api.transcriptionListJobs = async () => [
      job({ id: 'j1', status: 'completed' }),
      job({ id: 'j2', status: 'running' }),
      job({ id: 'j3', status: 'queued' }),
      job({ id: 'j4', status: 'failed', error: 'サーバーに接続できません' })
    ]
    renderStatusBar()
    // 実行中1件＋待機1件 → バッチ2件中2番目（完了済み j1 はアクティブ対象外）
    expect(await screen.findByTestId('transcription-queue')).toHaveTextContent('文字起こし中 1/2')
    expect(await screen.findByTestId('statusbar-error')).toHaveTextContent('サーバーに接続できません')
  })

  it('ジョブ更新イベントでキュー表示が変わる', async () => {
    let listener: ((j: TranscriptionJob) => void) | null = null
    api.onTranscriptionJobUpdate = (cb) => {
      listener = cb
      return () => undefined
    }
    api.transcriptionListJobs = async () => [job({ id: 'j1', status: 'queued' })]
    renderStatusBar()
    expect(await screen.findByTestId('transcription-queue')).toHaveTextContent('文字起こし中 1/1')
  })

  it('speech.cpp エンジン: 選択モデルが fetch 済みなら「準備OK」（サーバー状態は見ない）', async () => {
    localStorage.setItem(
      'koeNote_transcriptionSettings',
      JSON.stringify({ engine: 'speech.cpp', model: 'x', speechCppModel: 'parakeet-tdt_ctc-0.6b-ja', language: 'ja' })
    )
    api.speechCppListModels = async () => [
      {
        name: 'parakeet-tdt_ctc-0.6b-ja',
        label: 'Parakeet',
        task: 'recognition',
        languages: ['ja'],
        type: 'q8_0',
        sizeBytes: 100,
        fetched: true,
        partialBytes: 0,
        variants: [{ type: 'q8_0', sizeBytes: 100, fetched: true, partialBytes: 0 }]
      }
    ]
    // faster-whisper サーバーは止まっていても speech.cpp なら関係ない
    api.speechGetServerStatus = async () => ({ isRunning: false })
    const startSpy = vi.fn(async () => undefined)
    api.speechStartServer = startSpy

    renderStatusBar()
    await waitFor(() =>
      expect(screen.getByTestId('transcription-status')).toHaveTextContent('文字起こし準備OK')
    )
    expect(screen.getByTestId('transcription-status').dataset.health).toBe('ok')
    expect(startSpy).not.toHaveBeenCalled()
  })

  it('エンジンと選択モデルを表示する', async () => {
    localStorage.setItem(
      'koeNote_transcriptionSettings',
      JSON.stringify({ engine: 'faster-whisper', model: 'small', language: 'ja' })
    )
    renderStatusBar()
    expect(await screen.findByTestId('statusbar-engine')).toHaveTextContent(
      'Kotoba-Whisper · small'
    )
  })

  it('開始中→録音中は文字起こし状態より録音状態を優先表示する', async () => {
    mockAudioWorklet.mode = 'pending'
    renderStatusBar()

    // 録音開始（startWithConfig が保留中 → isStarting）
    await act(async () => {
      void probe.ctx!.startRecording(makeConfig())
    })
    await waitFor(() =>
      expect(screen.getByTestId('transcription-status')).toHaveTextContent(
        '録音を開始しています…'
      )
    )
    expect(screen.getByTestId('transcription-status').dataset.health).toBe('recording')

    // 開始完了 → 録音中
    await act(async () => {
      resolvePendingStarts()
    })
    await waitFor(() =>
      expect(screen.getByTestId('transcription-status')).toHaveTextContent('録音中')
    )
  })

  it('speech.cpp エンジン: モデル未取得なら「モデル未インストール」', async () => {
    localStorage.setItem(
      'koeNote_transcriptionSettings',
      JSON.stringify({ engine: 'speech.cpp', model: 'x', speechCppModel: 'qwen3-asr-0.6b', language: 'ja' })
    )
    api.speechCppListModels = async () => [
      {
        name: 'qwen3-asr-0.6b',
        label: 'Qwen3',
        task: 'recognition',
        languages: [],
        type: 'q8_0',
        sizeBytes: 100,
        fetched: false,
        partialBytes: 0,
        variants: [{ type: 'q8_0', sizeBytes: 100, fetched: false, partialBytes: 0 }]
      }
    ]
    renderStatusBar()
    const status = await screen.findByTestId('transcription-status')
    await waitFor(() => expect(status.dataset.health).toBe('model-missing'))
  })

  it('speech.cpp エンジン: 別量子化（NAME:TYPE）が fetch 済みなら「準備OK」', async () => {
    localStorage.setItem(
      'koeNote_transcriptionSettings',
      JSON.stringify({
        engine: 'speech.cpp',
        model: 'x',
        speechCppModel: 'cohere-transcribe-2.0:q4_k',
        language: 'ja'
      })
    )
    api.speechCppListModels = async () => [
      {
        name: 'cohere-transcribe-2.0',
        label: 'Cohere',
        task: 'recognition',
        languages: ['ja', 'en'],
        type: 'q8_0',
        sizeBytes: 200,
        fetched: false,
        partialBytes: 0,
        variants: [
          { type: 'q8_0', sizeBytes: 200, fetched: false, partialBytes: 0 },
          { type: 'q4_k', sizeBytes: 100, fetched: true, partialBytes: 0 }
        ]
      }
    ]
    renderStatusBar()
    await waitFor(() =>
      expect(screen.getByTestId('transcription-status')).toHaveTextContent('文字起こし準備OK')
    )
    expect(screen.getByTestId('transcription-status').dataset.health).toBe('ok')
  })

  it('UP-6: 録音開始中・録音中は statusbar-engine が disabled になる', async () => {
    renderStatusBar()
    const engineBtn = (await screen.findByTestId('statusbar-engine')) as HTMLButtonElement
    expect(engineBtn.disabled).toBe(false)

    mockAudioWorklet.mode = 'pending'
    await act(async () => {
      void probe.ctx!.startRecording(makeConfig())
    })
    expect(engineBtn.disabled).toBe(true)

    await act(async () => {
      resolvePendingStarts()
    })
    await waitFor(() =>
      expect(screen.getByTestId('transcription-status')).toHaveTextContent('録音中')
    )
    expect(engineBtn.disabled).toBe(true)
  })

  it('UP-6: statusbar-error クリックで詳細ポップオーバーが開閉し外クリックで閉じる', async () => {
    api.transcriptionListJobs = async () => [
      job({ id: 'j4', status: 'failed', error: '詳細なエラーメッセージ全文テスト' })
    ]
    renderStatusBar()

    const errBtn = await screen.findByTestId('statusbar-error')
    expect(screen.queryByTestId('statusbar-error-detail')).toBeNull()

    await act(async () => {
      errBtn.click()
    })
    expect(screen.getByTestId('statusbar-error-detail')).toHaveTextContent(
      '詳細なエラーメッセージ全文テスト'
    )

    // 外クリックで閉じる
    await act(async () => {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    })
    expect(screen.queryByTestId('statusbar-error-detail')).toBeNull()
  })
})
