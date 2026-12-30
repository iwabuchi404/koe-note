// @vitest-environment jsdom
import React from 'react'
import { Blob as NodeBlob } from 'node:buffer'
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import type { ChunkTranscriptionResult } from '@shared/types'
import { RecordingProvider, useRecordingContext } from '@renderer/features/recording/RecordingContext'
import { AudioWorkletRecordingService } from '@renderer/features/recording/services/AudioWorkletRecordingService'
// ---- IpcSessionStore（v2 セッション永続化）のモック ----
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

type Ctx = ReturnType<typeof useRecordingContext>
const probe: { ctx: Ctx | null } = { ctx: null }

const Probe: React.FC = () => {
  probe.ctx = useRecordingContext()
  return null
}

const renderProvider = async () => {
  await act(async () => {
    render(
      <RecordingProvider>
        <Probe />
      </RecordingProvider>
    )
  })
}

const originalContext = window.AudioContext
afterEach(() => {
  window.AudioContext = originalContext
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.clearAllMocks()
})

type Port = { onmessage?: (event: { data: unknown }) => void }

function installAudio() {
  const inputs = new Map<string, Port>()
  vi.stubGlobal('Blob', NodeBlob)
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL() { return 'blob:pcm' }
    static revokeObjectURL() {}
  })
  Object.assign(window, { AudioContext: class {
    sampleRate = 44100
    audioWorklet = { addModule: vi.fn() }
    port: Port = {}
    createMediaStreamSource(stream: MediaStream) {
      inputs.set(stream.id, this.port)
      return { connect: vi.fn(), disconnect: vi.fn() }
    }
    createAnalyser() {
      return { connect: vi.fn(), disconnect: vi.fn(), getByteFrequencyData: vi.fn() }
    }
    close() {}
  }
  })
  vi.stubGlobal('AudioWorkletNode', class {
    port: Port
    constructor(context: { port: Port }) { this.port = context.port }
    disconnect() {}
  })
  vi.spyOn(AudioWorkletRecordingService.prototype, 'startWithConfig').mockImplementation(
    async function (this: AudioWorkletRecordingService, config) {
      await this.start({ id: config.type, getTracks: () => [] } as unknown as MediaStream)
    }
  )
  return inputs
}

function installEngine() {
  type Listener = (event: ChunkTranscriptionResult & { connectionId: string }) => void
  const listeners = new Set<Listener>()
  const send = vi.fn(async ({ chunkNumber }: { chunkNumber: number }, connectionId: string) => {
    // connectionId は録音ごとに一意（uuid:track）になったため、
    // 識別用のマーカー文字列はトラック部分だけを使う。
    // ルーティング自体は完全な connectionId で行われる
    const marker = connectionId.includes(':') ? connectionId.split(':').pop() : connectionId
    setTimeout(() => {
      for (const notify of listeners) {
      notify({ connectionId, chunkNumber, text: marker + '-' + chunkNumber,
        timestamp: Date.now(), segments: [] })
      }
    }, 50)
    return true
  })
  vi.stubGlobal('electronAPI', {
    ...window.electronAPI,
    // 検証対象は停止時のライブ保存まで。別ジョブによる事後補完は実行しない。
    sessionLoad: async () => ({ transcripts: [] }),
    logWrite: async () => {},
    getMicrophoneAccess: async () => 'granted',
    transcriptionConnect: () => new Promise(resolve => setTimeout(() => resolve(true), 10000)),
    transcriptionSendChunk: send,
    transcriptionDisconnect: async () => {},
    onTranscriptionConnection: () => () => {},
    onTranscriptionResult: (fn: Listener) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    onTranscriptionProgress: () => () => {},
    onTranscriptionError: () => () => {}
  })
  return send
}

it.each([
  ['microphone', 15], ['separate', 15],
  ['microphone', 8], ['separate', 8]
] as const)('接続10秒遅延 / %s / %i秒で停止', async (source, seconds) => {
  vi.useFakeTimers()
  const start = Date.now()
  const inputs = installAudio()
  const send = installEngine()
  sessionStore.createSession.mockResolvedValue({ id: '20261115_134200_x4f2' })
  sessionStore.appendChunk.mockResolvedValue({ file: 'chunk.wav' })
  await renderProvider()
  await act(async () => {
    await probe.ctx!.startRecording({
      recordingSettings: { source, chunkSize: 86, chunkDuration: 1, chunkSizeMode: 'duration',
        format: 'wav', wavSampleRate: 44100 },
      transcriptionSettings: { enabled: true, serverUrl: 'ws://localhost:8770', language: 'ja', model: 'small' }
    })
  })
  const tracks = source === 'separate' ? ['desktop', 'microphone'] : ['microphone']
  expect([...inputs.keys()].sort()).toEqual(tracks)
  expect(sessionStore.createSession.mock.calls[0][0].createdAt).toBe(new Date(start).toISOString())

  // 1秒ごとに1チャンク。停止後も入力を続けて、取り込みが止まったか検証する。
  const tick = async () => act(async () => {
    await vi.advanceTimersByTimeAsync(1000)
    for (const [id, port] of inputs) {
      const data = new Float32Array(44100).fill(id === 'desktop' ? -0.5 : 0.5)
      port.onmessage!({ data: { type: 'pcm-data', data, frameCount: data.length } })
    }
  })
  for (let i = 1; i <= seconds; i++) {
    await tick()
    if (i === 8) {
      expect(sessionStore.appendChunk).toHaveBeenCalledTimes(8 * tracks.length)
      expect(send).not.toHaveBeenCalled()
      expect(probe.ctx!.getErrorsCount()).toBe(0)
    }
  }
  let stopping!: ReturnType<Ctx['stopRecording']>
  await act(async () => { stopping = probe.ctx!.stopRecording() })
  await tick()
  await tick()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100)
    await stopping
  })
  expect.soft(probe.ctx!.getErrorsCount()).toBe(0)
  expect.soft(sessionStore.updateSession.mock.calls.at(-1)?.[1]).toMatchObject({
    durationSeconds: seconds, endedAt: new Date(start + seconds * 1000).toISOString()
  })
  const numbers = Array.from({ length: seconds }, (_, i) => i + 1)
  for (const id of tracks) {
    const chunks = sessionStore.appendChunk.mock.calls.map(([chunk]) => chunk).filter(c => c.sourceId === id)
    expect.soft(chunks.map(c => c.chunkNumber), id + ' audio').toEqual(numbers)
    for (const [i, chunk] of chunks.entries()) {
      expect(chunk.audioOffsetSeconds).toBe(i)
      expect(chunk.durationSeconds).toBe(1)
      const pcm = new Int16Array(await chunk.data.arrayBuffer(), 44)
      expect(pcm.length).toBe(44100)
      expect(pcm.every(x => x === (id === 'desktop' ? -16383 : 16383))).toBe(true)
    }
    // 期待値の変更理由（A6 混入防止）: connectionId は録音ごとに一意の
    // `uuid:track` 形式になり、単一音源でも 'default' ではなくトラック名を
    // 含む。ハーネスはマーカーにトラック部分を使うため、期待値は全音源で
    // トラック id になる
    const connection = id
    const saved = sessionStore.saveTranscript.mock.calls.map(([, t]) => t).filter(t => t.sourceId === id).at(-1)
    expect.soft(saved?.segments.map((s: { text: string }) => s.text) ?? [], id + ' transcript')
      .toEqual(numbers.map(n => connection + '-' + n))
  }
})
