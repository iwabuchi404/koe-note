/**
 * main 側ファイルシステム・セッションストアのテスト
 *
 * Electron 非依存（rootDir 注入）のため実ファイルで検証する。
 * 担保する不変条件:
 * - セッション作成・一覧・読み込みが roundtrip する
 * - チャンク保存がファイルと session.json の両方を更新する
 * - transcript 保存・読み込みが roundtrip する
 * - パストラバーサル（../ 等）は拒否する
 * - 不存在・破損ファイルは意味のあるエラーになる
 * - 'recording' 状態の読み出しは 'interrupted' に正規化されるが、
 *   書き込み系（appendChunk/update/saveTranscript）は state を汚染しない
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import {
  appendSessionChunk,
  createSessionOnDisk,
  exportSessionAudio,
  listSessions,
  loadSession,
  loadSessionDiarization,
  loadSessionTranscript,
  readSessionAudio,
  saveSessionDiarization,
  saveSessionTranscript,
  updateSession
} from '@main/services/sessionStore'
import { SESSIONS_DIR } from '@shared/session'
import { DEFAULT_ENCODING } from '@shared/audioFormat'
import type { TranscriptResult } from '@shared/transcript'
import type { DiarizationResult } from '@shared/diarization'

let rootDir: string
let sessionsDir: string

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'koenote-test-'))
  sessionsDir = path.join(rootDir, SESSIONS_DIR)
})

afterEach(() => {
  fs.rmSync(rootDir, { recursive: true, force: true })
})

const BASE_META = {
  sources: [
    {
      id: 'microphone',
      kind: 'microphone' as const,
      format: 'wav' as const,
      encoding: { ...DEFAULT_ENCODING }
    }
  ],
  meta: { title: 'テスト録音' }
}

const makeTranscript = (sessionId: string, id = 'live-001'): TranscriptResult => ({
  version: 1,
  id,
  sessionId,
  mode: 'live',
  engine: 'faster-whisper',
  model: 'small',
  sourceId: 'microphone',
  language: 'ja',
  status: 'completed',
  createdAt: '2026-11-15T13:42:00.000Z',
  edited: false,
  segments: [
    { id: 'seg-0000', start: 0, end: 1.5, text: 'こんにちは' }
  ]
})

const appendChunk = (sessionId: string, sourceId = 'microphone', offset = 0) =>
  appendSessionChunk(sessionsDir, {
    sessionId,
    sourceId,
    data: new Uint8Array([82, 73, 70, 70]),
    audioOffsetSeconds: offset,
    durationSeconds: 3,
    recordedAt: '2026-11-15T13:42:00.000Z'
  })

// =============================================================================
// セッション作成・読み込み
// =============================================================================

describe('createSessionOnDisk / loadSession', () => {
  it('セッションディレクトリと session.json を作成する', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    expect(session.id).toMatch(/^\d{8}_\d{6}_[0-9a-z]{4}$/)
    expect(session.state).toBe('recording')

    const sessionDir = path.join(sessionsDir, session.id)
    expect(fs.existsSync(path.join(sessionDir, 'session.json'))).toBe(true)
  })

  it('ディスク上の session.json は作成時の内容と一致する', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    const raw = fs.readFileSync(
      path.join(sessionsDir, session.id, 'session.json'),
      'utf-8'
    )
    expect(JSON.parse(raw)).toEqual(session)
  })

  it("読み出し時 'recording' は 'interrupted' に正規化される（クラッシュ復旧）", () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    const loaded = loadSession(sessionsDir, session.id)
    expect(loaded.state).toBe('interrupted')
    // 正規化は読み出しのみ — ディスク上は 'recording' のまま
    const raw = JSON.parse(
      fs.readFileSync(path.join(sessionsDir, session.id, 'session.json'), 'utf-8')
    )
    expect(raw.state).toBe('recording')
  })

  it('completed セッションは正規化されず roundtrip する', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    updateSession(sessionsDir, session.id, {
      state: 'completed',
      endedAt: '2026-11-15T13:52:00.000Z',
      durationSeconds: 600
    })
    const loaded = loadSession(sessionsDir, session.id)
    expect(loaded.state).toBe('completed')
    expect(loaded.recording.endedAt).toBe('2026-11-15T13:52:00.000Z')
    expect(loaded.recording.durationSeconds).toBe(600)
  })

  it('存在しないセッションの読み込みはエラーになる', () => {
    expect(() => loadSession(sessionsDir, '20261115_134200_aaaa')).toThrow()
  })

  it('session.json の書き込みに失敗した場合は空のセッションディレクトリを残さない', () => {
    // mkdir 成功後に write だけ失敗する状況を再現する
    const spy = vi
      .spyOn(fs, 'writeFileSync')
      .mockImplementationOnce(() => {
        throw new Error('disk full')
      })
    try {
      expect(() => createSessionOnDisk(sessionsDir, BASE_META)).toThrow('disk full')
    } finally {
      spy.mockRestore()
    }
    // session.json のない孤立ディレクトリが残っていない
    if (fs.existsSync(sessionsDir)) {
      expect(fs.readdirSync(sessionsDir)).toEqual([])
    }
  })

  it('パストラバーサル形式の sessionId は拒否する', () => {
    for (const bad of ['../evil', 'a/b', '..\\evil', '20261115_134200_aaaa/../x']) {
      expect(() => loadSession(sessionsDir, bad)).toThrow()
    }
  })
})

// =============================================================================
// セッション一覧
// =============================================================================

describe('listSessions', () => {
  it('複数セッションを新しい順に列挙する', () => {
    const a = createSessionOnDisk(sessionsDir, BASE_META)
    const b = createSessionOnDisk(sessionsDir, BASE_META)
    const list = listSessions(sessionsDir)
    expect(list.map((s) => s.id)).toContain(a.id)
    expect(list.map((s) => s.id)).toContain(b.id)
    expect(list.length).toBe(2)
    expect(list[0].id >= list[1].id).toBe(true)
  })

  it('session.json のない孤立ディレクトリは一覧に含めない', () => {
    createSessionOnDisk(sessionsDir, BASE_META)
    fs.mkdirSync(path.join(sessionsDir, 'orphan_dir'), { recursive: true })
    const list = listSessions(sessionsDir)
    expect(list.length).toBe(1)
  })

  it('破損した session.json はスキップし他は列挙する', () => {
    const ok = createSessionOnDisk(sessionsDir, BASE_META)
    const broken = createSessionOnDisk(sessionsDir, BASE_META)
    fs.writeFileSync(
      path.join(sessionsDir, broken.id, 'session.json'),
      '{ broken json',
      'utf-8'
    )
    const list = listSessions(sessionsDir)
    expect(list.length).toBe(1)
    expect(list[0].id).toBe(ok.id)
  })

  it('sessions ディレクトリが未作成でも空配列を返す', () => {
    expect(listSessions(path.join(rootDir, 'nonexistent'))).toEqual([])
  })
})

// =============================================================================
// チャンク追記
// =============================================================================

describe('appendSessionChunk', () => {
  it('chunk ファイルを書き込み session.json の chunk 一覧を更新する', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    const result = appendChunk(session.id)

    expect(result.file).toBe('audio/microphone/chunk_000.wav')

    const chunkPath = path.join(sessionsDir, session.id, result.file)
    expect(fs.readFileSync(chunkPath)).toEqual(Buffer.from([82, 73, 70, 70]))

    // ディスク上の session.json で検証（読み出し正規化の影響を避ける）
    const raw = JSON.parse(
      fs.readFileSync(path.join(sessionsDir, session.id, 'session.json'), 'utf-8')
    )
    const chunk = raw.sources[0].audio.chunks[0]
    expect(chunk.file).toBe('audio/microphone/chunk_000.wav')
    expect(chunk.audioOffsetSeconds).toBe(0)
    expect(chunk.durationSeconds).toBe(3)
    expect(chunk.bytes).toBe(4)
    // 録音時間はチャンクの終端まで伸びる
    expect(raw.recording.durationSeconds).toBe(3)
    // 書き込み経路が state を interrupted に汚染しない
    expect(raw.state).toBe('recording')
  })

  it('連続した chunk は連番になる', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    for (let i = 0; i < 3; i++) {
      appendChunk(session.id, 'microphone', i * 3)
    }
    const raw = JSON.parse(
      fs.readFileSync(path.join(sessionsDir, session.id, 'session.json'), 'utf-8')
    )
    expect(raw.sources[0].audio.chunks.map((c: { file: string }) => c.file)).toEqual([
      'audio/microphone/chunk_000.wav',
      'audio/microphone/chunk_001.wav',
      'audio/microphone/chunk_002.wav'
    ])
    expect(raw.recording.durationSeconds).toBe(9)
  })

  it('複数 source はそれぞれ独立した連番になる', () => {
    const meta = {
      ...BASE_META,
      sources: [
        ...BASE_META.sources,
        {
          id: 'desktop',
          kind: 'desktop' as const,
          format: 'wav' as const,
          encoding: { ...DEFAULT_ENCODING, channels: 2 }
        }
      ]
    }
    const session = createSessionOnDisk(sessionsDir, meta)

    expect(appendChunk(session.id, 'microphone').file).toBe(
      'audio/microphone/chunk_000.wav'
    )
    expect(appendChunk(session.id, 'desktop').file).toBe('audio/desktop/chunk_000.wav')
    expect(appendChunk(session.id, 'microphone').file).toBe(
      'audio/microphone/chunk_001.wav'
    )

    const raw = JSON.parse(
      fs.readFileSync(path.join(sessionsDir, session.id, 'session.json'), 'utf-8')
    )
    expect(raw.sources[0].audio.chunks).toHaveLength(2)
    expect(raw.sources[1].audio.chunks).toHaveLength(1)
  })

  it('session.json 更新失敗で残った孤児ファイルを次のチャンクで上書きしない', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    appendChunk(session.id) // manifest には chunk_000 のみ

    // 障害再現: 音声だけ書けて session.json 更新が失敗した孤児 chunk_001
    const audioDir = path.join(sessionsDir, session.id, 'audio', 'microphone')
    fs.writeFileSync(path.join(audioDir, 'chunk_001.wav'), Buffer.from('ORPHAN'))

    // 次の追記は manifest 件数(1)ではなくディスク実態を見て chunk_002 になる
    const result = appendChunk(session.id)
    expect(result.file).toBe('audio/microphone/chunk_002.wav')
    // 孤児ファイルの中身は保持される
    expect(fs.readFileSync(path.join(audioDir, 'chunk_001.wav'), 'utf-8')).toBe('ORPHAN')
  })

  it('送信側の chunkNumber が session.json に永続化される', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    appendChunk(session.id) // 暗黙の 1

    appendSessionChunk(sessionsDir, {
      sessionId: session.id,
      sourceId: 'microphone',
      data: new Uint8Array([1, 2, 3]),
      audioOffsetSeconds: 6,
      durationSeconds: 3,
      recordedAt: '2026-11-15T13:42:00.000Z',
      chunkNumber: 5 // 送信側は #5 として送った（#2..#4 は保存失敗を想定）
    })

    const raw = JSON.parse(
      fs.readFileSync(path.join(sessionsDir, session.id, 'session.json'), 'utf-8')
    )
    const chunks = raw.sources[0].audio.chunks
    expect(chunks[1].chunkNumber).toBe(5)
    // chunkNumber 無しの追記は配列位置+1 が記録される
    expect(chunks[0].chunkNumber).toBe(1)
  })

  it('未定義の sourceId への追記はエラーになる', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    expect(() => appendChunk(session.id, 'nonexistent')).toThrow()
  })
})

// =============================================================================
// transcript 保存・読み込み
// =============================================================================

describe('saveSessionTranscript / loadSessionTranscript', () => {
  it('transcript を transcripts/<id>.json に保存し参照を session.json に upsert する', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    const transcript = makeTranscript(session.id)

    saveSessionTranscript(sessionsDir, session.id, transcript)

    const transcriptPath = path.join(
      sessionsDir,
      session.id,
      'transcripts',
      'live-001.json'
    )
    expect(fs.existsSync(transcriptPath)).toBe(true)

    const loaded = loadSession(sessionsDir, session.id)
    expect(loaded.transcripts).toHaveLength(1)
    expect(loaded.transcripts[0].id).toBe('live-001')
    expect(loaded.transcripts[0].file).toBe('transcripts/live-001.json')
    expect(loaded.transcripts[0].status).toBe('completed')

    expect(loadSessionTranscript(sessionsDir, session.id, 'live-001')).toEqual(
      transcript
    )
  })

  it('同じ id の再保存は参照を重複させない', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    saveSessionTranscript(sessionsDir, session.id, makeTranscript(session.id))
    saveSessionTranscript(sessionsDir, session.id, {
      ...makeTranscript(session.id),
      edited: true
    })
    const loaded = loadSession(sessionsDir, session.id)
    expect(loaded.transcripts).toHaveLength(1)
    expect(
      loadSessionTranscript(sessionsDir, session.id, 'live-001').edited
    ).toBe(true)
  })

  it('sessionId が不一致の transcript は拒否する', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    expect(() =>
      saveSessionTranscript(sessionsDir, session.id, makeTranscript('other'))
    ).toThrow()
  })

  it('存在しない transcript の読み込みはエラーになる', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    expect(() =>
      loadSessionTranscript(sessionsDir, session.id, 'post-999')
    ).toThrow()
  })

  it('transcriptId のパストラバーサルは拒否する', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    for (const bad of ['../x', 'a/b', '..\\x']) {
      expect(() =>
        loadSessionTranscript(sessionsDir, session.id, bad)
      ).toThrow()
    }
  })
})

// =============================================================================
// 話者分離結果の保存・読み込み
// =============================================================================

const makeDiarization = (sessionId: string, id = 'dia-001'): DiarizationResult => ({
  version: 1,
  id,
  sessionId,
  sourceId: 'microphone',
  model: 'nemotron-3-diarization',
  status: 'completed',
  createdAt: '2026-11-15T13:42:00.000Z',
  segments: [
    { start: 0, end: 1.5, speaker: 0 },
    { start: 2, end: 4, speaker: 1 },
    { start: 5, end: 6, speaker: 0 }
  ]
})

describe('saveSessionDiarization / loadSessionDiarization', () => {
  it('diarization を diarization/<id>.json に保存し参照を session.json に追加する', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    const result = makeDiarization(session.id)

    saveSessionDiarization(sessionsDir, session.id, result)

    const filePath = path.join(sessionsDir, session.id, 'diarization', 'dia-001.json')
    expect(fs.existsSync(filePath)).toBe(true)

    const loaded = loadSession(sessionsDir, session.id)
    expect(loaded.diarizations).toHaveLength(1)
    expect(loaded.diarizations?.[0].id).toBe('dia-001')
    expect(loaded.diarizations?.[0].file).toBe('diarization/dia-001.json')
    expect(loaded.diarizations?.[0].status).toBe('completed')
    // speakerCount は segments から導出される（speaker 0 と 1 の 2 人）
    expect(loaded.diarizations?.[0].speakerCount).toBe(2)

    expect(loadSessionDiarization(sessionsDir, session.id, 'dia-001')).toEqual(result)
  })

  it('同じ id の再保存は参照を重複させない（upsert）', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    saveSessionDiarization(sessionsDir, session.id, makeDiarization(session.id))
    saveSessionDiarization(sessionsDir, session.id, {
      ...makeDiarization(session.id),
      segments: [{ start: 0, end: 1, speaker: 0 }]
    })
    const loaded = loadSession(sessionsDir, session.id)
    expect(loaded.diarizations).toHaveLength(1)
    expect(loaded.diarizations?.[0].speakerCount).toBe(1)
  })

  it('sessionId が不一致の diarization は拒否する', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    expect(() =>
      saveSessionDiarization(sessionsDir, session.id, makeDiarization('other'))
    ).toThrow()
  })

  it('不正な diarizationId は拒否する', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    expect(() =>
      saveSessionDiarization(sessionsDir, session.id, makeDiarization(session.id, '../dia'))
    ).toThrow()
  })

  it('存在しない diarization の読み込みはエラーになる', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    expect(() =>
      loadSessionDiarization(sessionsDir, session.id, 'dia-999')
    ).toThrow()
  })

  it('diarizations のない旧 session.json を読める', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    const loaded = loadSession(sessionsDir, session.id)
    expect(loaded.diarizations).toBeUndefined()
  })
})

// =============================================================================
// セッション更新
// =============================================================================

describe('updateSession', () => {
  it('state / endedAt / durationSeconds を部分更新する', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    updateSession(sessionsDir, session.id, {
      state: 'completed',
      endedAt: '2026-11-15T13:52:00.000Z',
      durationSeconds: 600
    })
    const loaded = loadSession(sessionsDir, session.id)
    expect(loaded.state).toBe('completed')
    expect(loaded.recording.endedAt).toBe('2026-11-15T13:52:00.000Z')
    expect(loaded.recording.durationSeconds).toBe(600)
    expect(loaded.meta?.title).toBe('テスト録音')
  })

  it('transcript 参照の status/error を更新する', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    saveSessionTranscript(sessionsDir, session.id, makeTranscript(session.id))

    updateSession(sessionsDir, session.id, {
      transcriptRef: { id: 'live-001', status: 'failed', error: 'asr failed' }
    })
    const loaded = loadSession(sessionsDir, session.id)
    expect(loaded.transcripts[0].status).toBe('failed')
    expect(loaded.transcripts[0].error).toBe('asr failed')
  })

  it('meta の既知キーをマージし他の任意キーは保持する', () => {
    const session = createSessionOnDisk(sessionsDir, {
      ...BASE_META,
      meta: { title: '元のタイトル', custom: '残す値' }
    })
    updateSession(sessionsDir, session.id, {
      meta: {
        memo: '自分用メモ',
        marks: [{ id: 'm1', kind: 'important', start: 10, end: 12 }]
      }
    })
    const loaded = loadSession(sessionsDir, session.id)
    expect(loaded.meta?.title).toBe('元のタイトル')
    expect(loaded.meta?.memo).toBe('自分用メモ')
    expect(loaded.meta?.marks).toEqual([{ id: 'm1', kind: 'important', start: 10, end: 12 }])
    expect(loaded.meta?.custom).toBe('残す値')
  })

  it('meta patch で undefined のキーは上書きしない', () => {
    const session = createSessionOnDisk(sessionsDir, {
      ...BASE_META,
      meta: { title: '元のタイトル' }
    })
    updateSession(sessionsDir, session.id, { meta: { memo: '追記' } })
    const loaded = loadSession(sessionsDir, session.id)
    expect(loaded.meta?.title).toBe('元のタイトル')
    expect(loaded.meta?.memo).toBe('追記')
  })

  it('存在しない transcript 参照の更新は no-op（エラーにしない）', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    updateSession(sessionsDir, session.id, {
      transcriptRef: { id: 'tr_missing', status: 'failed' }
    })
    expect(loadSession(sessionsDir, session.id).transcripts).toHaveLength(0)
  })

  it('空の patch でも session.json が壊れない', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    updateSession(sessionsDir, session.id, {})
    const loaded = loadSession(sessionsDir, session.id)
    expect(loaded).toEqual({ ...session, state: 'interrupted' })
  })
})

// =============================================================================
// readSessionAudio（再生用のチャンク結合）
// =============================================================================

describe('readSessionAudio', () => {
  /** 44byte RIFF ヘッダ + PCM の最小 WAV を作る（テスト用） */
  const makeWavChunk = (pcm: number[]): Buffer => {
    const header = Buffer.alloc(44)
    header.write('RIFF', 0, 'ascii')
    header.writeUInt32LE(36 + pcm.length, 4)
    header.write('WAVE', 8, 'ascii')
    header.write('fmt ', 12, 'ascii')
    header.writeUInt32LE(16, 16)
    header.writeUInt16LE(1, 20)
    header.writeUInt16LE(1, 22)
    header.writeUInt32LE(44100, 24)
    header.writeUInt32LE(88200, 28)
    header.writeUInt16LE(2, 32)
    header.writeUInt16LE(16, 34)
    header.write('data', 36, 'ascii')
    header.writeUInt32LE(pcm.length, 40)
    return Buffer.concat([header, Buffer.from(pcm)])
  }

  it('mp3 チャンクはそのまま連結される', () => {
    const meta = {
      ...BASE_META,
      sources: [{ ...BASE_META.sources[0], format: 'mp3' as const }]
    }
    const session = createSessionOnDisk(sessionsDir, meta)
    appendSessionChunk(sessionsDir, {
      sessionId: session.id,
      sourceId: 'microphone',
      data: new Uint8Array([1, 2, 3]),
      audioOffsetSeconds: 0,
      durationSeconds: 1,
      recordedAt: '2026-11-15T13:42:00.000Z'
    })
    appendSessionChunk(sessionsDir, {
      sessionId: session.id,
      sourceId: 'microphone',
      data: new Uint8Array([4, 5]),
      audioOffsetSeconds: 1,
      durationSeconds: 1,
      recordedAt: '2026-11-15T13:42:01.000Z'
    })

    const audio = readSessionAudio(path.join(sessionsDir, session.id))
    expect(audio.mimeType).toBe('audio/mpeg')
    expect(Array.from(audio.data)).toEqual([1, 2, 3, 4, 5])
  })

  it('wav チャンクは PCM を結合し先頭ヘッダのサイズを書き換える', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META) // wav
    for (const pcm of [[1, 2], [3, 4, 5]]) {
      appendSessionChunk(sessionsDir, {
        sessionId: session.id,
        sourceId: 'microphone',
        data: new Uint8Array(makeWavChunk(pcm)),
        audioOffsetSeconds: 0,
        durationSeconds: 1,
        recordedAt: '2026-11-15T13:42:00.000Z'
      })
    }

    const audio = readSessionAudio(path.join(sessionsDir, session.id))
    expect(audio.mimeType).toBe('audio/wav')
    expect(audio.data.toString('ascii', 0, 4)).toBe('RIFF')
    // data サイズ = 2 + 3 = 5
    expect(audio.data.readUInt32LE(40)).toBe(5)
    expect(Array.from(audio.data.subarray(44))).toEqual([1, 2, 3, 4, 5])
  })

  it('チャンクのないセッションはエラーになる', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    expect(() => readSessionAudio(path.join(sessionsDir, session.id))).toThrow()
  })

  it('sourceId で対象ソースを選べる', () => {
    const meta = {
      ...BASE_META,
      sources: [
        { ...BASE_META.sources[0], format: 'mp3' as const },
        {
          id: 'desktop',
          kind: 'desktop' as const,
          format: 'mp3' as const,
          encoding: { ...DEFAULT_ENCODING }
        }
      ]
    }
    const session = createSessionOnDisk(sessionsDir, meta)
    for (const [sourceId, data] of [['microphone', [1, 2]], ['desktop', [9, 8, 7]]] as const) {
      appendSessionChunk(sessionsDir, {
        sessionId: session.id,
        sourceId,
        data: new Uint8Array(data),
        audioOffsetSeconds: 0,
        durationSeconds: 1,
        recordedAt: '2026-11-15T13:42:00.000Z'
      })
    }

    const mic = readSessionAudio(path.join(sessionsDir, session.id), 'microphone')
    expect(Array.from(mic.data)).toEqual([1, 2])
    const desk = readSessionAudio(path.join(sessionsDir, session.id), 'desktop')
    expect(Array.from(desk.data)).toEqual([9, 8, 7])
  })

  it('存在しない sourceId はエラーになる', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    expect(() =>
      readSessionAudio(path.join(sessionsDir, session.id), 'speaker')
    ).toThrow()
  })
})

// =============================================================================
// exportSessionAudio（チャンク → 単一ファイル書き出し）
// =============================================================================

describe('exportSessionAudio', () => {
  const appendMp3 = (sessionId: string, sourceId: string, data: number[]) =>
    appendSessionChunk(sessionsDir, {
      sessionId,
      sourceId,
      data: new Uint8Array(data),
      audioOffsetSeconds: 0,
      durationSeconds: 1,
      recordedAt: '2026-11-15T13:42:00.000Z'
    })

  it('mp3 チャンクを連結して書き出し、バイト数を返す', () => {
    const meta = {
      ...BASE_META,
      sources: [{ ...BASE_META.sources[0], format: 'mp3' as const }]
    }
    const session = createSessionOnDisk(sessionsDir, meta)
    appendMp3(session.id, 'microphone', [1, 2, 3])
    appendMp3(session.id, 'microphone', [4, 5])

    const dest = path.join(rootDir, 'export.mp3')
    const bytes = exportSessionAudio(path.join(sessionsDir, session.id), dest)
    expect(bytes).toBe(5)
    expect(Array.from(fs.readFileSync(dest))).toEqual([1, 2, 3, 4, 5])
    // 一時ファイルは残らない
    expect(fs.existsSync(`${dest}.tmp`)).toBe(false)
  })

  it('wav は RIFF ヘッダのサイズが正しく補正されて書き出される', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META) // wav
    const wavBytes = (pcm: number[]) => {
      const header = Buffer.alloc(44)
      header.write('RIFF', 0, 'ascii')
      header.writeUInt32LE(36 + pcm.length, 4)
      header.write('WAVE', 8, 'ascii')
      header.write('data', 36, 'ascii')
      header.writeUInt32LE(pcm.length, 40)
      return Buffer.concat([header, Buffer.from(pcm)])
    }
    appendSessionChunk(sessionsDir, {
      sessionId: session.id,
      sourceId: 'microphone',
      data: new Uint8Array(wavBytes([1, 2])),
      audioOffsetSeconds: 0,
      durationSeconds: 1,
      recordedAt: '2026-11-15T13:42:00.000Z'
    })
    appendSessionChunk(sessionsDir, {
      sessionId: session.id,
      sourceId: 'microphone',
      data: new Uint8Array(wavBytes([3, 4, 5])),
      audioOffsetSeconds: 1,
      durationSeconds: 1,
      recordedAt: '2026-11-15T13:42:01.000Z'
    })

    const dest = path.join(rootDir, 'export.wav')
    exportSessionAudio(path.join(sessionsDir, session.id), dest)
    const out = fs.readFileSync(dest)
    expect(out.toString('ascii', 0, 4)).toBe('RIFF')
    expect(out.toString('ascii', 8, 12)).toBe('WAVE')
    expect(out.readUInt32LE(4)).toBe(out.length - 8) // RIFF サイズ
    expect(out.readUInt32LE(40)).toBe(5) // data サイズ
    expect(Array.from(out.subarray(44))).toEqual([1, 2, 3, 4, 5])
  })

  it('sourceId で指定したトラックのみ書き出す', () => {
    const meta = {
      ...BASE_META,
      sources: [
        { ...BASE_META.sources[0], format: 'mp3' as const },
        {
          id: 'desktop',
          kind: 'desktop' as const,
          format: 'mp3' as const,
          encoding: { ...DEFAULT_ENCODING }
        }
      ]
    }
    const session = createSessionOnDisk(sessionsDir, meta)
    appendMp3(session.id, 'microphone', [1, 2])
    appendMp3(session.id, 'desktop', [9, 8, 7])

    const dest = path.join(rootDir, 'export-desktop.mp3')
    exportSessionAudio(path.join(sessionsDir, session.id), dest, 'desktop')
    expect(Array.from(fs.readFileSync(dest))).toEqual([9, 8, 7])
  })

  it('書き出し先の親ディレクトリが無くても作成される', () => {
    const meta = {
      ...BASE_META,
      sources: [{ ...BASE_META.sources[0], format: 'mp3' as const }]
    }
    const session = createSessionOnDisk(sessionsDir, meta)
    appendMp3(session.id, 'microphone', [1])

    const dest = path.join(rootDir, 'new', 'nested', 'export.mp3')
    exportSessionAudio(path.join(sessionsDir, session.id), dest)
    expect(fs.existsSync(dest)).toBe(true)
  })

  it('存在しないセッションはエラーになる', () => {
    expect(() =>
      exportSessionAudio(path.join(sessionsDir, 'no-such'), path.join(rootDir, 'x.mp3'))
    ).toThrow()
  })
})

// =============================================================================
// appendSessionChunk の冪等性（1a-2）
// =============================================================================

describe('appendSessionChunk の冪等性', () => {
  const appendNumbered = (
    sessionId: string,
    chunkNumber: number,
    bytes: number[],
    offset = 0,
    sourceId = 'microphone'
  ) =>
    appendSessionChunk(sessionsDir, {
      sessionId,
      sourceId,
      chunkNumber,
      data: new Uint8Array(bytes),
      audioOffsetSeconds: offset,
      durationSeconds: 3,
      recordedAt: '2026-11-15T13:42:00.000Z'
    })

  const readRaw = (sessionId: string) =>
    JSON.parse(fs.readFileSync(path.join(sessionsDir, sessionId, 'session.json'), 'utf-8'))

  it('同一内容の再送は成功 no-op で重複登録しない（IPC応答失敗後の再試行）', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    const first = appendNumbered(session.id, 1, [82, 73, 70, 70])
    // IPC 応答だけ失われた体で同じチャンクを再送する
    const second = appendNumbered(session.id, 1, [82, 73, 70, 70])

    expect(second.file).toBe(first.file)
    const raw = readRaw(session.id)
    expect(raw.sources[0].audio.chunks).toHaveLength(1)
    expect(raw.sources[0].audio.chunks[0].chunkNumber).toBe(1)
    // 録音時間が二重加算されていない
    expect(raw.recording.durationSeconds).toBe(3)
  })

  it('同じ番号で内容が異なる再送は黙って上書きせずエラーにする', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    appendNumbered(session.id, 1, [82, 73, 70, 70])

    expect(() => appendNumbered(session.id, 1, [1, 2, 3, 4, 5])).toThrow(/既に異なる内容/)
    // 元の内容が壊れていない
    const chunkPath = path.join(sessionsDir, session.id, 'audio/microphone/chunk_000.wav')
    expect(fs.readFileSync(chunkPath)).toEqual(Buffer.from([82, 73, 70, 70]))
    expect(readRaw(session.id).sources[0].audio.chunks).toHaveLength(1)
  })

  it('offset/duration が異なる再送も不一致としてエラーにする', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    appendNumbered(session.id, 1, [82, 73, 70, 70], 0)

    expect(() => appendNumbered(session.id, 1, [82, 73, 70, 70], 3)).toThrow(/既に異なる内容/)
  })

  it('chunkNumber 指定ではファイル名が番号から決まる（連番と一致）', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    const r1 = appendNumbered(session.id, 1, [82, 73, 70, 70])
    const r2 = appendNumbered(session.id, 2, [82, 73, 70, 70], 3)
    expect(r1.file).toBe('audio/microphone/chunk_000.wav')
    expect(r2.file).toBe('audio/microphone/chunk_001.wav')
  })

  it('rename 成功後に manifest 更新だけ失敗した状態から再送で整合性が回復する', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    // 「ファイルだけ残り manifest に無い」状態を再現する
    const orphanDir = path.join(sessionsDir, session.id, 'audio/microphone')
    fs.mkdirSync(orphanDir, { recursive: true })
    fs.writeFileSync(path.join(orphanDir, 'chunk_000.wav'), Buffer.from([82, 73, 70, 70]))

    // 再送: manifest に登録され、ファイル名がぶつからず内容も正しい
    const result = appendNumbered(session.id, 1, [82, 73, 70, 70])
    expect(result.file).toBe('audio/microphone/chunk_000.wav')

    const raw = readRaw(session.id)
    expect(raw.sources[0].audio.chunks).toHaveLength(1)
    const chunkPath = path.join(sessionsDir, session.id, result.file)
    expect(fs.readFileSync(chunkPath)).toEqual(Buffer.from([82, 73, 70, 70]))
    // 孤立ファイルが別番号で二重に残っていない
    expect(fs.readdirSync(orphanDir).filter((f) => f.endsWith('.wav'))).toEqual(['chunk_000.wav'])
  })

  it('順序どおりの複数チャンクは manifest・ファイルともに一貫する', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    appendNumbered(session.id, 1, [82, 73, 70, 70], 0)
    appendNumbered(session.id, 2, [1, 2, 3, 4], 3)
    appendNumbered(session.id, 3, [5, 6, 7, 8], 6)

    const raw = readRaw(session.id)
    const chunks = raw.sources[0].audio.chunks
    expect(chunks.map((c: { chunkNumber: number }) => c.chunkNumber)).toEqual([1, 2, 3])
    expect(chunks.map((c: { audioOffsetSeconds: number }) => c.audioOffsetSeconds)).toEqual([0, 3, 6])
    expect(raw.recording.durationSeconds).toBe(9)
  })

  // ---- 修正12: 内容照合による原本保護 ----

  it('同一番号・同一サイズで異なるバイト列の再送はエラーになり原本を上書きしない', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    appendNumbered(session.id, 1, [82, 73, 70, 70])
    // 同じ 4 バイトで内容だけ異なる再送（レビュー再現ケース1）
    expect(() => appendNumbered(session.id, 1, [82, 73, 70, 71])).toThrow(/PERMANENT_SAVE_ERROR/)

    const chunkPath = path.join(sessionsDir, session.id, 'audio/microphone/chunk_000.wav')
    expect(fs.readFileSync(chunkPath)).toEqual(Buffer.from([82, 73, 70, 70]))
    expect(readRaw(session.id).sources[0].audio.chunks).toHaveLength(1)
  })

  it('同一番号・異なるサイズの再送もエラーになる', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    appendNumbered(session.id, 1, [82, 73, 70, 70])
    expect(() => appendNumbered(session.id, 1, [82, 73, 70])).toThrow(/PERMANENT_SAVE_ERROR/)
    expect(readRaw(session.id).sources[0].audio.chunks).toHaveLength(1)
  })

  it('同一内容でも offset が異なる再送はエラーになる', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    appendNumbered(session.id, 1, [82, 73, 70, 70], 0)
    expect(() => appendNumbered(session.id, 1, [82, 73, 70, 70], 3)).toThrow(/PERMANENT_SAVE_ERROR/)
  })

  it('同一内容でも duration が異なる再送はエラーになる', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    appendSessionChunk(sessionsDir, {
      sessionId: session.id,
      sourceId: 'microphone',
      chunkNumber: 1,
      data: new Uint8Array([82, 73, 70, 70]),
      audioOffsetSeconds: 0,
      durationSeconds: 3,
      recordedAt: '2026-11-15T13:42:00.000Z'
    })
    expect(() =>
      appendSessionChunk(sessionsDir, {
        sessionId: session.id,
        sourceId: 'microphone',
        chunkNumber: 1,
        data: new Uint8Array([82, 73, 70, 70]),
        audioOffsetSeconds: 0,
        durationSeconds: 4,
        recordedAt: '2026-11-15T13:42:00.000Z'
      })
    ).toThrow(/PERMANENT_SAVE_ERROR/)
  })

  it('manifest 登録済みで原本が消失している場合、メタデータ一致の再送で安全に復旧する', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    appendNumbered(session.id, 1, [82, 73, 70, 70])
    const chunkPath = path.join(sessionsDir, session.id, 'audio/microphone/chunk_000.wav')
    fs.unlinkSync(chunkPath)

    // メタデータ完全一致の再送は復旧として受理される
    const result = appendNumbered(session.id, 1, [82, 73, 70, 70])
    expect(result.file).toBe('audio/microphone/chunk_000.wav')
    expect(fs.readFileSync(chunkPath)).toEqual(Buffer.from([82, 73, 70, 70]))
    // manifest は重複登録されない
    expect(readRaw(session.id).sources[0].audio.chunks).toHaveLength(1)
  })

  it('manifest 登録済みで原本が消失しメタデータが一致しない再送は明示的エラーになる', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    appendNumbered(session.id, 1, [82, 73, 70, 70])
    fs.unlinkSync(path.join(sessionsDir, session.id, 'audio/microphone/chunk_000.wav'))

    expect(() => appendNumbered(session.id, 1, [1, 2, 3, 4, 5, 6])).toThrow(/PERMANENT_SAVE_ERROR/)
    // 推測でファイルを作らない
    expect(fs.existsSync(path.join(sessionsDir, session.id, 'audio/microphone/chunk_000.wav'))).toBe(false)
  })

  it('manifest 未登録で同一内容の原本がある場合は再利用し manifest のみ更新する', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    // rename 成功後に manifest 更新だけ失敗した状態を再現
    const orphanDir = path.join(sessionsDir, session.id, 'audio/microphone')
    fs.mkdirSync(orphanDir, { recursive: true })
    const orphanPath = path.join(orphanDir, 'chunk_000.wav')
    fs.writeFileSync(orphanPath, Buffer.from([82, 73, 70, 70]))
    const before = fs.statSync(orphanPath).mtimeMs

    const result = appendNumbered(session.id, 1, [82, 73, 70, 70])
    expect(result.file).toBe('audio/microphone/chunk_000.wav')
    const raw = readRaw(session.id)
    expect(raw.sources[0].audio.chunks).toHaveLength(1)
    expect(raw.sources[0].audio.chunks[0].chunkNumber).toBe(1)
    // 原本は再書き込みされずそのまま残る（mtime が変わらない）
    expect(fs.statSync(orphanPath).mtimeMs).toBe(before)
  })

  it('manifest 未登録で異なる内容の原本がある場合は上書きせずエラーにする', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    const orphanDir = path.join(sessionsDir, session.id, 'audio/microphone')
    fs.mkdirSync(orphanDir, { recursive: true })
    const orphanPath = path.join(orphanDir, 'chunk_000.wav')
    fs.writeFileSync(orphanPath, Buffer.from([9, 9, 9, 9]))

    expect(() => appendNumbered(session.id, 1, [82, 73, 70, 70])).toThrow(/PERMANENT_SAVE_ERROR/)
    // 既存原本が上書きされていない
    expect(fs.readFileSync(orphanPath)).toEqual(Buffer.from([9, 9, 9, 9]))
    // manifest にも登録されない
    expect(readRaw(session.id).sources[0].audio.chunks).toHaveLength(0)
  })

  it('同一チャンクの複数回再送は常に同じ結果で manifest・ファイルが一貫する', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    appendNumbered(session.id, 1, [82, 73, 70, 70])
    for (let i = 0; i < 3; i++) {
      const result = appendNumbered(session.id, 1, [82, 73, 70, 70])
      expect(result.file).toBe('audio/microphone/chunk_000.wav')
    }
    const raw = readRaw(session.id)
    expect(raw.sources[0].audio.chunks).toHaveLength(1)
    expect(raw.recording.durationSeconds).toBe(3)
    const orphanDir = path.join(sessionsDir, session.id, 'audio/microphone')
    expect(fs.readdirSync(orphanDir).filter((f) => f.endsWith('.wav'))).toEqual(['chunk_000.wav'])
  })

  it('原本なし・manifest なしの新規保存はこれまでどおり書き込む', () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    appendNumbered(session.id, 1, [82, 73, 70, 70])
    const chunkPath = path.join(sessionsDir, session.id, 'audio/microphone/chunk_000.wav')
    expect(fs.readFileSync(chunkPath)).toEqual(Buffer.from([82, 73, 70, 70]))
    expect(readRaw(session.id).sources[0].audio.chunks).toHaveLength(1)
  })
})
