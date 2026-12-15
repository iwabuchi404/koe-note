/**
 * speechCpp - speech.cpp エンジンの共有定義（Phase 3）
 *
 * speech.cpp は OpenAI 互換 HTTP サーバー（`speech serve`）として
 * 子プロセスで動かす。入力は WAV のみ（16/24/32-bit PCM または f32、
 * 任意レートでサーバー側が自動リサンプル）。
 * 詳細: doc/research-speechcpp.md
 */

/** 文字起こしエンジン識別子 */
export const TRANSCRIPTION_ENGINES = {
  FASTER_WHISPER: 'faster-whisper',
  SPEECH_CPP: 'speech.cpp'
} as const

export type TranscriptionEngineId =
  (typeof TRANSCRIPTION_ENGINES)[keyof typeof TRANSCRIPTION_ENGINES]

/** 既定の文字起こしエンジン */
export const DEFAULT_TRANSCRIPTION_ENGINE: TranscriptionEngineId = TRANSCRIPTION_ENGINES.SPEECH_CPP

/** エンジンの表示名（設定画面・ステータスバーで共通） */
export const TRANSCRIPTION_ENGINE_LABELS: Record<TranscriptionEngineId, string> = {
  'faster-whisper': 'Kotoba-Whisper',
  'speech.cpp': 'speech.cpp'
}

/** speech.cpp サーバーの既定ポート（127.0.0.1 バインド） */
export const SPEECH_CPP_PORT = 8780

/** UI カタログ用のモデル定義（speech.cpp モデル名 ↔ 表示名） */
export interface SpeechCppModelDef {
  /** `speech serve` / API の model メンバーに渡す名前 */
  id: string
  /** 表示名 */
  label: string
}

/**
 * 初期対応モデル（改修計画§5.2 の P0/P1）。
 * `speech models` の実カタログ連携は Model Registry 導入時に置き換える。
 */
export const SPEECH_CPP_MODELS: readonly SpeechCppModelDef[] = [
  { id: 'parakeet-tdt_ctc-0.6b-ja', label: 'Parakeet 0.6B JA（高速・日本語）' },
  { id: 'qwen3-asr-1.7b', label: 'Qwen3-ASR 1.7B（高精度・多言語）' },
  { id: 'qwen3-asr-0.6b', label: 'Qwen3-ASR 0.6B（軽量・多言語）' },
  { id: 'haas-ja-v1.0', label: 'Haas-ja v1.0（日本語特化）' },
  { id: 'reazonspeech-v2', label: 'ReazonSpeech NeMo v2（日本語）' }
]

/** 既定モデル（軽量・高速・日本語・Apache 2.0） */
export const DEFAULT_SPEECH_CPP_MODEL = 'kanaria-v1.0'

// ---- `speech models --json` の応答（必要分のみ型化） ----

/** カタログ内の1ファイル（量子化タイプごとに1つ） */
export interface SpeechCppCatalogFile {
  /** 量子化タイプ（q8_0 / q6_k / f16 / f32 …） */
  type: string
  /** リポジトリ内のファイル名 */
  file: string
  size: number
  sha256: string
  url: string
  /** ローカルキャッシュ上のパス */
  path: string
  /** fetch 済みか */
  fetched: boolean
  /** 中断中の部分ダウンロードのバイト数（0=なし） */
  partial: number
}

export interface SpeechCppCatalogModel {
  /** `speech pull/rm/serve` に渡す名前（`:TYPE` で量子化指定可） */
  name: string
  repository: string
  revision: string
  /** 'recognition' が ASR。ほか synthesis/detection/diarization 等 */
  task: string
  languages: string[]
  files: SpeechCppCatalogFile[]
}

export interface SpeechCppCatalogJson {
  version: string
  /** モデルキャッシュのルート */
  directory: string
  models: SpeechCppCatalogModel[]
  /** 現行カタログが名指さない古いファイル */
  old: string[]
}

// ---- UI 向け統合ビュー ----

/**
 * モデル管理画面に出す1行分。量子化は「既定タイプ」基準で集約する
 * （`speech pull NAME` は CLI が既定タイプを選んで fetch する）
 */
export interface SpeechCppModelInfo {
  name: string
  /** 表示名。カタログ外モデルは name のまま */
  label: string
  task: string
  languages: string[]
  /** 既定タイプの量子化タグ（例 'q8_0'）。ファイル未定義なら null */
  type: string | null
  /** 既定タイプのファイルサイズ */
  sizeBytes: number
  /** 既定タイプが fetch 済みか */
  fetched: boolean
  /** 中断中の部分ダウンロード（バイト） */
  partialBytes: number
}

/** pull 進捗の push イベント（main → renderer） */
export interface SpeechCppPullProgressEvent {
  model: string
  /** 0-100。解析不能な進捗は -1（不定） */
  percent: number
  message?: string
  bytesDownloaded?: number
  totalBytes?: number
  /** bytes/sec */
  speed?: number
  /** 完了・失敗の最終通知 */
  done?: boolean
  error?: string
  /** ユーザー操作による中断（エラーではない） */
  cancelled?: boolean
}
