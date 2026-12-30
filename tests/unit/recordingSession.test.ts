/**
 * RecordingSession（v2 録音 usecase）の単体テスト
 *
 * SessionStore ポートにインメモリ実装を注入し、Electron/IPC を介さず
 * セッションの手続きを検証する:
 * - start でセッション作成 + transcript 初期化
 * - appendChunk で offset/duration を連続採番して保存
 * - appendTranscription がチャンク位置を持つセグメントになる
 * - タイミング未到着の結果はペンディング→appendChunk で後追い
 * - finalize で completed/endedAt/durationSeconds に締める
 * - 複数ソース（separate 録音）はトラックごとに独立して管理される
 */
import { RecordingSession } from '@renderer/features/recording/usecases/RecordingSession'
import type { RecordingSessionConfig } from '@renderer/features/recording/usecases/RecordingSession'
import type { SessionStore } from '@renderer/features/recording/ports/SessionStore'
import type { SessionAppendChunkInput } from '@shared/types'
import type { SessionUpdateRequest } from '@shared/ipcContract'
import type { CreateSessionParams } from '@shared/session'
import type { TranscriptResult } from '@shared/transcript'
import { DEFAULT_ENCODING } from '@shared/audioFormat'

/** 呼び出しを記録するインメモリ SessionStore */
class InMemoryStore implements SessionStore {
  created: CreateSessionParams | null = null
  chunks: SessionAppendChunkInput[] = []
  updates: Array<{ sessionId: string; patch: SessionUpdateRequest }> = []
  transcripts: Array<{ sessionId: string; transcript: TranscriptResult }> = []
  nextId = '20261115_134200_x4f2'

  async createSession(meta: CreateSessionParams): Promise<{ id: string }> {
    this.created = meta
    return { id: this.nextId }
  }
  async appendChunk(req: SessionAppendChunkInput): Promise<{ file: string }> {
    this.chunks.push(req)
    return { file: `audio/${req.sourceId}/chunk_000.wav` }
  }
  async updateSession(sessionId: string, patch: SessionUpdateRequest): Promise<void> {
    this.updates.push({ sessionId, patch })
  }
  async saveTranscript(sessionId: string, transcript: TranscriptResult): Promise<void> {
    this.transcripts.push({ sessionId, transcript })
  }
}

const TRANSCRIPTION = { engine: 'faster-whisper', model: 'small', language: 'ja' }

const SINGLE_CONFIG: RecordingSessionConfig = {
  sources: [
    {
      id: 'microphone',
      kind: 'microphone',
      device: 'default',
      format: 'mp3',
      encoding: { ...DEFAULT_ENCODING },
      transcription: TRANSCRIPTION
    }
  ],
  meta: { legacyBaseName: 'recording_2026_11_15_1342' }
}

/** separate 録音相当: マイク + デスクトップの2トラック */
const DUAL_CONFIG: RecordingSessionConfig = {
  sources: [
    {
      id: 'microphone',
      kind: 'microphone',
      format: 'mp3',
      encoding: { ...DEFAULT_ENCODING },
      transcription: TRANSCRIPTION
    },
    {
      id: 'desktop',
      kind: 'desktop',
      format: 'mp3',
      encoding: { ...DEFAULT_ENCODING },
      transcription: TRANSCRIPTION
    }
  ],
  meta: { displayName: 'recording_2026_11_15_1342' }
}

const makeSession = () => {
  const store = new InMemoryStore()
  const session = new RecordingSession(store)
  return { store, session }
}

describe('RecordingSession', () => {
  it('start: セッションを作成し sources/transcription を渡す', async () => {
    const { store, session } = makeSession()
    const id = await session.start(SINGLE_CONFIG)

    expect(id).toBe('20261115_134200_x4f2')
    expect(session.id).toBe(id)
    expect(store.created?.sources).toEqual([
      expect.objectContaining({
        id: 'microphone',
        kind: 'microphone',
        device: 'default',
        format: 'mp3'
      })
    ])
    expect(store.created?.meta).toEqual({ legacyBaseName: 'recording_2026_11_15_1342' })
  })

  it('appendChunk: offset/duration を連続採番して保存する', async () => {
    const { store, session } = makeSession()
    await session.start(SINGLE_CONFIG)

    // mp3 CBR 128kbps → 16000 B/s。16000bytes = 1.0秒
    await session.appendChunk('microphone', 1, new Uint8Array(16000).buffer, '2026-11-15T13:42:01.000Z')
    await session.appendChunk('microphone', 2, new Uint8Array(32000).buffer, '2026-11-15T13:42:03.000Z')

    expect(store.chunks).toHaveLength(2)
    expect(store.chunks[0]).toMatchObject({
      sessionId: '20261115_134200_x4f2',
      sourceId: 'microphone',
      audioOffsetSeconds: 0,
      durationSeconds: 1,
      // 送信側の採番をそのまま永続化する
      // （保存失敗で配列位置とずれても transcript 対応が壊れない）
      chunkNumber: 1
    })
    expect(store.chunks[1].audioOffsetSeconds).toBe(1)
    expect(store.chunks[1].durationSeconds).toBe(2)
    expect(store.chunks[1].chunkNumber).toBe(2)
  })

  it('同一チャンク番号の再試行は採番済みの位置を再利用し二重加算しない（1a-2）', async () => {
    const { store, session } = makeSession()
    await session.start(SINGLE_CONFIG)

    // 1つ目を保存し、2つ目の最初の試行が失敗した体で再試行する
    await session.appendChunk('microphone', 1, new Uint8Array(16000).buffer, '2026-11-15T13:42:01.000Z')
    await session.appendChunk('microphone', 2, new Uint8Array(16000).buffer, '2026-11-15T13:42:02.000Z')
      .catch(() => undefined) // 1回目の試行が失敗しても採番は済んでいる
    await session.appendChunk('microphone', 2, new Uint8Array(16000).buffer, '2026-11-15T13:42:02.000Z')
    // 再試行の成功後に後続チャンクが来る
    await session.appendChunk('microphone', 3, new Uint8Array(16000).buffer, '2026-11-15T13:42:03.000Z')

    // 再送分の offset/duration は最初の試行と同じ（加算されない）
    const retries = store.chunks.filter((c) => c.chunkNumber === 2)
    expect(retries.length).toBeGreaterThanOrEqual(2)
    for (const c of retries) {
      expect(c.audioOffsetSeconds).toBe(1)
      expect(c.durationSeconds).toBe(1)
    }
    // 後続チャンクは再試行の影響を受けず正しい位置に乗る
    const third = store.chunks.find((c) => c.chunkNumber === 3)
    expect(third?.audioOffsetSeconds).toBe(2)
    expect(third?.durationSeconds).toBe(1)
  })

  it('appendTranscription: チャンク位置を持つセグメントとして保存する', async () => {
    const { store, session } = makeSession()
    await session.start(SINGLE_CONFIG)
    await session.appendChunk('microphone', 1, new Uint8Array(16000).buffer, '2026-11-15T13:42:01.000Z')
    await session.appendTranscription('microphone', 1, 'こんにちは')

    const saved = store.transcripts[store.transcripts.length - 1].transcript
    expect(saved.id).toBe('live-001')
    expect(saved.mode).toBe('live')
    expect(saved.segments).toHaveLength(1)
    expect(saved.segments[0]).toMatchObject({
      chunkNumber: 1,
      start: 0,
      end: 1,
      text: 'こんにちは'
    })
  })

  it('タイミング未到着の文字起こしはペンディングし appendChunk で後追いする', async () => {
    const { store, session } = makeSession()
    await session.start(SINGLE_CONFIG)

    // 先に結果が届く（WS 応答が chunk 保存より早いレース）
    await session.appendTranscription('microphone', 1, '早すぎた結果')
    expect(store.transcripts).toHaveLength(0)

    // チャンクが来た時点で反映される
    await session.appendChunk('microphone', 1, new Uint8Array(16000).buffer, '2026-11-15T13:42:01.000Z')
    const saved = store.transcripts[store.transcripts.length - 1].transcript
    expect(saved.segments).toHaveLength(1)
    expect(saved.segments[0].chunkNumber).toBe(1)
  })

  it('同一チャンクの重複結果はセグメントを二重にしない', async () => {
    const { store, session } = makeSession()
    await session.start(SINGLE_CONFIG)
    await session.appendChunk('microphone', 1, new Uint8Array(16000).buffer, '2026-11-15T13:42:01.000Z')

    // 切断済みの旧エンジン経由などで同じ結果が二度届くケース
    await session.appendTranscription('microphone', 1, 'こんにちは')
    await session.appendTranscription('microphone', 1, 'こんにちは')

    const saved = store.transcripts[store.transcripts.length - 1].transcript
    expect(saved.segments).toHaveLength(1)
    expect(saved.segments[0].text).toBe('こんにちは')
  })

  it('ペンディング中の重複結果も1件だけ保持する', async () => {
    const { store, session } = makeSession()
    await session.start(SINGLE_CONFIG)

    await session.appendTranscription('microphone', 1, '早すぎた結果')
    await session.appendTranscription('microphone', 1, '早すぎた結果')
    await session.appendChunk('microphone', 1, new Uint8Array(16000).buffer, '2026-11-15T13:42:01.000Z')

    const saved = store.transcripts[store.transcripts.length - 1].transcript
    expect(saved.segments).toHaveLength(1)
  })

  it('transcription 無効なら transcript を作らない', async () => {
    const { store, session } = makeSession()
    const config: RecordingSessionConfig = {
      sources: [{ ...SINGLE_CONFIG.sources[0], transcription: undefined }]
    }
    await session.start(config)
    await session.appendChunk('microphone', 1, new Uint8Array(16000).buffer, '2026-11-15T13:42:01.000Z')
    await session.appendTranscription('microphone', 1, '文字起こし')

    expect(store.transcripts).toHaveLength(0)
  })

  it('finalize: transcript を completed にしセッションを締める', async () => {
    const { store, session } = makeSession()
    await session.start(SINGLE_CONFIG)
    await session.appendChunk('microphone', 1, new Uint8Array(16000).buffer, '2026-11-15T13:42:01.000Z')
    await session.appendTranscription('microphone', 1, 'こんにちは')
    await session.finalize('2026-11-15T13:52:00.000Z', 600)

    const lastTranscript = store.transcripts[store.transcripts.length - 1].transcript
    expect(lastTranscript.status).toBe('completed')
    expect(store.updates).toEqual([
      {
        sessionId: '20261115_134200_x4f2',
        patch: {
          state: 'completed',
          endedAt: '2026-11-15T13:52:00.000Z',
          durationSeconds: 600
        }
      }
    ])
  })

  it('finalize: 一方の音源の transcript 保存が失敗しても他方と音声確定は完了する（1a-3）', async () => {
    const { store, session } = makeSession()
    await session.start(DUAL_CONFIG)
    await session.appendChunk('microphone', 1, new Uint8Array(16000).buffer, '2026-11-15T13:42:01.000Z')
    await session.appendChunk('desktop', 1, new Uint8Array(16000).buffer, '2026-11-15T13:42:01.000Z')

    // desktop の transcript 保存だけ失敗させる
    const origSave = store.saveTranscript.bind(store)
    store.saveTranscript = async (sessionId: string, transcript: TranscriptResult) => {
      if (transcript.id.includes('desktop')) {
        throw new Error('disk full')
      }
      return origSave(sessionId, transcript)
    }

    const result = await session.finalize('2026-11-15T13:45:00.000Z', 180)
    // 音声の確定（updateSession）は例外なく完了する
    expect(store.updates.some((u) => u.patch.state === 'completed')).toBe(true)
    // 失敗した音源だけ報告される
    expect(result.transcriptFailedSourceIds).toEqual(['desktop'])
    // microphone の transcript は completed で保存されている
    const micSaved = store.transcripts.filter((t) => t.transcript.id.includes('microphone'))
    expect(micSaved.some((t) => t.transcript.status === 'completed')).toBe(true)
  })

  it('finalize: session.json 確定の失敗は例外になり、再実行で回復できる（冪等）', async () => {
    const { store, session } = makeSession()
    await session.start(SINGLE_CONFIG)
    await session.appendChunk('microphone', 1, new Uint8Array(16000).buffer, '2026-11-15T13:42:01.000Z')

    const origUpdate = store.updateSession.bind(store)
    let failUpdate = true
    store.updateSession = async (sessionId: string, patch: SessionUpdateRequest) => {
      if (failUpdate) throw new Error('disk full')
      return origUpdate(sessionId, patch)
    }

    // 1回目は確定失敗で例外になる
    await expect(session.finalize('2026-11-15T13:45:00.000Z', 180)).rejects.toThrow('disk full')
    expect(store.updates.some((u) => u.patch.state === 'completed')).toBe(false)

    // 再実行で回復する（transcript は全体書き換え冪等なので重複しない）
    failUpdate = false
    const result = await session.finalize('2026-11-15T13:45:00.000Z', 180)
    expect(result.transcriptFailedSourceIds).toEqual([])
    expect(store.updates.some((u) => u.patch.state === 'completed')).toBe(true)
    // transcript は completed が保たれる
    expect(store.transcripts.some((t) => t.transcript.status === 'completed')).toBe(true)
  })

  it('start 前の appendChunk はエラーになる', async () => {
    const { session } = makeSession()
    await expect(
      session.appendChunk('microphone', 1, new Uint8Array(1).buffer, '2026-11-15T13:42:01.000Z')
    ).rejects.toThrow()
  })

  it('未登録ソースへの appendChunk はエラーになる', async () => {
    const { session } = makeSession()
    await session.start(SINGLE_CONFIG)
    await expect(
      session.appendChunk('desktop', 1, new Uint8Array(1).buffer, '2026-11-15T13:42:01.000Z')
    ).rejects.toThrow('desktop')
  })

  it('ストアの失敗は呼び出し側に伝播する（握り潰さない）', async () => {
    const { store, session } = makeSession()
    await session.start(SINGLE_CONFIG)
    store.appendChunk = async () => {
      throw new Error('disk full')
    }
    await expect(
      session.appendChunk('microphone', 1, new Uint8Array(16000).buffer, '2026-11-15T13:42:01.000Z')
    ).rejects.toThrow('disk full')
  })
})

describe('RecordingSession（マルチソース = separate 録音）', () => {
  it('start: 複数ソースをセッションに渡し transcript は live-<sourceId> になる', async () => {
    const { store, session } = makeSession()
    await session.start(DUAL_CONFIG)

    expect(store.created?.sources.map((s) => s.id)).toEqual(['microphone', 'desktop'])
    expect(store.created?.sources[0].kind).toBe('microphone')
    expect(store.created?.sources[1].kind).toBe('desktop')

    // transcript 初期化（まだ保存はされていないが ID は参照できる）
    expect(session.transcriptFileFor('microphone')).toBe('transcripts/live-microphone.json')
    expect(session.transcriptFileFor('desktop')).toBe('transcripts/live-desktop.json')
  })

  it('offset はソースごとに独立して採番する', async () => {
    const { store, session } = makeSession()
    await session.start(DUAL_CONFIG)

    // mic は 1 チャンク 2 秒、desktop は 1 チャンク 1 秒で交互に届く
    await session.appendChunk('microphone', 1, new Uint8Array(32000).buffer, '2026-11-15T13:42:01.000Z')
    await session.appendChunk('desktop', 1, new Uint8Array(16000).buffer, '2026-11-15T13:42:01.000Z')
    await session.appendChunk('microphone', 2, new Uint8Array(16000).buffer, '2026-11-15T13:42:03.000Z')
    await session.appendChunk('desktop', 2, new Uint8Array(16000).buffer, '2026-11-15T13:42:02.000Z')

    const mic = store.chunks.filter((c) => c.sourceId === 'microphone')
    const desktop = store.chunks.filter((c) => c.sourceId === 'desktop')
    expect(mic.map((c) => c.audioOffsetSeconds)).toEqual([0, 2])
    expect(desktop.map((c) => c.audioOffsetSeconds)).toEqual([0, 1])
  })

  it('文字起こし結果はソースごとの transcript に入る', async () => {
    const { store, session } = makeSession()
    await session.start(DUAL_CONFIG)
    await session.appendChunk('microphone', 1, new Uint8Array(16000).buffer, '2026-11-15T13:42:01.000Z')
    await session.appendChunk('desktop', 1, new Uint8Array(16000).buffer, '2026-11-15T13:42:01.000Z')

    // 同じ chunkNumber=1 でもソースが違えば別 transcript に入る
    await session.appendTranscription('microphone', 1, 'マイク側の発話')
    await session.appendTranscription('desktop', 1, 'デスクトップ側の音')

    const micTranscript = store.transcripts.find((t) => t.transcript.id === 'live-microphone')?.transcript
    const desktopTranscript = store.transcripts.find((t) => t.transcript.id === 'live-desktop')?.transcript
    expect(micTranscript?.segments[0].text).toBe('マイク側の発話')
    expect(desktopTranscript?.segments[0].text).toBe('デスクトップ側の音')
  })

  it('finalize で全ソースの transcript が completed になる', async () => {
    const { store, session } = makeSession()
    await session.start(DUAL_CONFIG)
    await session.finalize('2026-11-15T13:52:00.000Z', 600)

    const completed = store.transcripts.filter((t) => t.transcript.status === 'completed')
    expect(completed.map((t) => t.transcript.id).sort()).toEqual(['live-desktop', 'live-microphone'])
  })

  it('片方のソースが transcription 無効でも録音できる', async () => {
    const { store, session } = makeSession()
    const config: RecordingSessionConfig = {
      sources: [
        { ...DUAL_CONFIG.sources[0] },
        { ...DUAL_CONFIG.sources[1], transcription: undefined }
      ]
    }
    await session.start(config)

    await session.appendChunk('desktop', 1, new Uint8Array(16000).buffer, '2026-11-15T13:42:01.000Z')
    await session.appendTranscription('desktop', 1, '結果')
    expect(store.transcripts).toHaveLength(0)
  })
})
