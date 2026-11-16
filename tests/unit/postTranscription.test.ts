/**
 * postTranscription executor のセッション対象テスト
 *
 * セッションのチャンクを順に文字起こしし、チャンクの
 * audioOffsetSeconds にセグメント相対値を足した実値タイムスタンプを
 * 持つ TranscriptResult を transcripts/post-NNN.json に保存する。
 * 途中失敗は部分結果を failed で残し、ジョブは失敗にする。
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
  loadSessionTranscript
} from '@main/services/sessionStore'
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

  it('session 対象: チャンク順に文字起こしし offset を実値で足す', async () => {
    const calls: string[] = []
    const executor = createPostTranscriptionExecutor({
      sessionsRoot: () => rootDir,
      transcribeFile: async (filePath) => {
        calls.push(filePath)
        return whisperResult(`c${calls.length}`)
      }
    })

    const output = await executor(makeJob())

    // post-001 に保存される
    expect(output.transcriptId).toBe('post-001')
    // 2 チャンク分のファイルが対象（パスにチャンク名が含まれる）
    expect(calls).toHaveLength(2)
    expect(calls[0]).toContain('chunk_000')
    expect(calls[1]).toContain('chunk_001')

    const transcript = loadSessionTranscript(rootDir, SESSION_ID, 'post-001')
    expect(transcript.status).toBe('completed')
    expect(transcript.mode).toBe('post')
    expect(transcript.segments).toHaveLength(4)
    // チャンク2 のセグメントは audioOffsetSeconds=10 が足される
    expect(transcript.segments[2]).toMatchObject({ start: 10, end: 11 })
    expect(transcript.segments[3]).toMatchObject({ start: 11, end: 12 })

    // session.json の参照にも載る
    const session = loadSession(rootDir, SESSION_ID)
    expect(session.transcripts.map((t) => t.id)).toContain('post-001')
  })

  it('2回目の実行は post-002 を採番する', async () => {
    const executor = createPostTranscriptionExecutor({
      sessionsRoot: () => rootDir,
      transcribeFile: async () => whisperResult('x')
    })

    const first = await executor(makeJob())
    const second = await executor(makeJob({ id: 'job-2' }))

    expect(first.transcriptId).toBe('post-001')
    expect(second.transcriptId).toBe('post-002')
  })

  it('途中チャンク失敗: 部分結果を failed で保存しジョブは失敗', async () => {
    let call = 0
    const executor = createPostTranscriptionExecutor({
      sessionsRoot: () => rootDir,
      transcribeFile: async () => {
        call++
        if (call === 2) throw new Error('decode error')
        return whisperResult('ok')
      }
    })

    await expect(executor(makeJob())).rejects.toThrow('decode error')

    const transcript = loadSessionTranscript(rootDir, SESSION_ID, 'post-001')
    expect(transcript.status).toBe('failed')
    // 1チャンク目の2セグメントだけ残る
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
      }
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
