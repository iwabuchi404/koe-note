/**
 * SpeechCppServerService のテスト
 *
 * spawn / fetch / isPortInUse は全て注入フェイク。
 * - バイナリ解決順（env > speech-bin/ > PATH）
 * - ensureRunning: serve 起動 → /health ポーリング → ready
 * - 同一モデルは再起動しない、別モデルは再起動する
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { EventEmitter } from 'events'
import fs from 'fs'
import os from 'os'
import path from 'path'

vi.mock('../../src/main/services/appLog', () => ({ writeLog: vi.fn() }))

import {
  SpeechCppServerService,
  defaultResolveSpeechCppBinary
} from '@main/services/speechCppServer'
import type { ChildProcess } from 'child_process'

/** spawn のフェイク。stdout/stderr は EventEmitter、pid 固定。
 *  `Ready at` 行を emit して listen 開始を再現する */
const fakeChild = (pid = 1234, readyUrl = 'http://127.0.0.1:8780'): ChildProcess => {
  const child = new EventEmitter() as ChildProcess
  child.stdout = new EventEmitter() as never
  child.stderr = new EventEmitter() as never
  // pid は readonly 型のため defineProperty で差し込む
  Object.defineProperty(child, 'pid', { value: pid, configurable: true })
  child.kill = vi.fn(() => {
    setImmediate(() => child.emit('exit', 0, null))
    return true
  }) as never
  // Ready 行は spawn 後にリスナーが付いてから出す（生成直後に emit すると
  // まだ誰も聞いていなくて取りこぼす）
  const stderrEmitter = child.stderr as unknown as EventEmitter
  const origOn = stderrEmitter.on.bind(stderrEmitter)
  stderrEmitter.on = ((event: string, listener: (...args: unknown[]) => void) => {
    const result = origOn(event, listener)
    if (event === 'data') {
      setImmediate(() => stderrEmitter.emit('data', Buffer.from(`Ready at ${readyUrl}/`)))
    }
    return result
  }) as never
  return child
}

const okHealth = vi.fn(async () => ({ ok: true, json: async () => ({ status: 'ok' }) })) as unknown as typeof fetch

/** /v1/models に models を返す fetch フェイク（/health は ok） */
const fakeFetchServing = (models: string[]) =>
  vi.fn(async (url: unknown) => {
    const u = String(url)
    if (u.endsWith('/v1/models')) {
      return { ok: true, json: async () => ({ data: models.map((id) => ({ id })) }) }
    }
    return { ok: true, json: async () => ({ status: 'ok' }) }
  }) as unknown as typeof fetch

const makeService = (overrides: Partial<ConstructorParameters<typeof SpeechCppServerService>[0]> = {}) =>
  new SpeechCppServerService({
    resolveBinary: () => '/bin/speech.exe',
    isPortInUse: async () => false,
    fetchFn: okHealth,
    spawnFn: (() => fakeChild()) as typeof import('child_process').spawn,
    killProcess: (child) => {
      child.kill('SIGTERM')
    },
    timings: { readyMaxAttempts: 5, readyIntervalMs: 1 },
    log: () => {},
    ...overrides
  })

describe('SpeechCppServerService', () => {
  it('serve <model> --port 0 で起動し Ready 行の URL で ready になる', async () => {
    const spawnFn = vi.fn(() => fakeChild(1234, 'http://127.0.0.1:51234'))
    const svc = makeService({ spawnFn: spawnFn as never })

    await svc.ensureRunning('parakeet-tdt_ctc-0.6b-ja')

    expect(spawnFn).toHaveBeenCalledWith(
      '/bin/speech.exe',
      ['serve', 'parakeet-tdt_ctc-0.6b-ja', '--port', '0', '--host', '127.0.0.1'],
      expect.objectContaining({ stdio: ['ignore', 'pipe', 'pipe'] })
    )
    expect(svc.getStatus().running).toBe(true)
    expect(svc.getStatus().model).toBe('parakeet-tdt_ctc-0.6b-ja')
    // --port 0 で割り当たった実ポートが POST 先として返る
    expect(svc.getBaseUrl()).toBe('http://127.0.0.1:51234')
  })

  it('同一モデルなら再起動しない', async () => {
    const spawnFn = vi.fn(() => fakeChild())
    const svc = makeService({ spawnFn: spawnFn as never })

    await svc.ensureRunning('m1')
    await svc.ensureRunning('m1')

    expect(spawnFn).toHaveBeenCalledTimes(1)
  })

  it('別モデルなら停止してから再起動する', async () => {
    const children = [fakeChild(100), fakeChild(200)]
    const spawnFn = vi.fn(() => children.shift() ?? fakeChild())
    const svc = makeService({ spawnFn: spawnFn as never })

    await svc.ensureRunning('m1')
    await svc.ensureRunning('m2')

    expect(spawnFn).toHaveBeenCalledTimes(2)
    expect(svc.getStatus().model).toBe('m2')
  })

  it('バイナリ無し＋ポート占有なし → 導入未済のエラー', async () => {
    const svc = makeService({
      resolveBinary: () => null,
      isPortInUse: async () => false
    })
    await expect(svc.ensureRunning('m1')).rejects.toThrow('バイナリが見つかりません')
  })

  it('バイナリ無し＋外部サーバーが同じモデルを serve → 採用する', async () => {
    const spawnFn = vi.fn(() => fakeChild())
    const svc = makeService({
      resolveBinary: () => null,
      isPortInUse: async () => true,
      fetchFn: fakeFetchServing(['m1']),
      spawnFn: spawnFn as never
    })
    await svc.ensureRunning('m1')
    expect(spawnFn).not.toHaveBeenCalled()
    expect(svc.getStatus().model).toBe('m1')
    expect(svc.getBaseUrl()).toBe('http://127.0.0.1:8780')
  })

  it('バイナリ無し＋外部サーバーが別モデルを serve → 明示的に失敗する', async () => {
    const svc = makeService({
      resolveBinary: () => null,
      isPortInUse: async () => true,
      fetchFn: fakeFetchServing(['parakeet-tdt_ctc-0.6b-ja'])
    })
    await expect(svc.ensureRunning('qwen3-asr-0.6b')).rejects.toThrow('を提供中')
  })

  it('バイナリ無し＋ポート占有が speech.cpp 以外 → 明示的に失敗する', async () => {
    const notSpeech = vi.fn(async () => {
      throw new Error('ECONNREFUSED')
    }) as unknown as typeof fetch
    const svc = makeService({
      resolveBinary: () => null,
      isPortInUse: async () => true,
      fetchFn: notSpeech
    })
    await expect(svc.ensureRunning('m1')).rejects.toThrow('speech.cpp 以外')
  })

  it('バイナリあり＋固定ポート占有でも自分のサーバーを別ポートで立てる', async () => {
    const spawnFn = vi.fn(() => fakeChild(999, 'http://127.0.0.1:62000'))
    const svc = makeService({
      isPortInUse: async () => true, // 8780 は他者が占有中の想定
      spawnFn: spawnFn as never
    })
    await svc.ensureRunning('m1')
    // 外部サーバーに頼らず自分の --port 0 サーバーが使われる
    expect(spawnFn).toHaveBeenCalledTimes(1)
    expect(svc.getBaseUrl()).toBe('http://127.0.0.1:62000')
  })

  it('health が応答しないとタイムアウトする', async () => {
    const ngHealth = vi.fn(async () => {
      throw new Error('ECONNREFUSED')
    }) as unknown as typeof fetch
    const svc = makeService({
      fetchFn: ngHealth,
      timings: { readyMaxAttempts: 3, readyIntervalMs: 1 }
    })
    await expect(svc.ensureRunning('m1')).rejects.toThrow('タイムアウト')
    expect(svc.getStatus().running).toBe(false)
  })
})

describe('defaultResolveSpeechCppBinary', () => {
  const OLD_ENV = process.env
  beforeEach(() => {
    process.env = { ...OLD_ENV }
    vi.resetModules()
  })
  afterEach(() => {
    process.env = OLD_ENV
  })

  it('SPEECH_CPP_PATH が指す既存ファイルを最優先する', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koenote-bin-'))
    const bin = path.join(dir, 'speech.exe')
    fs.writeFileSync(bin, 'x')
    process.env.SPEECH_CPP_PATH = bin

    // PATH probe が失敗しても env が優先される（spawnSync は実際に叩かれるため
    // speech が PATH に無い環境でも env があれば先に return する）
    const resolved = defaultResolveSpeechCppBinary(dir)
    expect(resolved).toBe(bin)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('env 未設定時は <projectRoot>/speech-bin/speech.exe を探す', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koenote-root-'))
    delete process.env.SPEECH_CPP_PATH
    const binDir = path.join(dir, 'speech-bin')
    fs.mkdirSync(binDir)
    const bin = path.join(binDir, process.platform === 'win32' ? 'speech.exe' : 'speech')
    fs.writeFileSync(bin, 'x')

    expect(defaultResolveSpeechCppBinary(dir)).toBe(bin)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('パッケージ版は resourcesPath/speech-bin/ を projectRoot より優先する', () => {
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'koenote-root-'))
    const resources = fs.mkdtempSync(path.join(os.tmpdir(), 'koenote-res-'))
    delete process.env.SPEECH_CPP_PATH
    const exeName = process.platform === 'win32' ? 'speech.exe' : 'speech'
    const resBinDir = path.join(resources, 'speech-bin')
    fs.mkdirSync(resBinDir)
    const resBin = path.join(resBinDir, exeName)
    fs.writeFileSync(resBin, 'x')
    // projectRoot 側にも別バイナリを置いて優先順を確認する
    const rootBinDir = path.join(projectRoot, 'speech-bin')
    fs.mkdirSync(rootBinDir)
    fs.writeFileSync(path.join(rootBinDir, exeName), 'x')

    const prev = process.resourcesPath
    try {
      Object.defineProperty(process, 'resourcesPath', { value: resources, configurable: true })
      expect(defaultResolveSpeechCppBinary(projectRoot)).toBe(resBin)
    } finally {
      Object.defineProperty(process, 'resourcesPath', { value: prev, configurable: true })
      fs.rmSync(projectRoot, { recursive: true, force: true })
      fs.rmSync(resources, { recursive: true, force: true })
    }
  })
})

describe('SpeechCppServerService 並列起動の合流（SH-3 回帰）', () => {
  it('同一モデルの並列 2 呼び出しで spawnFn は 1 回のみ、両方 baseUrl 確定後に resolve する', async () => {
    const spawnFn = vi.fn(() => fakeChild(1234, 'http://127.0.0.1:51234'))
    const svc = makeService({ spawnFn: spawnFn as never })

    // resolve 時点での baseUrl を記録（早期 resolve だと null になる）
    const urlsAtResolve: Array<string | null> = []
    const p1 = svc.ensureRunning('m1').then(() => { urlsAtResolve.push(svc.getBaseUrl()) })
    const p2 = svc.ensureRunning('m1').then(() => { urlsAtResolve.push(svc.getBaseUrl()) })

    await Promise.all([p1, p2])

    expect(spawnFn).toHaveBeenCalledTimes(1)
    // 両方とも baseUrl 確定後に resolve している（waitForReady 完了前の早期 resolve 防止）
    expect(urlsAtResolve).toEqual(['http://127.0.0.1:51234', 'http://127.0.0.1:51234'])
  })

  it('m1 起動中に m2 を要求しても落ちず、m1 完了後に m2 へ切り替わる', async () => {
    const children = [
      fakeChild(100, 'http://127.0.0.1:51001'),
      fakeChild(200, 'http://127.0.0.1:51002')
    ]
    const spawnFn = vi.fn(() => children.shift() ?? fakeChild())
    const svc = makeService({ spawnFn: spawnFn as never })

    // 旧実装では p2 が 'speech.cpp サーバーが起動処理中です' で reject した
    const p1 = svc.ensureRunning('m1')
    const p2 = svc.ensureRunning('m2')

    await Promise.all([p1, p2])

    expect(spawnFn).toHaveBeenCalledTimes(2)
    expect(svc.getStatus().model).toBe('m2')
    expect(svc.getBaseUrl()).toBe('http://127.0.0.1:51002')
  })

  it('起動失敗（タイムアウト）時に並列待機側も reject され、次の呼び出しで再試行できる', async () => {
    let healthOk = false
    const switchableHealth = vi.fn(async () => {
      if (!healthOk) throw new Error('ECONNREFUSED')
      return { ok: true, json: async () => ({ status: 'ok' }) }
    }) as unknown as typeof fetch
    const svc = makeService({
      fetchFn: switchableHealth,
      timings: { readyMaxAttempts: 3, readyIntervalMs: 1 }
    })

    const p1 = svc.ensureRunning('m1')
    const p2 = svc.ensureRunning('m1')

    await expect(p1).rejects.toThrow('タイムアウト')
    await expect(p2).rejects.toThrow('タイムアウト')

    // startPromise がクリアされているので、health が回復すれば再試行できる
    healthOk = true
    await svc.ensureRunning('m1')
    expect(svc.getBaseUrl()).not.toBeNull()
    expect(svc.getStatus().model).toBe('m1')
  })
})
