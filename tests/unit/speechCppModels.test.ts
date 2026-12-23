/**
 * SpeechCppModelService のテスト
 *
 * execFile / spawn は全て注入フェイク。実プロセス・実バイナリは使わない。
 * - parseCatalog: recognition タスクのみ・既定タイプ集約・ラベル解決
 * - listModels: バイナリ無し → SERVER_UNAVAILABLE、execFile 失敗 → UNKNOWN
 * - pull: spawn 引数、stderr 進捗パース、完了/失敗の最終イベント、二重 pull 拒否
 * - cancelPull / remove
 */
import { describe, it, expect, vi } from 'vitest'
import { EventEmitter } from 'events'
import type { ChildProcess } from 'child_process'

vi.mock('../../src/main/services/appLog', () => ({ writeLog: vi.fn() }))

import {
  SpeechCppModelService,
  parseCatalog,
  toModelInfo,
  type SpeechCppModelsDeps
} from '@main/services/speechCppModels'
import type { SpeechCppCatalogJson, SpeechCppPullProgressEvent } from '@shared/speechCpp'

const CATALOG: SpeechCppCatalogJson = {
  version: '0.11.0',
  directory: 'C:\\cache\\speech.cpp\\models',
  models: [
    {
      name: 'parakeet-tdt_ctc-0.6b-ja',
      repository: 'sakasegawa/parakeet-GGUF',
      revision: 'abc',
      task: 'recognition',
      languages: ['ja'],
      files: [
        { type: 'q8_0', file: 'a.gguf', size: 660_000_000, sha256: 'x', url: 'u', path: 'p', fetched: true, partial: 0 },
        { type: 'f16', file: 'b.gguf', size: 1_240_000_000, sha256: 'y', url: 'u', path: 'q', fetched: false, partial: 0 }
      ]
    },
    {
      name: 'qwen3-asr-0.6b',
      repository: 'sakasegawa/qwen-GGUF',
      revision: 'def',
      task: 'recognition',
      languages: ['ja', 'en'],
      files: [
        { type: 'q8_0', file: 'c.gguf', size: 840_000_000, sha256: 'z', url: 'u', path: 'r', fetched: false, partial: 1024 }
      ]
    },
    {
      name: 'qwen3-tts-0.6b',
      repository: 'sakasegawa/tts-GGUF',
      revision: 'ghi',
      task: 'synthesis',
      languages: ['ja'],
      files: [{ type: 'q8_0', file: 'd.gguf', size: 1, sha256: 'w', url: 'u', path: 's', fetched: true, partial: 0 }]
    }
  ],
  old: []
}

const fakeChild = (pid = 42): ChildProcess => {
  const child = new EventEmitter() as ChildProcess
  child.stdout = new EventEmitter() as never
  child.stderr = new EventEmitter() as never
  // pid は readonly 型のため defineProperty で差し込む
  Object.defineProperty(child, 'pid', { value: pid, configurable: true })
  child.kill = vi.fn(() => {
    setImmediate(() => child.emit('exit', 0, null))
    return true
  }) as never
  return child
}

const okExecFile = (stdout = JSON.stringify(CATALOG)) =>
  vi.fn((_f: string, _a: string[], _o: object, cb: (e: Error | null, so: string, se: string) => void) => {
    cb(null, stdout, '')
    return fakeChild()
  })

const makeService = (overrides: Partial<SpeechCppModelsDeps> = {}) =>
  new SpeechCppModelService({
    resolveBinary: () => '/bin/speech.exe',
    execFileFn: okExecFile() as never,
    spawnFn: (() => fakeChild()) as typeof import('child_process').spawn,
    log: () => {},
    ...overrides
  })

describe('parseCatalog', () => {
  it('recognition タスクのみ抽出し既定タイプ（files[0]）で集約する', () => {
    const info = parseCatalog(CATALOG)
    expect(info).toHaveLength(2)
    const parakeet = info.find((m) => m.name === 'parakeet-tdt_ctc-0.6b-ja')!
    expect(parakeet.fetched).toBe(true)
    expect(parakeet.type).toBe('q8_0')
    expect(parakeet.sizeBytes).toBe(660_000_000)
    expect(parakeet.label).toContain('Parakeet')
    expect(parakeet.variants).toEqual([
      { type: 'q8_0', sizeBytes: 660_000_000, fetched: true, partialBytes: 0 },
      { type: 'f16', sizeBytes: 1_240_000_000, fetched: false, partialBytes: 0 }
    ])
    const qwen = info.find((m) => m.name === 'qwen3-asr-0.6b')!
    expect(qwen.fetched).toBe(false)
    expect(qwen.partialBytes).toBe(1024)
  })

  it('カタログ外のモデルは name をラベルにする', () => {
    const model = { ...CATALOG.models[1], name: 'unknown-model' }
    expect(toModelInfo(model).label).toBe('unknown-model')
  })

  it('SPEECH_CPP_MODELS の定義順に並べ、定義外は後ろに置く', () => {
    const base = CATALOG.models[1]
    const info = parseCatalog({
      ...CATALOG,
      models: [
        { ...base, name: 'zzz-unknown' },
        { ...base, name: 'reazonspeech-v2' },
        { ...base, name: 'qwen3-asr-0.6b' },
        { ...base, name: 'kanaria-v1.0' }
      ]
    })
    expect(info.map((m) => m.name)).toEqual([
      'kanaria-v1.0',
      'reazonspeech-v2',
      'qwen3-asr-0.6b',
      'zzz-unknown'
    ])
  })

  it('非商用モデルだけに nonCommercial を付与する', () => {
    const base = CATALOG.models[1]
    // KLab-ASR は SPEECH_CPP_MODELS から削除済み（CC BY-NC 4.0）。
    // 定義が無いため非商用フラグは付かず、parseCatalog では除外される
    const klab = toModelInfo({ ...base, name: 'klab-asr-v1.0' })
    const kanaria = toModelInfo({ ...base, name: 'kanaria-v1.0' })
    expect(klab.nonCommercial).toBeUndefined()
    expect(kanaria.nonCommercial).toBeUndefined()
    const filtered = parseCatalog({
      ...CATALOG,
      models: [{ ...base, name: 'klab-asr-v1.0' }, { ...base, name: 'kanaria-v1.0' }]
    })
    expect(filtered.map((m) => m.name)).toEqual(['kanaria-v1.0'])
  })
})

describe('listModels', () => {
  it('speech models --json を実行して結果を返す', async () => {
    const execFileFn = okExecFile()
    const svc = makeService({ execFileFn: execFileFn as never })
    const list = await svc.listModels()
    expect(execFileFn).toHaveBeenCalledWith('/bin/speech.exe', ['models', '--json'], expect.anything(), expect.any(Function))
    expect(list).toHaveLength(2)
  })

  it('バイナリ無し → SERVER_UNAVAILABLE', async () => {
    const svc = makeService({ resolveBinary: () => null })
    await expect(svc.listModels()).rejects.toMatchObject({ code: 'SERVER_UNAVAILABLE' })
  })

  it('execFile 失敗 → UNKNOWN', async () => {
    const execFileFn = vi.fn((_f: string, _a: string[], _o: object, cb: (e: Error | null, s: string, se: string) => void) => {
      cb(new Error('boom'), '', '')
      return fakeChild()
    })
    const svc = makeService({ execFileFn: execFileFn as never })
    await expect(svc.listModels()).rejects.toMatchObject({ code: 'UNKNOWN' })
  })

  it('JSON 壊れ → UNKNOWN', async () => {
    const svc = makeService({ execFileFn: okExecFile('{broken') as never })
    await expect(svc.listModels()).rejects.toMatchObject({ code: 'UNKNOWN' })
  })
})

describe('pull', () => {
  it('speech pull NAME を spawn し stderr 進捗を通知する', async () => {
    const child = fakeChild()
    const spawnFn = vi.fn(() => child)
    const svc = makeService({ spawnFn: spawnFn as never })
    const events: SpeechCppPullProgressEvent[] = []

    const promise = svc.pull('parakeet-tdt_ctc-0.6b-ja', (e) => events.push(e))
    child.stderr!.emit('data', Buffer.from('  512 MB of 660 MB, 77%, 12.3 MB/s\n'))
    child.emit('exit', 0, null)
    await promise

    expect(spawnFn).toHaveBeenCalledWith('/bin/speech.exe', ['pull', 'parakeet-tdt_ctc-0.6b-ja'], expect.anything())
    const progress = events.find((e) => e.percent === 77)
    expect(progress).toBeTruthy()
    expect(progress!.bytesDownloaded).toBeCloseTo(512 * 1024 * 1024, -5)
    expect(progress!.totalBytes).toBeCloseTo(660 * 1024 * 1024, -5)
    expect(events.at(-1)).toMatchObject({ done: true, percent: 100 })
  })

  it('同じ model の二重 pull は拒否される', async () => {
    const child = fakeChild()
    const svc = makeService({ spawnFn: (() => child) as typeof import('child_process').spawn })
    const first = svc.pull('m1', () => {})
    await expect(svc.pull('m1', () => {})).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
    child.emit('exit', 0, null)
    await first
  })

  it('非0終了 → DOWNLOAD_FAILED で reject し done イベントに error を入れる', async () => {
    const child = fakeChild()
    const svc = makeService({ spawnFn: (() => child) as typeof import('child_process').spawn })
    const events: SpeechCppPullProgressEvent[] = []
    const promise = svc.pull('m1', (e) => events.push(e))
    child.stderr!.emit('data', Buffer.from('some failure detail\n'))
    child.emit('exit', 1, null)
    await expect(promise).rejects.toMatchObject({ code: 'DOWNLOAD_FAILED' })
    expect(events.at(-1)).toMatchObject({ done: true, error: expect.stringContaining('some failure detail') })
  })

  it('cancelPull は子プロセスを終了させ（Windows は taskkill）エラーにしない', async () => {
    const child = fakeChild(4242)
    const spawnFn = vi.fn(() => child)
    const svc = makeService({ spawnFn: spawnFn as never })
    const events: SpeechCppPullProgressEvent[] = []
    const promise = svc.pull('m1', (e) => events.push(e))
    svc.cancelPull('m1')
    if (process.platform === 'win32') {
      expect(spawnFn).toHaveBeenCalledWith('taskkill', ['/pid', '4242', '/f', '/t'], expect.anything())
      child.emit('exit', 1, null) // taskkill が子を落とすと非0終了する
    } else {
      expect(child.kill).toHaveBeenCalled()
    }
    // キャンセルは正常解決（rejectしない・done.cancelled を通知）
    await promise
    expect(events.at(-1)).toMatchObject({ done: true, cancelled: true })
  })
})

describe('remove', () => {
  it('speech rm NAME を実行する', async () => {
    const execFileFn = okExecFile()
    const svc = makeService({ execFileFn: execFileFn as never })
    await svc.remove('parakeet-tdt_ctc-0.6b-ja')
    expect(execFileFn).toHaveBeenCalledWith('/bin/speech.exe', ['rm', 'parakeet-tdt_ctc-0.6b-ja'], {}, expect.any(Function))
  })

  it('rm 失敗 → UNKNOWN', async () => {
    const execFileFn = vi.fn((_f: string, _a: string[], _o: object, cb: (e: Error | null, s: string, se: string) => void) => {
      cb(new Error('boom'), '', 'rm failed')
      return fakeChild()
    })
    const svc = makeService({ execFileFn: execFileFn as never })
    await expect(svc.remove('m1')).rejects.toMatchObject({ code: 'UNKNOWN' })
  })
})
