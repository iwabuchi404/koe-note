// @vitest-environment jsdom
/**
 * ConversationPane 系テストの共通ハーネス
 *
 * - AudioWorkletRecordingService / IpcSessionStore のモック
 * - セッション・トランスクリプトのフィクスチャ
 * - providers を含む renderPane と probe
 *
 * `vi.mock` をモジュール評価時に登録するため、テストファイルでは
 * このハーネスを最初に import すること。
 */
import { beforeEach, vi } from 'vitest'
import { act, render } from '@testing-library/react'
import type { ChunkReadyEvent, RecordingStats } from '@renderer/features/recording/services/AudioWorkletRecordingService'
import type { ChunkTranscriptionResult, ElectronAPI } from '@shared/types'
import {
  RecordingProvider,
  useRecordingContext,
  type AdvancedRecordingConfig
} from '@renderer/features/recording/RecordingContext'
import { WorkspaceProvider, useWorkspace } from '@renderer/features/workspace/WorkspaceContext'
import { SettingsProvider } from '@renderer/features/settings/SettingsContext'
import { ActiveConversationProvider } from '@renderer/features/conversation/ActiveConversationContext'
import ConversationPane from '@renderer/features/conversation/ConversationPane'
import ContextPane from '@renderer/features/conversation/ContextPane'
import { createMockElectronAPI } from '../mocks/mockElectronAPI'
import type { Session } from '@shared/session'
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
    setChunkingConfig: ReturnType<typeof vi.fn>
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
    setChunkingConfig = vi.fn()
    setOutputFormat = vi.fn()
    startWithConfig = vi.fn().mockImplementation(() =>
      serviceState.failStart
        ? Promise.reject(new Error('start failed'))
        : Promise.resolve(undefined)
    )
    stop = vi.fn().mockResolvedValue(new Blob(['final']))
    getCaptureStartTime = vi.fn().mockReturnValue(0)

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

export const SESSION_ID = '20261115_134200_x4f2'

export const finishedSession: Session = {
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
export const markedSession: Session = {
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

export const markedTranscript = {
  version: 1 as const,
  id: 'tr-1',
  sessionId: SESSION_ID,
  mode: 'post' as 'live' | 'post',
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
export const separateSession: Session = {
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

export const separateTranscripts: Record<string, typeof markedTranscript> = {
  'tr-mic': { ...markedTranscript, id: 'tr-mic', mode: 'live', sourceId: 'microphone', segments: [{ start: 0, end: 3, text: '自分の発言' }] },
  'tr-pc': { ...markedTranscript, id: 'tr-pc', mode: 'live', sourceId: 'desktop', segments: [{ start: 3, end: 6, text: '相手の発言' }] }
}

// 同一ソースに live+post が並ぶセッション（ST-5 重複表示検証用）
export const dupSession: Session = {
  ...markedSession,
  meta: {},
  transcripts: [
    { ...markedSession.transcripts[0], id: 'tr-live', file: 'transcripts/tr-live.json', mode: 'live' },
    { ...markedSession.transcripts[0], id: 'tr-post', file: 'transcripts/tr-post.json', mode: 'post' }
  ]
}

export const dupTranscripts: Record<string, typeof markedTranscript> = {
  'tr-live': { ...markedTranscript, id: 'tr-live', mode: 'live', segments: [{ start: 0, end: 3, text: '重複する発言' }] },
  'tr-post': { ...markedTranscript, id: 'tr-post', mode: 'post', segments: [{ start: 0, end: 3, text: '重複する発言' }] }
}

export const probe: {
  ctx: ReturnType<typeof useRecordingContext> | null
  ws: ReturnType<typeof useWorkspace> | null
} = { ctx: null, ws: null }

const Probe: React.FC = () => {
  probe.ctx = useRecordingContext()
  probe.ws = useWorkspace()
  return null
}

export const makeConfig = (): AdvancedRecordingConfig => ({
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

export const setFailStart = (value: boolean) => {
  serviceState.failStart = value
}

export const lastService = () => serviceState.instances[serviceState.instances.length - 1]

export const emitChunkAndTranscription = async (text: string, chunkNumber = 1) => {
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

export let api: ElectronAPI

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

// セッション作成の遅延・保存内容の捕捉用（1c 冒頭表示テストなど）
export { sessionStore }

export const renderPane = async () => {
  await act(async () => {
    render(
      <SettingsProvider>
        <WorkspaceProvider>
          <RecordingProvider>
            <ActiveConversationProvider>
              <Probe />
              <ConversationPane />
              <ContextPane />
            </ActiveConversationProvider>
          </RecordingProvider>
        </WorkspaceProvider>
      </SettingsProvider>
    )
  })
}
