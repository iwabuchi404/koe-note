import type { TranscriptionLanguage } from '@shared/languages'

/**
 * 録音中の状態型（旧 AdvancedRecordingTabData から移設・改名）
 * タブ機構の廃止に伴い features/tabs から recording feature へ移動した。
 */
export interface RecordingState {
  startTime: Date
  duration: number
  audioLevel: number
  isRecording: boolean

  // 録音設定
  recordingSettings: {
    source: 'microphone' | 'desktop' | 'mix' | 'separate'
    deviceId?: string
    chunkSize: number  // KB単位
    chunkDuration: number // 秒数での設定
    chunkSizeMode: 'bytes' | 'duration' | 'silence' // バイト指定か秒数指定か無音切りか
    format: 'mp3' | 'wav'  // lamejs MP3またはWAV直接書き出し
    /** WAV 出力時のサンプルレート（未指定は 44100） */
    wavSampleRate?: number
  }

  // 文字起こし設定
  transcriptionSettings: {
    enabled: boolean
    serverUrl: string
    language: TranscriptionLanguage
    model: string  // 動的なモデルIDに対応
  }

  // リアルタイムデータ
  chunks: Array<{
    id: number
    /** 生成元ソース（separate 録音で複数トラックを区別する。単一録音は undefined 可） */
    sourceId?: string
    size: number
    timestamp: Date
    blob: Blob
    transcriptionStatus: 'pending' | 'processing' | 'completed' | 'failed'
    transcriptionText?: string
    /** 録音開始からのチャンク開始位置（秒。無音切りの可変長チャンクで正確な時刻を出す用） */
    offsetSeconds?: number
    /** チャンクの実測の長さ（秒。可変長ではチャンクごとに異なる） */
    durationSeconds?: number
  }>

  // 統計情報
  stats: {
    totalChunks: number
    totalDataSize: number
    currentBitrate: number
    processedSamples: number
  }

  // エラー状況
  errors: Array<{
    timestamp: Date
    type: 'recording' | 'transcription' | 'encoding'
    message: string
  }>
}
