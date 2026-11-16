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

/** 既定モデル（spike で検証済みの最速日本語モデル） */
export const DEFAULT_SPEECH_CPP_MODEL = 'parakeet-tdt_ctc-0.6b-ja'
