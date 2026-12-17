/**
 * postTranscription executor のセッション対象テスト（MT-1 通し音声清書）
 *
 * チャンクを連続 PCM に復元し、固定長ブロックごとに文字起こしする。
 * ブロック先頭オフセットを足した実値タイムスタンプを持つ
 * TranscriptResult を transcripts/post-NNN.json に保存する。
 * 途中失敗は部分結果を failed で残し、ジョブは失敗にする。
 * （連続音声ローダは注入で差し替え、executor の責務だけを検証する）
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

vi.mock('../../src/main/services/appLog', () => ({ writeLog: vi.fn() }))

import fs from 'fs'
import os from 'os'
import path from 'path'
import { createPostTranscriptionExecutor } from '@main/services/postTranscription'
import {
  appendSessionChunk,
  createSessionOnDisk,
  loadSession,
  loadSessionTranscript,
  saveSessionTranscript
} from '@main/services/sessionStore'
import {
  appendTranscriptSegment,
  createTranscript,
  withTranscriptStatus
} from '@shared/transcript'
import type { TranscriptionJob } from '@shared/transcriptionJob'
import type { TranscriptionResult } from '@shared/types'

const SESSION_ID = '20261115_134200_test'

const makeJob = (overrides: Partial<TranscriptionJob> = {}): TranscriptionJob => ({
  id: 'job-1',
  target: { type: 'session', sessionId: SESSION_ID },
  engine: 'faster-whisper',
  model: 'small',
  language: 'ja',
  status: 'running',
  createdAt: '2026-11-15T13:42:00.000Z',
  ...overrides
})

const whisperResult = (text: string): TranscriptionResult => ({
  language: 'ja',
  duration: 2,
  segments: [
    { start: 0, end: 1, text: `${text}1` },
    { start: 1, end: 2, text: `${text}2` }
  ],
  created_at: 0,
  segment_count: 2
})

/** 指定秒数の合成連続音声（16kHz）を返す loadContinuous 注入 */
const fakeLoadContinuous = (seconds: number) =>
  (async () => ({
    samples: new Float32Array(Math.round(seconds * 16000)),
    sampleRate: 16000
  }))

describe('createPostTranscriptionExecutor', () => {
  let rootDir: string

  beforeEach(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'koenote-post-'))
    createSessionOnDisk(rootDir, {
      id: SESSION_ID,
      sources: [
        {
          id: 'microphone',
          kind: 'microphone',
          format: 'mp3',
          encoding: { sampleRate: 48000, channels: 1, bitDepth: 16, mp3BitrateKbps: 128 }
        }
      ]
    })
    // 2 チャンク: offset 0s と 10s
    appendSessionChunk(rootDir, {
      sessionId: SESSION_ID,
      sourceId: 'microphone',
      data: new Uint8Array([1, 2, 3]),
      audioOffsetSeconds: 0,
      durationSeconds: 10,
      recordedAt: '2026-11-15T13:42:00.000Z'
    })
    appendSessionChunk(rootDir, {
      sessionId: SESSION_ID,
      sourceId: 'microphone',
      data: new Uint8Array([4, 5, 6]),
      audioOffsetSeconds: 10,
      durationSeconds: 10,
      recordedAt: '2026-11-15T13:42:10.000Z'
    })
  })

  afterEach(() => {
    fs.rmSync(rootDir, { recursive: true, force: true })
  })

  it('session 対象: 連続音声をブロック分割して文字起こしし offset を実値で足す', async () => {
    const calls: string[] = []
    const executor = createPostTranscriptionExecutor({
      sessionsRoot: () => rootDir,
      transcribeFile: async (filePath) => {
        calls.push(filePath)
        return whisperResult(`c${calls.length}`)
      },
      loadContinuous: fakeLoadContinuous(40) // 40秒 → 30秒+10秒の2ブロック
    })

    const output = await executor(makeJob())

    // post-001 に保存される
    expect(output.transcriptId).toBe('post-001')
    // ブロックごとの一時 WAV が対象（チャンクファイルではない）
    expect(calls).toHaveLength(2)
    expect(calls[0]).toContain('block_000.wav')
    expect(calls[1]).toContain('block_001.wav')

    const transcript = loadSessionTranscript(rootDir, SESSION_ID, 'post-001')
    expect(transcript.status).toBe('completed')
    expect(transcript.mode).toBe('post')
    expect(transcript.segments).toHaveLength(4)
    // 2ブロック目のセグメントはブロック先頭 30秒が足される
    expect(transcript.segments[2]).toMatchObject({ start: 30, end: 31 })
    expect(transcript.segments[3]).toMatchObject({ start: 31, end: 32 })

    // session.json の参照にも載る
    const session = loadSession(rootDir, SESSION_ID)
    expect(session.transcripts.map((t) => t.id)).toContain('post-001')
  })

  it('SD-4: チャンク境界が目標±5秒窓内にあると清書ブロックが吸着する', async () => {
    // 28.4 秒にチャンク境界を追加（30 秒目標の窓 [25, 35] 内）
    appendSessionChunk(rootDir, {
      sessionId: SESSION_ID,
      sourceId: 'microphone',
      data: new Uint8Array([7, 8, 9]),
      audioOffsetSeconds: 28.4,
      durationSeconds: 10,
      recordedAt: '2026-11-15T13:42:28.400Z'
    })

    const executor = createPostTranscriptionExecutor({
      sessionsRoot: () => rootDir,
      transcribeFile: async () => whisperResult('x'),
      loadContinuous: fakeLoadContinuous(40)
    })

    await executor(makeJob())

    const transcript = loadSessionTranscript(rootDir, SESSION_ID, 'post-001')
    // 吸着しなければ 2 ブロック目は 30 秒開始だが、
    // 28.4 のチャンク境界へ吸着するため 28.4 秒開始になる
    expect(transcript.segments[2].start).toBeCloseTo(28.4, 3)
    expect(transcript.segments[3].start).toBeCloseTo(29.4, 3)
  })

  it('session 対象: 30秒未満なら1ブロックだけ文字起こしする', async () => {
    const calls: string[] = []
    const executor = createPostTranscriptionExecutor({
      sessionsRoot: () => rootDir,
      transcribeFile: async (filePath) => {
        calls.push(filePath)
        return whisperResult('x')
      },
      loadContinuous: fakeLoadContinuous(20)
    })

    await executor(makeJob())
    expect(calls).toHaveLength(1)
  })

  it('2回目の実行は post-002 を採番する', async () => {
    const executor = createPostTranscriptionExecutor({
      sessionsRoot: () => rootDir,
      transcribeFile: async () => whisperResult('x'),
      loadContinuous: fakeLoadContinuous(20)
    })

    const first = await executor(makeJob())
    const second = await executor(makeJob({ id: 'job-2' }))

    expect(first.transcriptId).toBe('post-001')
    expect(second.transcriptId).toBe('post-002')
  })

  it('途中ブロック失敗: 部分結果を failed で保存しジョブは失敗', async () => {
    let call = 0
    const executor = createPostTranscriptionExecutor({
      sessionsRoot: () => rootDir,
      transcribeFile: async () => {
        call++
        if (call === 2) throw new Error('decode error')
        return whisperResult('ok')
      },
      loadContinuous: fakeLoadContinuous(40) // 2ブロック目で失敗させる
    })

    await expect(executor(makeJob())).rejects.toThrow('decode error')

    const transcript = loadSessionTranscript(rootDir, SESSION_ID, 'post-001')
    expect(transcript.status).toBe('failed')
    // 1ブロック目の2セグメントだけ残る
    expect(transcript.segments).toHaveLength(2)
  })

  it('file 対象: 丸ごと文字起こしして result で返す', async () => {
    const executor = createPostTranscriptionExecutor({
      sessionsRoot: () => rootDir,
      transcribeFile: async (filePath) => {
        expect(filePath).toBe('/some/audio.mp3')
        return whisperResult('whole')
      }
    })

    const output = await executor(
      makeJob({ target: { type: 'file', filePath: '/some/audio.mp3' } })
    )

    expect(output.result?.segments).toHaveLength(2)
    expect(output.transcriptId).toBeUndefined()
  })

  it('チャンクの無いソースはエラー', async () => {
    createSessionOnDisk(rootDir, {
      id: 'empty-session',
      sources: [
        {
          id: 'microphone',
          kind: 'microphone',
          format: 'mp3',
          encoding: { sampleRate: 48000, channels: 1, bitDepth: 16, mp3BitrateKbps: 128 }
        }
      ]
    })
    const executor = createPostTranscriptionExecutor({
      sessionsRoot: () => rootDir,
      transcribeFile: async () => whisperResult('x')
    })

    await expect(
      executor(makeJob({ target: { type: 'session', sessionId: 'empty-session' } }))
    ).rejects.toThrow('チャンクがありません')
  })

  it('engine 振り分け: transcribeFileFor が engine/model を受け取る', async () => {
    const calls: Array<{ engine: string; model: string }> = []
    const executor = createPostTranscriptionExecutor({
      sessionsRoot: () => rootDir,
      transcribeFileFor: (engine, model) => {
        calls.push({ engine, model })
        return async () => whisperResult('via-speechcpp')
      },
      loadContinuous: fakeLoadContinuous(20)
    })

    const output = await executor(
      makeJob({ engine: 'speech.cpp', model: 'parakeet-tdt_ctc-0.6b-ja' })
    )

    expect(calls).toEqual([{ engine: 'speech.cpp', model: 'parakeet-tdt_ctc-0.6b-ja' }])
    const transcript = loadSessionTranscript(rootDir, SESSION_ID, output.transcriptId as string)
    expect(transcript.engine).toBe('speech.cpp')
    expect(transcript.segments[0].text).toBe('via-speechcpp1')
  })

  it('engine 振り分けの既定実装: faster-whisper 以外はエラー', async () => {
    const executor = createPostTranscriptionExecutor({
      sessionsRoot: () => rootDir,
      transcribeFile: async () => whisperResult('x')
    })

    await expect(executor(makeJob({ engine: 'unknown-engine' }))).rejects.toThrow(
      '未対応の文字起こしエンジン'
    )
  })
})

describe('session-fill: 欠けチャンクの補完', () => {
  let rootDir: string

  const seedLiveTranscript = (chunkNumbers: number[]) => {
    let t = createTranscript({
      id: 'live-001',
      sessionId: SESSION_ID,
      mode: 'live',
      engine: 'faster-whisper',
      model: 'small',
      sourceId: 'microphone',
      language: 'ja',
      createdAt: '2026-11-15T13:42:00.000Z'
    })
    chunkNumbers.forEach((n) => {
      t = appendTranscriptSegment(t, {
        chunkNumber: n,
        start: (n - 1) * 10,
        end: (n - 1) * 10 + 5,
        text: `live-${n}`
      })
    })
    saveSessionTranscript(rootDir, SESSION_ID, withTranscriptStatus(t, 'completed'))
  }

  const fillJob = (overrides: Partial<TranscriptionJob> = {}): TranscriptionJob =>
    makeJob({
      target: { type: 'session-fill', sessionId: SESSION_ID, transcriptId: 'live-001' },
      ...overrides
    })

  beforeEach(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'koenote-fill-'))
    createSessionOnDisk(rootDir, {
      id: SESSION_ID,
      sources: [
        {
          id: 'microphone',
          kind: 'microphone',
          format: 'mp3',
          encoding: { sampleRate: 48000, channels: 1, bitDepth: 16, mp3BitrateKbps: 128 }
        }
      ]
    })
    // 3 チャンク: offset 0s / 10s / 20s
    for (const [i, offset] of [0, 10, 20].entries()) {
      appendSessionChunk(rootDir, {
        sessionId: SESSION_ID,
        sourceId: 'microphone',
        data: new Uint8Array([i + 1, i + 2, i + 3]),
        audioOffsetSeconds: offset,
        durationSeconds: 10,
        recordedAt: `2026-11-15T13:42:${String(offset).padStart(2, '0')}.000Z`
      })
    }
    seedLiveTranscript([1, 3]) // チャンク2 が欠け
  })

  afterEach(() => {
    fs.rmSync(rootDir, { recursive: true, force: true })
  })

  it('欠けたチャンクだけを文字起こしして既存 transcript にマージする', async () => {
    const calls: string[] = []
    const executor = createPostTranscriptionExecutor({
      sessionsRoot: () => rootDir,
      transcribeFile: async (filePath) => {
        calls.push(filePath)
        return whisperResult('fill')
      }
    })

    const output = await executor(fillJob())

    expect(output.transcriptId).toBe('live-001')
    // chunk_001（= 欠けの2番目チャンク）のみが対象
    expect(calls).toHaveLength(1)
    expect(calls[0]).toContain('chunk_001')

    const transcript = loadSessionTranscript(rootDir, SESSION_ID, 'live-001')
    expect(transcript.status).toBe('completed')
    expect(transcript.mode).toBe('live')
    // live seg(0-5) + fill seg(10-11,11-12) + live seg(20-25) の計4件、時系列順
    expect(transcript.segments.map((s) => s.text)).toEqual(['live-1', 'fill1', 'fill2', 'live-3'])
    // 補完セグメントはチャンク offset=10 が足され chunkNumber=2 を持つ
    expect(transcript.segments[1]).toMatchObject({ chunkNumber: 2, start: 10, end: 11 })
    // seg-NNNN が採番し直されている
    expect(transcript.segments.map((s) => s.id)).toEqual([
      'seg-0000', 'seg-0001', 'seg-0002', 'seg-0003'
    ])

    // session.json の参照は新規に増えない（post-001 は作らない）
    const session = loadSession(rootDir, SESSION_ID)
    expect(session.transcripts.map((t) => t.id)).not.toContain('post-001')
  })

  it('欠けが無ければ何もしない', async () => {
    // 全チャンク埋め直し
    seedLiveTranscript([1, 2, 3])
    const calls: string[] = []
    const executor = createPostTranscriptionExecutor({
      sessionsRoot: () => rootDir,
      transcribeFile: async (filePath) => {
        calls.push(filePath)
        return whisperResult('x')
      }
    })

    const output = await executor(fillJob())
    expect(output.transcriptId).toBe('live-001')
    expect(calls).toHaveLength(0)
    expect(loadSessionTranscript(rootDir, SESSION_ID, 'live-001').segments).toHaveLength(3)
  })

  it('途中失敗: 埋まった分だけ保存してから失敗を返す', async () => {
    // チャンク2・3 が欠け（seedLiveTranscript([1]) に差し替え）
    seedLiveTranscript([1])
    let call = 0
    const executor = createPostTranscriptionExecutor({
      sessionsRoot: () => rootDir,
      transcribeFile: async () => {
        call++
        if (call === 2) throw new Error('decode error')
        return whisperResult('fill')
      }
    })

    await expect(executor(fillJob())).rejects.toThrow('decode error')

    // チャンク2 分だけ補完されて保存されている（チャンク3 は次回リトライ可）
    const transcript = loadSessionTranscript(rootDir, SESSION_ID, 'live-001')
    expect(transcript.segments.map((s) => s.chunkNumber)).toEqual([1, 2, 2])
  })

  it('transcript が無ければエラー', async () => {
    const executor = createPostTranscriptionExecutor({
      sessionsRoot: () => rootDir,
      transcribeFile: async () => whisperResult('x')
    })
    await expect(
      executor(
        makeJob({
          target: { type: 'session-fill', sessionId: SESSION_ID, transcriptId: 'live-999' }
        })
      )
    ).rejects.toThrow('transcript が見つかりません')
  })
})
