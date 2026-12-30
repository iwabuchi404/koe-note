// @vitest-environment jsdom
/**
 * IpcTranscriptionEngine（renderer 側）の connectionId フィルタリング
 *
 * 担保する不変条件（A6 混入防止）:
 * - 自分の connectionId のイベントだけを受け付ける
 * - 録音ごとに一意の connectionId であれば、前回録音の遅延結果は
 *   次の録音のエンジンに届かない
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { IpcTranscriptionEngine } from '@renderer/features/recording/services/IpcTranscriptionEngine'

type Listener = (payload: never) => void

const listeners = vi.hoisted(() => ({
  result: new Set<Listener>(),
  progress: new Set<Listener>(),
  connection: new Set<Listener>(),
  error: new Set<Listener>()
}))

const installApi = () => {
  const subscribe = (set: Set<Listener>) => (fn: Listener) => {
    set.add(fn)
    return () => set.delete(fn)
  }
  vi.stubGlobal('electronAPI', {
    transcriptionConnect: vi.fn().mockResolvedValue(true),
    transcriptionSendChunk: vi.fn().mockResolvedValue(true),
    transcriptionDisconnect: vi.fn().mockResolvedValue(undefined),
    onTranscriptionResult: subscribe(listeners.result),
    onTranscriptionProgress: subscribe(listeners.progress),
    onTranscriptionConnection: subscribe(listeners.connection),
    onTranscriptionError: subscribe(listeners.error),
    logWrite: vi.fn().mockResolvedValue(undefined)
  })
}

const emitResult = (connectionId: string, chunkNumber: number, text: string) => {
  for (const fn of listeners.result) {
    fn({ connectionId, chunkNumber, text, timestamp: Date.now(), segments: [] } as never)
  }
}

const makeCallbacks = () => ({
  onConnectionChange: vi.fn(),
  onChunkTranscriptionResult: vi.fn(),
  onChunkTranscriptionProgress: vi.fn(),
  onError: vi.fn()
})

describe('IpcTranscriptionEngine の connectionId フィルタリング', () => {
  beforeEach(() => {
    listeners.result.clear()
    listeners.progress.clear()
    listeners.connection.clear()
    listeners.error.clear()
    installApi()
  })

  it('自分の connectionId の結果だけを受け付ける', async () => {
    const callbacksA = makeCallbacks()
    const callbacksB = makeCallbacks()
    // 録音A・録音Bそれぞれのエンジン（一意の connectionId）
    const engineA = new IpcTranscriptionEngine('ws://x', callbacksA, 'ja', 'rec-a:microphone')
    const engineB = new IpcTranscriptionEngine('ws://x', callbacksB, 'ja', 'rec-b:microphone')
    await engineA.connect()
    await engineB.connect()

    // 録音Aのエンジンに届いた結果はAだけが受け取る
    emitResult('rec-a:microphone', 1, 'Aの結果')
    expect(callbacksA.onChunkTranscriptionResult).toHaveBeenCalledTimes(1)
    expect(callbacksB.onChunkTranscriptionResult).not.toHaveBeenCalled()

    // 録音Bのエンジンに届いた結果はBだけが受け取る
    emitResult('rec-b:microphone', 1, 'Bの結果')
    expect(callbacksA.onChunkTranscriptionResult).toHaveBeenCalledTimes(1)
    expect(callbacksB.onChunkTranscriptionResult).toHaveBeenCalledTimes(1)
  })

  it('前回録音の遅延結果は次の録音のエンジンに混入しない（再現シナリオ）', async () => {
    const callbacksA = makeCallbacks()
    const callbacksB = makeCallbacks()
    // 録音Aのエンジンは停止・切断済み
    const engineA = new IpcTranscriptionEngine('ws://x', callbacksA, 'ja', 'rec-a:microphone')
    await engineA.connect()
    engineA.disconnect()

    // 録音Bが新しい一意の connectionId で接続している
    const engineB = new IpcTranscriptionEngine('ws://x', callbacksB, 'ja', 'rec-b:microphone')
    await engineB.connect()

    // 録音Aの遅延した認識結果が main から届く
    emitResult('rec-a:microphone', 7, 'Aの遅延結果')
    // 録音Bには混入しない（購読も解除済みなのでAにも届かない）
    expect(callbacksB.onChunkTranscriptionResult).not.toHaveBeenCalled()
    expect(callbacksA.onChunkTranscriptionResult).not.toHaveBeenCalled()
  })
})
