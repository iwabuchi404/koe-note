/**
 * IPC のワイヤ契約（Single Source of Truth）
 *
 * - IpcContract: renderer → main の invoke チャンネルごとの引数・戻り値
 * - IpcEvents:   main → renderer の push イベントごとのペイロード
 *
 * main 側は ipc/handle.ts の handle() がこの契約に従ってハンドラを型検査し、
 * preload 側は invoke/subscribe ヘルパが同じ契約で呼び出しを型検査する。
 * チャンネル名のタイポや片側だけのシグネチャ変更はコンパイルエラーになる。
 *
 * 注意: ElectronAPI（types.ts）は「renderer から見える API」、こちらは
 * 「ケーブルの上を流れる形」。preload は Blob→Uint8Array 等の変換を担うため
 * 両者は一致しない部分がある（ファイル先頭のコメント参照）。
 */
import type {
  AppSettings,
  AudioFile,
  ChunkTranscriptionProgress,
  ChunkTranscriptionResult,
  TranscriptionFile,
} from './types'
import type {
  EnqueueTranscriptionJobRequest,
  TranscriptionJob
} from './transcriptionJob'
import type {
  CreateSessionParams,
  Session,
  SessionMeta,
  SessionState,
  SessionTranscriptRef
} from './session'
import type { ConversationSearchResult } from './conversationSearch'
import type { TranscriptResult } from './transcript'
import type { SpeechCppModelInfo, SpeechCppPullProgressEvent } from './speechCpp'

/** ファイル選択ダイアログのフィルタ */
export interface FileFilter {
  name: string
  extensions: string[]
}

/** dialog:selectFile の戻り値 */
export interface SelectedFileResult {
  path: string
  name: string
}

/** speech:getServerStatus の戻り値。pid=-1 は外部サーバーを示す */
export interface SpeechServerStatus {
  isRunning: boolean
  pid?: number
}

/**
 * invoke チャンネル → { req: 引数タプル, res: 戻り値 }
 *
 * バイナリは Uint8Array で表現する（preload が Buffer.from したものを送るが、
 * Buffer は Uint8Array の部分型なので、wire 型は Uint8Array で正しい）。
 */
export interface IpcContract {
  // ---- ダイアログ ----
  'dialog:selectFolder': { req: []; res: string | null }
  'dialog:selectFile': { req: [filters?: FileFilter[]]; res: SelectedFileResult | null }
  'dialog:selectAudioFile': { req: []; res: { name: string; data: Uint8Array } | null }
  'dialog:saveFile': { req: [defaultName?: string, filters?: FileFilter[]]; res: { path: string } | null }

  // ---- ファイル操作 ----
  'file:save': { req: [buffer: Uint8Array, filename: string, subfolder?: string]; res: string }
  'file:read': { req: [filePath: string]; res: Uint8Array }
  'file:getList': { req: [folderPath: string]; res: AudioFile[] }
  'file:delete': { req: [filePath: string]; res: boolean }
  'file:reveal': { req: [filePath: string]; res: boolean }
  'file:loadAudio': { req: [filePath: string, sourceId?: string]; res: string }
  'file:saveText': { req: [filePath: string, content: string]; res: boolean }
  'file:saveToPath': { req: [filePath: string, data: Uint8Array]; res: boolean }
  'file:getWorkingDirectory': { req: []; res: string }

  // ---- 設定 ----
  'settings:load': { req: []; res: AppSettings }
  'settings:save': { req: [settings: AppSettings]; res: void }

  // ---- 文字起こしサーバー ----
  'speech:getServerStatus': { req: []; res: SpeechServerStatus }
  'speech:startServer': { req: []; res: void }
  'speech:stopServer': { req: []; res: void }
  'speech:changeModel': { req: [modelName: string]; res: boolean }

  // ---- 文字起こしファイル ----
  'transcription:load': { req: [transFilePath: string]; res: TranscriptionFile }
  'transcription:exists': { req: [audioFilePath: string]; res: boolean }
  'transcription:getPath': { req: [audioFilePath: string]; res: string }

  // ---- モデル管理 ----
  'models:getModelsPath': { req: []; res: string }
  'models:getInstalledModels': { req: []; res: string[] }
  /** 注意: 実引数はモデルIDではなく削除対象のディレクトリパス */
  'models:removeModel': { req: [modelPath: string]; res: void }
  'models:downloadWhisperModel': { req: [modelId: string]; res: void }
  'models:cancelDownload': { req: [modelId: string]; res: void }

  // ---- speech.cpp モデル管理（Phase 3: `speech` CLI 経由） ----
  /** recognition タスクのモデル一覧（既定タイプ基準の fetch 状態付き） */
  'speechCpp:listModels': { req: []; res: SpeechCppModelInfo[] }
  /** `speech pull NAME`。進捗は speechCpp:pullProgress で push される */
  'speechCpp:pullModel': { req: [model: string]; res: void }
  /** 実行中の pull を中断する（部分ファイルは残り次回再開） */
  'speechCpp:cancelPull': { req: [model: string]; res: void }
  /** `speech rm NAME`（fetch 済みファイルの削除） */
  'speechCpp:removeModel': { req: [model: string]; res: void }

  // ---- セッション（v2 録音保存形式） ----
  'sessions:create': { req: [meta: CreateSessionParams]; res: { id: string } }
  'sessions:appendChunk': { req: [req: SessionAppendChunkRequest]; res: { file: string } }
  'sessions:update': { req: [sessionId: string, patch: SessionUpdateRequest]; res: void }
  'sessions:saveTranscript': { req: [sessionId: string, transcript: TranscriptResult]; res: void }
  'sessions:list': { req: []; res: Session[] }
  'sessions:load': { req: [sessionId: string]; res: Session }
  'sessions:loadTranscript': { req: [sessionId: string, transcriptId: string]; res: TranscriptResult }
  /** セッションをディレクトリごと削除する */
  'sessions:delete': { req: [sessionId: string]; res: void }
  /** F3: セッション音声をチャンクから単一ファイルへ書き出す。戻り値は書き込みバイト数 */
  'sessions:exportAudio': { req: [sessionId: string, sourceId: string | undefined, destPath: string]; res: number }
  /** MT-2: タイトル・メモ・本文の全文検索 */
  'sessions:search': { req: [query: string]; res: ConversationSearchResult[] }

  // ---- ライブ文字起こし（Phase 2: renderer→main→WS/HTTP） ----
  'transcription:connect': {
    req: [
      serverUrl: string,
      language?: string,
      connectionId?: string,
      options?: LiveTranscriptionConnectOptions
    ]
    res: boolean
  }
  'transcription:sendChunk': { req: [chunk: LiveTranscriptionChunkRequest, connectionId?: string]; res: boolean }
  'transcription:disconnect': { req: [connectionId?: string]; res: void }

  // ---- post 文字起こしキュー（Phase 2） ----
  'transcription:enqueueJob': { req: [req: EnqueueTranscriptionJobRequest]; res: TranscriptionJob }
  'transcription:listJobs': { req: []; res: TranscriptionJob[] }
  'transcription:cancelJob': { req: [jobId: string]; res: boolean }

  // ---- ウィンドウ操作 ----
  'window:minimize': { req: []; res: void }
  'window:maximize': { req: []; res: void }
  'window:close': { req: []; res: void }
  'window:isMaximized': { req: []; res: boolean }

  // ---- ログ ----
  'log:write': { req: [message: string]; res: void }
}

/** Whisper サーバー状態変化の通知 */
export interface SpeechServerStatusEvent {
  status: string
  pid?: number
}

/** モデルダウンロード進捗の通知（main が送る実際の形） */
export interface ModelDownloadProgressEvent {
  modelId: string
  percent: number
  message?: string
  bytesDownloaded?: number
  totalBytes?: number
  speed?: number
  eta?: number
  /** ダウンロード後の検証結果。未検証の進捗通知では省略される */
  verified?: boolean
  errors?: string[]
}

/** sessions:appendChunk の引数 */
export interface SessionAppendChunkRequest {
  sessionId: string
  sourceId: string
  /** チャンクのバイナリ（WAV/PCM 等。wire 型は Uint8Array） */
  data: Uint8Array
  audioOffsetSeconds: number
  durationSeconds: number
  recordedAt: string
  /**
   * 録音側が採番したチャンク番号（1 始まり・ソースごと）。
   * 省略時は保存済みチャンク数 + 1 とみなす（旧クライアント互換）。
   */
  chunkNumber?: number
}

/** transcription:connect のエンジン選択（省略時は faster-whisper WS 接続） */
export interface LiveTranscriptionConnectOptions {
  /** 'faster-whisper' | 'speech.cpp'（TRANSCRIPTION_ENGINES） */
  engine?: string
  /** speech.cpp 使用時のモデル名（faster-whisper は接続後の changeModel で切替） */
  model?: string
}

/** transcription:sendChunk の引数（wire 上の data は Uint8Array） */
export interface LiveTranscriptionChunkRequest {
  chunkNumber: number
  data: Uint8Array
  /** 送信時刻（epoch ms）。サーバーが応答にそのまま返す */
  timestamp: number
}

/** sessions:update の patch（明示フィールドのみ更新可能） */
export interface SessionUpdateRequest {
  state?: SessionState
  endedAt?: string
  durationSeconds?: number
  /** transcript 参照の部分更新（status/error のみ） */
  transcriptRef?: { id: string } & Partial<Pick<SessionTranscriptRef, 'status' | 'error'>>
  /** meta の部分更新（title/memo/marks/contextPacks を既存 meta にマージ。他キーは保持） */
  meta?: Partial<Pick<SessionMeta, 'title' | 'memo' | 'marks' | 'contextPacks'>>
}

/** push イベントチャンネル → ペイロード */
export interface IpcEvents {
  'speech:serverStatus': SpeechServerStatusEvent
  'models:downloadProgress': ModelDownloadProgressEvent
  'transcription:connection': { connected: boolean; connectionId: string }
  'transcription:result': ChunkTranscriptionResult
  'transcription:progress': ChunkTranscriptionProgress
  'transcription:error': { message: string; connectionId: string }
  'transcription:jobUpdate': TranscriptionJob
  'speechCpp:pullProgress': SpeechCppPullProgressEvent
}
