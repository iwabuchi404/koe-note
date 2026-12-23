/**
 * SpeechCppLiveEngine - speech.cpp を使ったライブ文字起こしエンジン
 *
 * LiveTranscriptionEngine（faster-whisper WS）と同じ面（connect /
 * sendChunk / disconnect + callbacks）を持ち、transcription:* IPC から
 * エンジン選択で差し替えられる。
 *
 * speech.cpp は WS を持たないため、録音側が作る mp3 チャンクを
 * 16kHz WAV に変換して `POST /v1/audio/transcriptions` に逐次送る
 * （3秒チャンクの往復は実測 ~200ms でライブに十分間に合う。
 * doc/research-speechcpp.md §3/§5.6 参照）。
 * セグメント時刻はチャンク相対（faster-whisper と同じ意味論）。
 */
import type {
  ChunkTranscriptionProgress,
  ChunkTranscriptionResult,
  TranscriptionResult
} from '@shared/types'

/** ライブ文字起こしエンジンへ渡すコールバック群 */
export interface LiveTranscriptionCallbacks {
  onConnectionChange: (connected: boolean) => void
  onChunkResult: (result: ChunkTranscriptionResult) => void
  onChunkProgress: (progress: ChunkTranscriptionProgress) => void
  onError: (message: string) => void
}
import type { LiveTranscriptionChunkRequest } from '@shared/ipcContract'
import type { SpeechCppServerService } from './speechCppServer'
import { mp3ToWav16k } from './audioConvert'
import { postWavToServer } from './engines/speechCppPost'
import { enqueueSpeechCppRequest } from './speechCppRuntime'
import { writeLog } from './appLog'

const MAX_CHUNK_BYTES = 5 * 1024 * 1024

export interface SpeechCppLiveEngineOptions {
  model: string
  language?: string
  callbacks: LiveTranscriptionCallbacks
  /** 共有サーバー（ensureRunning/getBaseUrl）。テストでは偽装する */
  server?: Pick<SpeechCppServerService, 'ensureRunning' | 'getBaseUrl'>
  /** mp3 → 16kHz WAV 変換（テスト注入用） */
  convertToWav?: (data: Uint8Array) => Promise<Buffer>
  /** WAV の POST（テスト注入用） */
  postWav?: typeof postWavToServer
  log?: (message: string) => void
}

export class SpeechCppLiveEngine {
  private isConnected = false
  private readonly model: string
  private readonly language: string
  private readonly callbacks: LiveTranscriptionCallbacks
  private readonly server?: Pick<SpeechCppServerService, 'ensureRunning' | 'getBaseUrl'>
  private readonly convertToWav: (data: Uint8Array) => Promise<Buffer>
  private readonly postWav: typeof postWavToServer
  private readonly log: (message: string) => void

  constructor(options: SpeechCppLiveEngineOptions) {
    this.model = options.model
    this.language = options.language ?? 'ja'
    this.callbacks = options.callbacks
    this.server = options.server
    this.convertToWav = options.convertToWav ?? mp3ToWav16k
    this.postWav = options.postWav ?? postWavToServer
    this.log = options.log ?? writeLog
  }

  /**
   * speech.cpp は接続という概念を持たないため、
   * 「サーバーが指定モデルで使える状態」= 接続済みとする。
   * 初回はモデル fetch を含み得るため待機は長め（ensureRunning 側の上限に従う）。
   */
  async connect(): Promise<boolean> {
    if (!this.server) {
      this.callbacks.onError('speech.cpp サーバーが初期化されていません')
      this.callbacks.onConnectionChange(false)
      return false
    }
    try {
      await this.server.ensureRunning(this.model)
      this.isConnected = true
      this.callbacks.onConnectionChange(true)
      this.log(`ライブ文字起こし(speech.cpp) 準備完了 model=${this.model}`)
      return true
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.log(`ライブ文字起こし(speech.cpp) 準備失敗: ${message}`)
      this.callbacks.onError(message)
      this.callbacks.onConnectionChange(false)
      return false
    }
  }

  /**
   * mp3 チャンクを WAV に変換して POST キューへ積む
   *
   * 戻り値は「キューに積めたか」（WS 版と同じ契約）。
   * 結果は非同期で onChunkResult / onChunkProgress(failed) に返る。
   */
  sendChunk(req: LiveTranscriptionChunkRequest): boolean {
    if (!this.isConnected) {
      this.callbacks.onError('サーバーに接続されていません')
      return false
    }
    if (req.data.length > MAX_CHUNK_BYTES) {
      this.callbacks.onError('チャンクサイズが大きすぎます')
      return false
    }

    this.callbacks.onChunkProgress({
      chunkNumber: req.chunkNumber,
      status: 'processing'
    })

    // serve は1リクエストずつしか捌けない → post ジョブと共通の直列キュー
    void enqueueSpeechCppRequest(() => this.transcribeChunk(req))
    return true
  }

  private async transcribeChunk(req: LiveTranscriptionChunkRequest): Promise<void> {
    try {
      const wav = await this.convertToWav(req.data)
      const baseUrl = this.server?.getBaseUrl()
      if (!baseUrl) {
        throw new Error('speech.cpp サーバーの接続先が取得できません')
      }
      const result: TranscriptionResult = await this.postWav({
        baseUrl,
        wav,
        uploadName: `chunk-${req.chunkNumber}.wav`,
        language: this.language,
        label: `chunk#${req.chunkNumber}`
      })

      const chunkResult: ChunkTranscriptionResult = {
        chunkNumber: req.chunkNumber,
        text: result.segments.map((s) => s.text).join(' ').trim(),
        segments: result.segments,
        timestamp: req.timestamp
      }
      this.callbacks.onChunkResult(chunkResult)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.log(`ライブ文字起こし(speech.cpp) chunk#${req.chunkNumber} 失敗: ${message}`)
      this.callbacks.onChunkProgress({
        chunkNumber: req.chunkNumber,
        status: 'failed',
        message
      })
    }
  }

  /** 切断（意図的切断。serve プロセス自体は post ジョブと共有のため止めない） */
  disconnect(): void {
    this.isConnected = false
    this.callbacks.onConnectionChange(false)
    this.log('ライブ文字起こし(speech.cpp) 切断')
  }

  get connected(): boolean {
    return this.isConnected
  }
}
