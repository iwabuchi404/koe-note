/**
 * ライブ文字起こし IPC（main 側）の混入防止テスト
 *
 * 担保する不変条件:
 * - 切断済みのエンジンから遅延して届いた結果は renderer に通知しない
 * - 同一 connectionId で張り替えたあと、古いエンジンの結果は通知しない
 * - 現在のエンジンの結果・進捗・接続状態・エラーは通知する
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

// electron の ipcMain.handle を差し替えてハンドラを捕獲する
const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => {
      handlers.set(channel, fn)
    }
  }
}))

vi.mock('@main/services/appLog', () => ({ writeLog: vi.fn() }))
vi.mock('@main/services/speechCppRuntime', () => ({
  getSpeechCppServer: () => ({ ensureRunning: vi.fn(), getBaseUrl: vi.fn() })
}))

// SpeechCppLiveEngine を制御可能な偽物に差し替える。
// 生成されたインスタンスとコールバックを追跡し、テストから
// 遅延結果の到着を模擬できるようにする
const engineState = vi.hoisted(() => ({
  instances: [] as Array<{
    callbacks: {
      onConnectionChange: (connected: boolean) => void
      onChunkResult: (result: unknown) => void
      onChunkProgress: (progress: unknown) => void
      onError: (message: string) => void
    }
    connect: ReturnType<typeof vi.fn>
    sendChunk: ReturnType<typeof vi.fn>
    disconnect: ReturnType<typeof vi.fn>
  }>
}))

vi.mock('@main/services/speechCppLive', () => ({
  SpeechCppLiveEngine: class {
    callbacks: (typeof engineState.instances)[number]['callbacks']
    connect = vi.fn().mockResolvedValue(true)
    sendChunk = vi.fn().mockReturnValue(true)
    disconnect = vi.fn()
    constructor(opts: { callbacks: (typeof engineState.instances)[number]['callbacks'] }) {
      this.callbacks = opts.callbacks
      engineState.instances.push(this as never)
    }
  }
}))

import { registerLiveTranscriptionIpc, disposeLiveTranscription } from '@main/ipc/liveTranscription'

const invoke = async (channel: string, event: unknown, ...args: unknown[]): Promise<unknown> => {
  const fn = handlers.get(channel)
  if (!fn) throw new Error(`handler not registered: ${channel}`)
  return fn(event, ...args)
}

const makeSender = () => {
  const sent: Array<{ channel: string; payload: unknown }> = []
  return {
    sent,
    sender: {
      isDestroyed: () => false,
      send: (channel: string, payload: unknown) => {
        sent.push({ channel, payload })
      }
    }
  }
}

describe('liveTranscription IPC の混入防止', () => {
  beforeEach(() => {
    engineState.instances = []
    handlers.clear()
    registerLiveTranscriptionIpc({
      getMainWindow: () => null,
      getQuitProtection: () => null
    } as never)
  })

  it('切断済みエンジンの遅延結果は通知されない', async () => {
    const { sender, sent } = makeSender()
    await invoke('transcription:connect', { sender }, 'ws://x', 'ja', 'conn-a', {})
    expect(engineState.instances).toHaveLength(1)
    const engine = engineState.instances[0]

    // 接続中は結果が通知される
    engine.callbacks.onChunkResult({ chunkNumber: 1, text: '接続中の結果' })
    expect(sent.filter((m) => m.channel === 'transcription:result')).toHaveLength(1)

    // 切断後に遅延して届いた結果は通知しない
    await invoke('transcription:disconnect', { sender }, 'conn-a')
    engine.callbacks.onChunkResult({ chunkNumber: 2, text: '遅延した結果' })
    engine.callbacks.onChunkProgress({ chunkNumber: 2, status: 'processing' })
    engine.callbacks.onError('遅延したエラー')
    expect(sent.filter((m) => m.channel === 'transcription:result')).toHaveLength(1)
    expect(sent.filter((m) => m.channel === 'transcription:progress')).toHaveLength(0)
    expect(sent.filter((m) => m.channel === 'transcription:error')).toHaveLength(0)
  })

  it('同一 connectionId で張り替えたあと、古いエンジンの結果は通知されず新しいエンジンのみ通知される', async () => {
    const { sender, sent } = makeSender()
    await invoke('transcription:connect', { sender }, 'ws://x', 'ja', 'conn-a', {})
    const oldEngine = engineState.instances[0]

    // 同じ connectionId で再接続（古い接続は破棄される）
    await invoke('transcription:connect', { sender }, 'ws://x', 'ja', 'conn-a', {})
    expect(engineState.instances).toHaveLength(2)
    expect(oldEngine.disconnect).toHaveBeenCalled()
    const newEngine = engineState.instances[1]

    // 古いエンジンから遅延して届いた結果は通知されない
    oldEngine.callbacks.onChunkResult({ chunkNumber: 9, text: '古い録音の結果' })
    expect(sent.filter((m) => m.channel === 'transcription:result')).toHaveLength(0)

    // 新しいエンジンの結果は通知される
    newEngine.callbacks.onChunkResult({ chunkNumber: 1, text: '新しい録音の結果' })
    expect(sent.filter((m) => m.channel === 'transcription:result')).toHaveLength(1)
  })

  it('disposeLiveTranscription 後は残っていたエンジンの結果も通知されない', async () => {
    const { sender, sent } = makeSender()
    await invoke('transcription:connect', { sender }, 'ws://x', 'ja', 'conn-a', {})
    const engine = engineState.instances[0]

    disposeLiveTranscription()
    expect(engine.disconnect).toHaveBeenCalled()

    engine.callbacks.onChunkResult({ chunkNumber: 1, text: '終了後の遅延結果' })
    expect(sent.filter((m) => m.channel === 'transcription:result')).toHaveLength(0)
  })
})
