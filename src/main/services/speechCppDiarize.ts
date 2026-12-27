/**
 * speechCppDiarize - `speech diarize` CLI による話者分離の実行（main）
 *
 * ASR（serve への HTTP）とは独立した CLI 子プロセスとして実行する。
 * 音声はセッションチャンクから連続 PCM（16kHz モノラル）に復元し、
 * 一時ディレクトリの WAV として CLI に渡す。結果は
 * diarization/dia-NNN.json と session.json の参照に保存する
 * （doc/speaker-diarization-plan.md §3.3）。
 *
 * 失敗時も status='failed' の参照を保存してから例外を投げる
 * （UI で失敗が分かるように）。
 */
import { execFile } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { promisify } from 'util'
import { float32ToWav16 } from '@shared/audioFormat'
import {
  nextDiarizationId,
  parseSpeechDiarizeJson,
  DIARIZATION_VERSION,
  type DiarizationResult
} from '@shared/diarization'
import { AppError } from '../core/errors'
import { loadSession, saveSessionDiarization } from './sessionStore'
import { loadContinuousAudio } from './audioContinuous'
import type { ContinuousAudio } from './audioContinuous'
import { writeLog } from './appLog'

const execFileAsync = promisify(execFile)

/** 連続音声ローダの型（テスト注入用） */
export type LoadContinuousFn = (
  sessionDirPath: string,
  chunks: Array<{ file: string; audioOffsetSeconds: number; durationSeconds: number }>
) => Promise<ContinuousAudio>

export interface DiarizeDeps {
  /** sessions/ のルート（resolveWithinRoot 済みの絶対パス） */
  sessionsRoot: () => string
  /** speech バイナリのパスを返す（null なら未導入） */
  resolveBinary: () => string | null
  /** テストで差し替え（既定は child_process.execFile 相当の Promise 版） */
  runCli?: (binary: string, args: string[]) => Promise<{ stdout: string; stderr: string }>
  loadContinuous?: LoadContinuousFn
  log?: (message: string) => void
}

/**
 * タイムアウト（ms）を音声長から決める
 *
 * DZ-0 実測: CPU で音声長の約 4.6%（45 分が 124 秒）。
 * max(120秒, 音声秒 × 1) はその約 20 倍の余裕（低速マシンを見込む）。
 */
export function diarizeTimeoutMs(audioSeconds: number): number {
  return Math.max(120_000, Math.ceil(audioSeconds * 1000))
}

/** 既定の CLI 実行。非 0 終了・タイムアウトは stderr 末尾を含むエラーにする */
async function defaultRunCli(
  binary: string,
  args: string[],
  timeoutMs: number
): Promise<{ stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(binary, args, {
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
      timeout: timeoutMs
    })
    return { stdout, stderr }
  } catch (error) {
    const err = error as { stderr?: string; message?: string }
    const tail = (err.stderr ?? '')
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0)
      .slice(-20)
      .join('\n')
    throw new Error(
      `speech diarize の実行に失敗しました: ${err.message ?? String(error)}` +
        (tail ? `\n${tail}` : '')
    )
  }
}

/**
 * 1 ソースを話者分離して diarization/dia-NNN.json と session.json の参照を保存する
 *
 * 失敗時も status='failed' の参照を保存し、例外を投げる。
 */
export async function diarizeSessionSource(
  deps: DiarizeDeps,
  sessionId: string,
  sourceId: string,
  model: string
): Promise<DiarizationResult> {
  const log = deps.log ?? writeLog
  const rootDir = deps.sessionsRoot()
  const session = loadSession(rootDir, sessionId)
  const source = session.sources.find((s) => s.id === sourceId)
  if (!source) {
    throw new AppError('NOT_FOUND', `セッション ${sessionId} にソース ${sourceId} がありません`)
  }
  if (source.audio.chunks.length === 0) {
    throw new AppError(
      'NOT_FOUND',
      `セッション ${sessionId} のソース ${sourceId} にチャンクがありません`
    )
  }

  const diarizationId = nextDiarizationId(session)
  const createdAt = new Date().toISOString()
  const base: DiarizationResult = {
    version: DIARIZATION_VERSION,
    id: diarizationId,
    sessionId,
    sourceId,
    model,
    status: 'completed',
    createdAt,
    segments: []
  }

  // 失敗時は status='failed' の参照を残してから投げ直す
  const fail = async (error: unknown): Promise<never> => {
    const message = error instanceof Error ? error.message : String(error)
    const failed: DiarizationResult = { ...base, status: 'failed', error: message }
    try {
      saveSessionDiarization(rootDir, sessionId, failed)
    } catch (saveError) {
      log(`話者分離の失敗参照の保存に失敗: ${sessionId}/${diarizationId}: ${saveError}`)
    }
    throw error
  }

  const binary = deps.resolveBinary()
  if (!binary) {
    return fail(new AppError('NOT_FOUND', 'speech.cpp バイナリが見つかりません'))
  }

  let tmpDir: string | null = null
  try {
    log(`話者分離: ${sessionId}/${sourceId} の連続音声を復元します`)
    const loadContinuous = deps.loadContinuous ?? loadContinuousAudio
    const audio = await loadContinuous(path.join(rootDir, sessionId), source.audio.chunks)
    const audioSeconds = audio.samples.length / audio.sampleRate

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'koenote-dia-'))
    const wavPath = path.join(tmpDir, 'source.wav')
    fs.writeFileSync(wavPath, float32ToWav16(audio.samples, audio.sampleRate))

    const timeoutMs = diarizeTimeoutMs(audioSeconds)
    const runCli =
      deps.runCli ??
      ((bin: string, args: string[]) => defaultRunCli(bin, args, timeoutMs))
    const args = ['diarize', model, '--format', 'json', wavPath]
    log(`話者分離: CLI 実行（音声 ${Math.round(audioSeconds)} 秒、timeout ${timeoutMs}ms）`)
    const { stdout } = await runCli(binary, args)

    // 時刻は WAV 先頭 = セッション開始なのでそのまま使う
    const segments = parseSpeechDiarizeJson(stdout)
    const speakerCount = new Set(segments.map((s) => s.speaker)).size
    log(`話者分離完了: ${sessionId}/${sourceId} ${segments.length} 区間・${speakerCount} 話者`)

    const result: DiarizationResult = { ...base, segments }
    saveSessionDiarization(rootDir, sessionId, result)
    return result
  } catch (error) {
    return fail(error)
  } finally {
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }
}
