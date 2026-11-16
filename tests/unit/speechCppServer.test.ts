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

/** spawn のフェイク。stdout/stderr は EventEmitter、pid 固定 */
const fakeChild = (pid = 1234): ChildProcess => {
  const child = new EventEmitter() as ChildProcess
  child.stdout = new EventEmitter() as never
  child.stderr = new EventEmitter() as never
  child.pid = pid
  child.kill = vi.fn(() => {
    setImmediate(() => child.emit('exit', 0, null))
    return true
  }) as never
  return child
}

const okHealth = vi.fn(async () => ({ ok: true, json: async () => ({ status: 'ok' }) })) as unknown as typeof fetch

const makeService = (overrides: Partial<ConstructorParameters<typeof SpeechCppServerService>[0]> = {}) =>
  new SpeechCppServerService({
    resolveBinary: () => '/bin/speech.exe',
    isPortInUse: async () => false,
    fetchFn: okHealth,
    spawnFn: () => fakeChild(),
    killProcess: (child) => {
      child.kill('SIGTERM')
    },
    timings: { readyMaxAttempts: 5, readyIntervalMs: 1 },
    log: () => {},
    ...overrides
  })

describe('SpeechCppServerService', () => {
  it('serve <model> --port 8780 で起動し health 待機後に ready になる', async () => {
    const spawnFn = vi.fn(() => fakeChild())
    const svc = makeService({ spawnFn: spawnFn as never })

    await svc.ensureRunning('parakeet-tdt_ctc-0.6b-ja')

    expect(spawnFn).toHaveBeenCalledWith(
      '/bin/speech.exe',
      ['serve', 'parakeet-tdt_ctc-0.6b-ja', '--port', '8780', '--host', '127.0.0.1'],
      expect.objectContaining({ stdio: ['ignore', 'pipe', 'pipe'] })
    )
    expect(svc.getStatus().running).toBe(true)
    expect(svc.getStatus().model).toBe('parakeet-tdt_ctc-0.6b-ja')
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

  it('バイナリ無し＋ポート占有あり → 外部サーバーとして採用する', async () => {
    const spawnFn = vi.fn(() => fakeChild())
    const svc = makeService({
      resolveBinary: () => null,
      isPortInUse: async () => true,
      spawnFn: spawnFn as never
    })
    await svc.ensureRunning('m1')
    expect(spawnFn).not.toHaveBeenCalled()
    expect(svc.getStatus().model).toBe('m1')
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
})
