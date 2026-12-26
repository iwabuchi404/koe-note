/**
 * speechCppDiarize（話者分離の実行）のテスト
 *
 * runCli / loadContinuous を注入し、実 CLI・実音声デコードなしで検証する。
 * 担保する不変条件:
 * - CLI 引数が ['diarize', model, '--format', 'json', <wav>] である
 * - 結果が diarization/dia-NNN.json と session.json の参照に保存される
 * - 一時ディレクトリ（WAV）は成功・失敗どちらでも消える
 * - CLI 失敗時は status='failed' の参照が保存され例外になる
 * - バイナリが無い・チャンクが無い場合は分かるエラーで失敗する
 * - キュー経由で diarize ジョブが実行され diarizationId が job に反映される
 */
import fs from 'fs'
import os from 'os'
import path from 'path'

vi.mock('../../src/main/services/appLog', () => ({ writeLog: vi.fn() }))

import {
  appendSessionChunk,
  createSessionOnDisk,
  loadSession,
  loadSessionDiarization
} from '@main/services/sessionStore'
import { diarizeSessionSource, diarizeTimeoutMs } from '@main/services/speechCppDiarize'
import { TranscriptionQueue } from '@main/services/transcriptionQueue'
import { SESSIONS_DIR } from '@shared/session'
import { DEFAULT_ENCODING } from '@shared/audioFormat'
import type { TranscriptionJob } from '@shared/transcriptionJob'

let rootDir: string
let sessionsDir: string

beforeEach(() => {
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'koenote-dia-test-'))
  sessionsDir = path.join(rootDir, SESSIONS_DIR)
})

afterEach(() => {
  fs.rmSync(rootDir, { recursive: true, force: true })
})

const BASE_META = {
  sources: [
    {
      id: 'desktop',
      kind: 'desktop' as const,
      format: 'wav' as const,
      encoding: { ...DEFAULT_ENCODING }
    }
  ]
}

/** チャンクを 1 件持つセッションを作る（内容はダミー。loadContinuous は注入する） */
const makeSession = () => {
  const session = createSessionOnDisk(sessionsDir, BASE_META)
  appendSessionChunk(sessionsDir, {
    sessionId: session.id,
    sourceId: 'desktop',
    data: new Uint8Array([82, 73, 70, 70]),
    audioOffsetSeconds: 0,
    durationSeconds: 3,
    recordedAt: '2026-11-15T13:42:00.000Z'
  })
  return session
}

const fakeContinuous = () => ({
  samples: new Float32Array(16000 * 3),
  sampleRate: 16000
})

const VALID_STDOUT = JSON.stringify({
  file: 'source.wav',
  segments: [
    { start: 0, end: 1.5, speaker: 0 },
    { start: 2, end: 3, speaker: 1 }
  ]
})

describe('diarizeSessionSource', () => {
  it('正常: CLI 引数・結果の保存・一時ディレクトリの消去', async () => {
    const session = makeSession()
    const calls: Array<{ binary: string; args: string[] }> = []
    const runCli = async (binary: string, args: string[]) => {
      calls.push({ binary, args })
      return { stdout: VALID_STDOUT, stderr: '' }
    }

    const result = await diarizeSessionSource(
      {
        sessionsRoot: () => sessionsDir,
        resolveBinary: () => '/mock/speech.exe',
        runCli,
        loadContinuous: async () => fakeContinuous(),
        log: () => undefined
      },
      session.id,
      'desktop',
      'nemotron-3-diarization'
    )

    // CLI 引数
    expect(calls).toHaveLength(1)
    expect(calls[0].binary).toBe('/mock/speech.exe')
    expect(calls[0].args.slice(0, 4)).toEqual([
      'diarize',
      'nemotron-3-diarization',
      '--format',
      'json'
    ])
    const wavPath = calls[0].args[4]
    expect(wavPath).toMatch(/source\.wav$/)

    // 一時ディレクトリ（WAV）は消えている
    expect(fs.existsSync(wavPath)).toBe(false)

    // 結果の保存
    expect(result.id).toBe('dia-001')
    expect(result.status).toBe('completed')
    expect(result.segments).toHaveLength(2)
    const loaded = loadSession(sessionsDir, session.id)
    expect(loaded.diarizations).toHaveLength(1)
    expect(loaded.diarizations?.[0].speakerCount).toBe(2)
    expect(loadSessionDiarization(sessionsDir, session.id, 'dia-001').segments).toHaveLength(2)
  })

  it('2 回目の実行は dia-002 になる（再解析で名前が混ざらない）', async () => {
    const session = makeSession()
    const runCli = async () => ({ stdout: VALID_STDOUT, stderr: '' })
    const deps = {
      sessionsRoot: () => sessionsDir,
      resolveBinary: () => '/mock/speech.exe',
      runCli,
      loadContinuous: async () => fakeContinuous(),
      log: () => undefined
    }
    const first = await diarizeSessionSource(deps, session.id, 'desktop', 'nemotron-3-diarization')
    const second = await diarizeSessionSource(deps, session.id, 'desktop', 'nemotron-3-diarization')
    expect(first.id).toBe('dia-001')
    expect(second.id).toBe('dia-002')
    expect(loadSession(sessionsDir, session.id).diarizations).toHaveLength(2)
  })

  it('CLI が失敗: status=failed の参照が保存され例外になる', async () => {
    const session = makeSession()
    const runCli = async () => {
      throw new Error('speech diarize の実行に失敗しました: exit code 1\nsome stderr')
    }

    await expect(
      diarizeSessionSource(
        {
          sessionsRoot: () => sessionsDir,
          resolveBinary: () => '/mock/speech.exe',
          runCli,
          loadContinuous: async () => fakeContinuous(),
          log: () => undefined
        },
        session.id,
        'desktop',
        'nemotron-3-diarization'
      )
    ).rejects.toThrow()

    const loaded = loadSession(sessionsDir, session.id)
    expect(loaded.diarizations).toHaveLength(1)
    expect(loaded.diarizations?.[0].status).toBe('failed')
    expect(loaded.diarizations?.[0].error).toContain('exit code 1')
  })

  it('CLI 出力が不正でも failed 参照が保存される', async () => {
    const session = makeSession()
    const runCli = async () => ({ stdout: 'not json at all', stderr: '' })

    await expect(
      diarizeSessionSource(
        {
          sessionsRoot: () => sessionsDir,
          resolveBinary: () => '/mock/speech.exe',
          runCli,
          loadContinuous: async () => fakeContinuous(),
          log: () => undefined
        },
        session.id,
        'desktop',
        'nemotron-3-diarization'
      )
    ).rejects.toThrow()

    expect(loadSession(sessionsDir, session.id).diarizations?.[0].status).toBe('failed')
  })

  it('バイナリが見つからない: 分かるエラーで失敗する', async () => {
    const session = makeSession()
    await expect(
      diarizeSessionSource(
        {
          sessionsRoot: () => sessionsDir,
          resolveBinary: () => null,
          runCli: async () => ({ stdout: VALID_STDOUT, stderr: '' }),
          loadContinuous: async () => fakeContinuous(),
          log: () => undefined
        },
        session.id,
        'desktop',
        'nemotron-3-diarization'
      )
    ).rejects.toThrow(/speech\.cpp バイナリが見つかりません/)
  })

  it('チャンクが無いソースは NOT_FOUND で失敗する', async () => {
    const session = createSessionOnDisk(sessionsDir, BASE_META)
    await expect(
      diarizeSessionSource(
        {
          sessionsRoot: () => sessionsDir,
          resolveBinary: () => '/mock/speech.exe',
          runCli: async () => ({ stdout: VALID_STDOUT, stderr: '' }),
          loadContinuous: async () => fakeContinuous(),
          log: () => undefined
        },
        session.id,
        'desktop',
        'nemotron-3-diarization'
      )
    ).rejects.toThrow(/チャンクがありません/)
  })
})

describe('diarizeTimeoutMs', () => {
  it('短い音声は 120 秒', () => {
    expect(diarizeTimeoutMs(0)).toBe(120_000)
    expect(diarizeTimeoutMs(60)).toBe(120_000)
  })

  it('長い音声は音声秒 × 1（120 秒を超える場合）', () => {
    expect(diarizeTimeoutMs(2700)).toBe(2_700_000)
  })
})

describe('TranscriptionQueue との統合', () => {
  it('diarize ジョブが executor に渡り diarizationId が job に反映される', async () => {
    const session = makeSession()
    const updates: TranscriptionJob[] = []
    const queue = new TranscriptionQueue(
      async (job) => {
        if (job.target.type !== 'diarize') {
          throw new Error('unexpected target')
        }
        const result = await diarizeSessionSource(
          {
            sessionsRoot: () => sessionsDir,
            resolveBinary: () => '/mock/speech.exe',
            runCli: async () => ({ stdout: VALID_STDOUT, stderr: '' }),
            loadContinuous: async () => fakeContinuous(),
            log: () => undefined
          },
          job.target.sessionId,
          job.target.sourceId,
          job.model
        )
        return { diarizationId: result.id }
      },
      { makeId: () => 'job-test-1' }
    )
    queue.onUpdate((job) => updates.push({ ...job }))

    queue.enqueue({
      target: { type: 'diarize', sessionId: session.id, sourceId: 'desktop' },
      engine: 'speech.cpp',
      model: 'nemotron-3-diarization'
    })

    // 直列キューの完了を待つ
    await vi.waitFor(() => {
      const job = queue.get('job-test-1')
      expect(job?.status).toBe('completed')
    })

    const job = queue.get('job-test-1')
    expect(job?.diarizationId).toBe('dia-001')
    expect(loadSession(sessionsDir, session.id).diarizations).toHaveLength(1)
  })
})
