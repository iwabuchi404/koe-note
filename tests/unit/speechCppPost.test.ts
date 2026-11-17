/**
 * speech.cpp post アダプタ（engines/speechCppPost）のテスト
 *
 * fetch は注入フェイクで、OpenAI 互換の verbose_json 応答を
 * TranscriptionResult に写像すること、WAV 以外・HTTP エラー・
 * 接続失敗を AppError に写像することを検証する。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

vi.mock('../../src/main/services/appLog', () => ({ writeLog: vi.fn() }))

import fs from 'fs'
import os from 'os'
import path from 'path'
import { createSpeechCppTranscriber } from '@main/services/engines/speechCppPost'
import { AppError } from '@main/core/errors'

const wavPath = (dir: string) => path.join(dir, 'chunk_000.wav')

const verboseJson = {
  task: 'transcribe',
  duration: 3.0,
  text: 'こんにちは世界',
  language: 'ja',
  segments: [
    {
      id: 0,
      start: 0,
      end: 1.5,
      text: 'こんにちは',
      words: [{ word: 'こんにちは', start: 0, end: 1.5 }]
    },
    { id: 1, start: 1.5, end: 3.0, text: '世界' }
  ]
}

const okResponse = (body: unknown) =>
  ({ ok: true, status: 200, json: async () => body }) as unknown as Response

const ngResponse = (status: number, body: unknown) =>
  ({ ok: false, status, json: async () => body }) as unknown as Response

describe('createSpeechCppTranscriber', () => {
  let dir: string
  const ensureRunning = vi.fn(async (_model: string) => {})

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koenote-speechcpp-'))
    fs.writeFileSync(wavPath(dir), Buffer.alloc(64, 1))
    ensureRunning.mockClear()
  })

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const makeTranscriber = (fetchFn: typeof fetch) =>
    createSpeechCppTranscriber({
      server: { ensureRunning, getBaseUrl: () => 'http://127.0.0.1:8780' },
      fetchFn,
      log: () => {}
    })('parakeet-tdt_ctc-0.6b-ja')

  it('verbose_json を TranscriptionResult に写像する', async () => {
    const fetchFn = vi.fn(async () => okResponse(verboseJson)) as unknown as typeof fetch
    const result = await makeTranscriber(fetchFn)(wavPath(dir), 'ja')

    expect(result.duration).toBe(3.0)
    expect(result.language).toBe('ja')
    expect(result.segments).toHaveLength(2)
    expect(result.segments[0]).toMatchObject({ start: 0, end: 1.5, text: 'こんにちは' })
    expect(result.segments[0].words).toEqual([{ word: 'こんにちは', start: 0, end: 1.5 }])
    expect(result.segments[1].words).toBeUndefined()
    expect(result.segment_count).toBe(2)
  })

  it('segments のない応答（qwen3-asr 系）は text を1セグメントとして採用する', async () => {
    // qwen3-asr は verbose_json でも { task, language, duration, text } のみ返す
    const qwenJson = {
      task: 'transcribe',
      language: 'ja',
      duration: 9.24,
      text: '今日はいい天気ですね。'
    }
    const fetchFn = vi.fn(async () => okResponse(qwenJson)) as unknown as typeof fetch
    const result = await makeTranscriber(fetchFn)(wavPath(dir), 'ja')

    expect(result.segments).toEqual([{ start: 0, end: 9.24, text: '今日はいい天気ですね。' }])
    expect(result.segment_count).toBe(1)
    expect(result.duration).toBe(9.24)
  })

  it('segments も text も無い応答は空のまま返す', async () => {
    const fetchFn = vi.fn(async () =>
      okResponse({ task: 'transcribe', language: 'ja', duration: 0 })
    ) as unknown as typeof fetch
    const result = await makeTranscriber(fetchFn)(wavPath(dir), 'ja')

    expect(result.segments).toEqual([])
    expect(result.segment_count).toBe(0)
  })

  it('サーバー ensure にモデル名を渡し、multipart に file/language を載せる（model は省略 — 内部名とずれるため）', async () => {
    const fetchFn = vi.fn(async () => okResponse(verboseJson)) as unknown as typeof fetch
    await makeTranscriber(fetchFn)(wavPath(dir), 'ja')

    expect(ensureRunning).toHaveBeenCalledWith('parakeet-tdt_ctc-0.6b-ja')
    const [url, init] = (fetchFn as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [
      string,
      RequestInit
    ]
    expect(url).toContain('/v1/audio/transcriptions')
    expect(init.method).toBe('POST')
    const form = init.body as FormData
    expect(form.get('model')).toBeNull()
    expect(form.get('language')).toBe('ja')
    expect(form.get('response_format')).toBe('verbose_json')
    expect(form.get('file')).toBeTruthy()
  })

  it('mp3 は WAV 変換してから送信する（アップロード名も .wav になる）', async () => {
    const mp3 = path.join(dir, 'chunk_000.mp3')
    fs.writeFileSync(mp3, Buffer.alloc(16, 2))
    const wav = Buffer.alloc(44 + 32, 7)
    const convertToWav = vi.fn(async () => wav)
    const fetchFn = vi.fn(async () => okResponse(verboseJson)) as unknown as typeof fetch

    const transcribe = createSpeechCppTranscriber({
      server: { ensureRunning, getBaseUrl: () => 'http://127.0.0.1:8780' },
      fetchFn,
      convertToWav,
      log: () => {}
    })('parakeet-tdt_ctc-0.6b-ja')

    const result = await transcribe(mp3, 'ja')
    expect(result.segments).toHaveLength(2)
    expect(convertToWav).toHaveBeenCalledWith(mp3)
    expect(ensureRunning).toHaveBeenCalled()

    const [, init] = (fetchFn as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [
      string,
      RequestInit
    ]
    const file = (init.body as FormData).get('file') as File
    expect(file.name).toBe('chunk_000.wav')
  })

  it('WAV 変換に失敗したら INVALID_ARGUMENT（サーバーは起動しない）', async () => {
    const mp3 = path.join(dir, 'chunk_000.mp3')
    fs.writeFileSync(mp3, Buffer.alloc(16))
    const fetchFn = vi.fn(async () => okResponse({})) as unknown as typeof fetch

    const transcribe = createSpeechCppTranscriber({
      server: { ensureRunning, getBaseUrl: () => 'http://127.0.0.1:8780' },
      fetchFn,
      convertToWav: async () => {
        throw new Error('decode failed')
      },
      log: () => {}
    })('parakeet-tdt_ctc-0.6b-ja')

    await expect(transcribe(mp3, 'ja')).rejects.toMatchObject({
      name: 'AppError',
      code: 'INVALID_ARGUMENT'
    })
    expect(ensureRunning).not.toHaveBeenCalled()
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('存在しないファイルは NOT_FOUND', async () => {
    const fetchFn = vi.fn(async () => okResponse({})) as unknown as typeof fetch
    await expect(makeTranscriber(fetchFn)(path.join(dir, 'none.wav'), 'ja')).rejects.toMatchObject({
      code: 'NOT_FOUND'
    })
  })

  it('model_not_found は UNKNOWN_MODEL に写像する', async () => {
    const fetchFn = vi.fn(async () =>
      ngResponse(404, { error: { message: 'model not loaded', code: 'model_not_found' } })
    ) as unknown as typeof fetch

    await expect(makeTranscriber(fetchFn)(wavPath(dir), 'ja')).rejects.toMatchObject({
      name: 'AppError',
      code: 'UNKNOWN_MODEL'
    })
  })

  it('413 は INVALID_ARGUMENT（25MB 超過）に写像する', async () => {
    const fetchFn = vi.fn(async () =>
      ngResponse(413, { error: { message: 'payload too large' } })
    ) as unknown as typeof fetch

    await expect(makeTranscriber(fetchFn)(wavPath(dir), 'ja')).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT'
    })
  })

  it('接続失敗は SERVER_UNAVAILABLE に写像する', async () => {
    const fetchFn = vi.fn(async () => {
      throw new Error('fetch failed: ECONNREFUSED')
    }) as unknown as typeof fetch

    await expect(makeTranscriber(fetchFn)(wavPath(dir), 'ja')).rejects.toMatchObject({
      code: 'SERVER_UNAVAILABLE'
    })
  })

  it('その他の HTTP エラーは UNKNOWN に写像する', async () => {
    const fetchFn = vi.fn(async () =>
      ngResponse(500, { error: { message: 'internal error' } })
    ) as unknown as typeof fetch

    await expect(makeTranscriber(fetchFn)(wavPath(dir), 'ja')).rejects.toMatchObject({
      code: 'UNKNOWN'
    })
  })
})
