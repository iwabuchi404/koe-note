/**
 * speechCppPost - speech.cpp の post 文字起こしアダプタ
 *
 * `POST /v1/audio/transcriptions`（OpenAI 互換）に WAV ファイルを
 * multipart で送り、verbose_json の応答を既存の TranscriptionResult
 * 型に写像する。whisperCall（faster-whisper）と同じ
 * `TranscribeFileFn` の面を持つため、post executor はエンジンを
 * 意識せず差し替えられる。
 *
 * 制約（spike 実測）:
 *   - WAV のみ（mp3 は 400 で拒否 → main 側で 16kHz WAV に変換してから送る）
 *   - 25MB/リクエスト（v2 のチャンクは 3s 単位なので実害なし）
 *   - タイムスタンプは入力ファイル相対 → 呼び出し側が offset を足す
 */
import fs from 'fs'
import path from 'path'
import type { TranscriptionResult, TranscriptionSegment } from '@shared/types'
import { AppError } from '../../core/errors'
import { writeLog } from '../appLog'
import { mp3FileToWav16k } from '../audioConvert'
import type { SpeechCppServerService } from '../speechCppServer'

/** verbose_json 応答（OpenAI 互換） */
interface SpeechCppVerboseResponse {
  task?: string
  duration?: number
  text?: string
  language?: string
  segments?: Array<{
    id?: number
    start: number
    end: number
    text: string
    words?: Array<{ word: string; start: number; end: number }>
  }>
}

/** OpenAI 形式のエラー応答 */
interface SpeechCppErrorResponse {
  error?: { message?: string; type?: string; code?: string }
}

export interface SpeechCppTranscriberDeps {
  /** `speech serve` プロセス管理。モデルは transcribeFile 呼出時に ensure */
  server: Pick<SpeechCppServerService, 'ensureRunning' | 'getBaseUrl'>
  /** POST 先の固定 URL（テスト用。未指定時は server.getBaseUrl()） */
  baseUrl?: string
  /** テスト注入用 */
  fetchFn?: typeof fetch
  /** mp3 → 16kHz WAV 変換（テスト注入用。既定は mpg123-decoder） */
  convertToWav?: (filePath: string) => Promise<Buffer>
  log?: (message: string) => void
}

/** 1リクエストのタイムアウト（faster-whisper と同じ 120 秒） */
const REQUEST_TIMEOUT_MS = 120_000

/**
 * speech.cpp 用の TranscribeFileFn を組み立てる
 *
 * 返り値は「モデル名 → (filePath, language) → TranscriptionResult」。
 * モデルがサーバーの稼働モデルと違えば ensureRunning 側で再起動される。
 */
export function createSpeechCppTranscriber(
  deps: SpeechCppTranscriberDeps
): (model: string) => (filePath: string, language: string) => Promise<TranscriptionResult> {
  const fetchFn = deps.fetchFn ?? fetch
  const log = deps.log ?? writeLog

  return (model: string) => async (filePath: string, language: string) => {
    if (!fs.existsSync(filePath)) {
      throw new AppError('NOT_FOUND', `音声ファイルが見つかりません: ${filePath}`)
    }

    // speech.cpp は WAV のみ受け付ける。mp3 は 16kHz WAV に変換してから送る
    let audio: Buffer
    let uploadName = path.basename(filePath)
    if (/\.wav$/i.test(filePath)) {
      audio = fs.readFileSync(filePath)
    } else {
      try {
        audio = await (deps.convertToWav ?? mp3FileToWav16k)(filePath)
        uploadName = path.basename(filePath).replace(/\.[^.]+$/, '') + '.wav'
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        throw new AppError(
          'INVALID_ARGUMENT',
          `音声の WAV 変換に失敗しました（${path.basename(filePath)}: ${message}）`
        )
      }
    }

    await deps.server.ensureRunning(model)

    // サーバーは --port 0 で動的ポート起動するため、POST 先は起動後に取る
    const baseUrl = deps.baseUrl ?? deps.server.getBaseUrl()
    if (!baseUrl) {
      throw new AppError(
        'SERVER_UNAVAILABLE',
        'speech.cpp サーバーの接続先が取得できません（起動直後に停止した可能性）'
      )
    }

    const result = await postWavToServer({
      fetchFn,
      baseUrl,
      wav: audio,
      uploadName,
      language,
      label: path.basename(filePath),
      log
    })

    return result
  }
}

export interface PostWavOptions {
  baseUrl: string
  wav: Buffer
  uploadName: string
  language: string
  /** ログに出す対象名（ファイル名や chunk#N 等） */
  label: string
  fetchFn?: typeof fetch
  log?: (message: string) => void
}

/**
 * WAV バッファを `POST /v1/audio/transcriptions` に送り、
 * verbose_json 応答を TranscriptionResult に写像する。
 *
 * post（ファイル）とライブ（チャンク）の共通経路。
 * セグメント時刻は入力 WAV 相対（呼び出し側が offset を足す）。
 */
export async function postWavToServer(options: PostWavOptions): Promise<TranscriptionResult> {
  const fetchFn = options.fetchFn ?? fetch
  const log = options.log ?? writeLog

  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(options.wav)], { type: 'audio/wav' }), options.uploadName)
  // model フィールドは送らない: serve は recognition 1モデルのみで、
  // サーバー側の内部モデル名はカタログ名と異なり得る
  // （例: qwen3-asr-0.6b → Qwen3-ASR-0.6B）。省略すれば serve 中の
  // recognition モデルが使われる
  form.append('response_format', 'verbose_json')
  if (options.language && options.language !== 'auto') {
    form.append('language', options.language)
  }

  const startedAt = Date.now()
  let res: Response
  try {
    res = await fetchFn(`${options.baseUrl}/v1/audio/transcriptions`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (message.includes('ECONNREFUSED') || message.includes('fetch failed')) {
      throw new AppError(
        'SERVER_UNAVAILABLE',
        'speech.cpp サーバーに接続できません（起動に失敗したか停止しました）'
      )
    }
    throw new AppError('UNKNOWN', `speech.cpp との通信に失敗しました: ${message}`)
  }

  if (!res.ok) {
    throw mapHttpError(res.status, await safeJson(res))
  }

  const json = (await res.json()) as SpeechCppVerboseResponse
  let segments: TranscriptionSegment[] = (json.segments ?? []).map((s) => ({
    start: s.start,
    end: s.end,
    text: s.text,
    ...(s.words ? { words: s.words.map((w) => ({ start: w.start, end: w.end, word: w.word })) } : {})
  }))
  // qwen3-asr 系は verbose_json でも segments を返さず text のみ。
  // その場合は duration 全体を1セグメントとして採用する
  if (segments.length === 0 && typeof json.text === 'string' && json.text.length > 0) {
    segments = [{ start: 0, end: json.duration ?? 0, text: json.text }]
  }

  log(
    `speech.cpp: ${options.label} → ${segments.length}セグメント` +
      `（${((Date.now() - startedAt) / 1000).toFixed(1)}秒）`
  )

  return {
    language: json.language ?? options.language,
    duration: json.duration ?? 0,
    segments,
    created_at: Date.now(),
    segment_count: segments.length
  }
}

async function safeJson(res: Response): Promise<SpeechCppErrorResponse> {
  try {
    return (await res.json()) as SpeechCppErrorResponse
  } catch {
    return {}
  }
}

/** OpenAI 形式のエラー応答を AppError に写像する */
function mapHttpError(status: number, body: SpeechCppErrorResponse): AppError {
  const code = body.error?.code ?? ''
  const detail = body.error?.message ?? `HTTP ${status}`
  if (code === 'model_not_found') {
    return new AppError('UNKNOWN_MODEL', `speech.cpp: モデルが見つかりません（${detail}）`)
  }
  if (status === 413) {
    return new AppError('INVALID_ARGUMENT', `speech.cpp: ファイルが大きすぎます（25MB 上限。${detail}）`)
  }
  return new AppError('UNKNOWN', `speech.cpp: ${detail}`)
}
