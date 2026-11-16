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
 *   - WAV のみ（mp3 は 400 で拒否 → ここで弾く）
 *   - 25MB/リクエスト（v2 のチャンクは 3s 単位なので実害なし）
 *   - タイムスタンプは入力ファイル相対 → 呼び出し側が offset を足す
 */
import fs from 'fs'
import path from 'path'
import type { TranscriptionResult, TranscriptionSegment } from '@shared/types'
import { SPEECH_CPP_PORT } from '@shared/speechCpp'
import { AppError } from '../../core/errors'
import { writeLog } from '../appLog'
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
  server: Pick<SpeechCppServerService, 'ensureRunning'>
  /** 既定 http://127.0.0.1:8780 */
  baseUrl?: string
  /** テスト注入用 */
  fetchFn?: typeof fetch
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
  const baseUrl = deps.baseUrl ?? `http://127.0.0.1:${SPEECH_CPP_PORT}`
  const fetchFn = deps.fetchFn ?? fetch
  const log = deps.log ?? writeLog

  return (model: string) => async (filePath: string, language: string) => {
    // speech.cpp は WAV のみ受け付ける（mp3 は 400 invalid_request_error）
    if (!/\.wav$/i.test(filePath)) {
      throw new AppError(
        'INVALID_ARGUMENT',
        `speech.cpp は WAV 入力のみ対応しています（${path.basename(filePath)}）。` +
          'mp3 セッションへの適用はデコード対応後に有効になります'
      )
    }
    if (!fs.existsSync(filePath)) {
      throw new AppError('NOT_FOUND', `音声ファイルが見つかりません: ${filePath}`)
    }

    await deps.server.ensureRunning(model)

    const audio = fs.readFileSync(filePath)
    const form = new FormData()
    form.append('file', new Blob([audio], { type: 'audio/wav' }), path.basename(filePath))
    form.append('model', model)
    form.append('response_format', 'verbose_json')
    if (language && language !== 'auto') {
      form.append('language', language)
    }

    const startedAt = Date.now()
    let res: Response
    try {
      res = await fetchFn(`${baseUrl}/v1/audio/transcriptions`, {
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
    const segments: TranscriptionSegment[] = (json.segments ?? []).map((s) => ({
      start: s.start,
      end: s.end,
      text: s.text,
      ...(s.words ? { words: s.words.map((w) => ({ start: w.start, end: w.end, word: w.word })) } : {})
    }))

    log(
      `speech.cpp: ${path.basename(filePath)} → ${segments.length}セグメント` +
        `（${((Date.now() - startedAt) / 1000).toFixed(1)}秒）`
    )

    return {
      language: json.language ?? language,
      duration: json.duration ?? 0,
      segments,
      created_at: Date.now(),
      segment_count: segments.length
    }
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
