/**
 * 開発時のフォールバック用 ElectronAPI モック
 * preload が読み込めなかった場合（window.electronAPI が無い）に使う。
 * ElectronAPI 型を実装しているので、本物の API にメソッドが増減すると
 * ここが型エラーになる（以前は型注釈が無く、main 側と乖離したまま残っていた）。
 */
import type { AppSettings, ElectronAPI } from '@shared/types';
import type { Session } from '@shared/session';
import type { TranscriptResult } from '@shared/transcript';
import {
  findSegmentHits,
  makeSnippet,
  type ConversationSearchHit,
  type ConversationSearchResult
} from '@shared/conversationSearch';

// テスト実行時はログ出力を抑止する（本番・開発時の挙動は変えない）
const mockLog = (...args: unknown[]): void => {
  if (typeof process === 'undefined' || process.env?.NODE_ENV !== 'test') {
    console.log(...args)
  }
}

// モックファイルデータ
const mockFiles = [
  {
    id: 'mock-1',
    filename: 'sample_recording.mp3',
    filepath: '/mock/path/sample_recording.mp3',
    format: 'mp3' as const,
    size: 1024000,
    createdAt: new Date(Date.now() - 24 * 3600 * 1000),
    duration: 1120,
    isAudioFile: true,
    isPairedFile: true,
    hasTranscriptionFile: true,
    transcriptionPath: '/mock/path/sample_recording.trans.txt'
  },
  {
    id: 'mock-2',
    filename: 'memo_20261117.mp3',
    filepath: '/mock/path/memo_20261117.mp3',
    format: 'mp3' as const,
    size: 2048000,
    createdAt: new Date(Date.now() - 6 * 24 * 3600 * 1000),
    duration: 2702,
    isAudioFile: true,
    isPairedFile: true,
    hasTranscriptionFile: true,
    transcriptionPath: '/mock/path/memo_20261117.trans.txt'
  },
  {
    // v2 セッションは sessionList 側で出すため file 側では重複対象外（S10）
    id: 'mock-session-file',
    filename: '20261123_103000_mock',
    filepath: 'sessions/20261123_103000_mock',
    format: 'wav' as const,
    size: 4096000,
    createdAt: new Date(Date.now() - 3 * 3600 * 1000),
    duration: 1100,
    isAudioFile: true,
    isPairedFile: true,
    hasTranscriptionFile: true,
    transcriptionPath: 'sessions/20261123_103000_mock/transcripts/live-001.json',
    isSession: true,
    sessionId: '20261123_103000_mock'
  },
  {
    // ペアでない音声は一覧対象外
    id: 'mock-3',
    filename: 'test_audio.webm',
    filepath: '/mock/path/test_audio.webm',
    format: 'webm' as const,
    size: 2048000,
    createdAt: new Date('2025-07-28T11:00:00Z'),
    duration: 60,
    isAudioFile: true,
    isPairedFile: false,
    hasTranscriptionFile: false
  }
]

const today = new Date()
const todayIso = (h: number, m: number): string =>
  new Date(today.getFullYear(), today.getMonth(), today.getDate(), h, m).toISOString()

const mockSessions: Session[] = [
  {
    version: 2,
    id: `${today.toISOString().slice(0, 10).replace(/-/g, '')}-140000-mock`,
    createdAt: todayIso(14, 0),
    state: 'completed',
    recording: { startedAt: todayIso(14, 0), endedAt: todayIso(14, 32), durationSeconds: 1930 },
    sources: [
      {
        id: 'microphone',
        kind: 'microphone',
        enabled: true,
        audio: {
          dir: 'audio/microphone',
          format: 'mp3',
          encoding: { sampleRate: 44100, channels: 1, bitDepth: 16, mp3BitrateKbps: 128 },
          chunks: []
        }
      },
      {
        id: 'desktop',
        kind: 'desktop',
        enabled: true,
        audio: {
          dir: 'audio/desktop',
          format: 'mp3',
          encoding: { sampleRate: 44100, channels: 1, bitDepth: 16, mp3BitrateKbps: 128 },
          chunks: []
        }
      }
    ],
    transcripts: [
      {
        id: 'tr-mock-mic',
        file: 'transcripts/tr-mock-mic.json',
        mode: 'live',
        engine: 'faster-whisper',
        model: 'small',
        sourceId: 'microphone',
        language: 'ja',
        status: 'completed',
        createdAt: todayIso(14, 0)
      },
      {
        id: 'tr-mock-pc',
        file: 'transcripts/tr-mock-pc.json',
        mode: 'live',
        engine: 'faster-whisper',
        model: 'small',
        sourceId: 'desktop',
        language: 'ja',
        status: 'completed',
        createdAt: todayIso(14, 0)
      }
    ],
    meta: {
      title: '定例ミーティング',
      marks: [
        { id: 'mk1', kind: 'decision', start: 300, end: 312 },
        { id: 'mk2', kind: 'important', start: 24, end: 40 }
      ]
    }
  },
  {
    version: 2,
    id: `${today.toISOString().slice(0, 10).replace(/-/g, '')}-103000-mock`,
    createdAt: todayIso(10, 30),
    state: 'interrupted',
    recording: { startedAt: todayIso(10, 30), endedAt: null, durationSeconds: 1100 },
    sources: [
      {
        id: 'microphone',
        kind: 'microphone',
        enabled: true,
        audio: {
          dir: 'audio/microphone',
          format: 'wav',
          encoding: { sampleRate: 44100, channels: 1, bitDepth: 16, mp3BitrateKbps: 128 },
          chunks: []
        }
      }
    ],
    transcripts: []
  }
]

const seg = (id: string, start: number, end: number, text: string) => ({ id, start, end, text })

const mockTranscripts: Record<string, TranscriptResult> = {
  'tr-mock-mic': {
    version: 1,
    id: 'tr-mock-mic',
    sessionId: 'mock',
    mode: 'live',
    engine: 'faster-whisper',
    model: 'small',
    sourceId: 'microphone',
    language: 'ja',
    status: 'completed',
    createdAt: todayIso(14, 0),
    edited: false,
    segments: [
      seg('s1', 0, 4, '定例始めます。今日は次期リリースの優先度を決めたいと思います。'),
      seg('s2', 14, 22, '前回からの持ち越しはUI刷新と書き出し対応の2件です。'),
      seg('s3', 95, 105, '設定が分散しているという指摘は前々からありますね。'),
      seg('s4', 300, 312, 'UI刷新を先にやりましょう。書き出しは並行でも進められます。')
    ]
  },
  'tr-mock-pc': {
    version: 1,
    id: 'tr-mock-pc',
    sessionId: 'mock',
    mode: 'live',
    engine: 'faster-whisper',
    model: 'small',
    sourceId: 'desktop',
    language: 'ja',
    status: 'completed',
    createdAt: todayIso(14, 0),
    edited: false,
    segments: [
      seg('s1', 5, 13, 'お願いします。まず先週のヒアリング結果から共有します。'),
      seg('s2', 24, 40, '「設定がどこにあるか分からない」「書き出しまでの手順が多い」という声が多かったです。'),
      seg('s3', 106, 120, 'あと、録音と文字起こしが別の画面に分かれているのも分かりにくいと。'),
      seg('s4', 313, 330, '了解です。刷新の方は私が来週見積もりを出します。')
    ]
  }
}

const mockSettings: AppSettings = {
  saveFolder: '/mock/recordings',
  audioQuality: 'high',
  defaultVolume: 1.0,
  defaultInputDevice: 'default',
  mp3Bitrate: 192,
  autoTranscribe: true
}

let savedMockSettings: AppSettings = { ...mockSettings }

export const createMockElectronAPI = (): ElectronAPI => ({
  // ダイアログ
  selectFolder: async () => '/mock/selected/folder',
  
  // ファイル操作
  saveFile: async (buffer: ArrayBuffer, filename: string, subfolder?: string) => {
    mockLog('Mock saveFile:', filename, 'size:', buffer.byteLength)
    return `/mock/path/${subfolder ? subfolder + '/' : ''}${filename}`
  },
  
  getFileList: async (folderPath: string) => {
    mockLog('Mock getFileList:', folderPath)
    return mockFiles
  },
  
  deleteFile: async (filePath: string) => {
    mockLog('Mock deleteFile:', filePath)
    return true
  },

  revealPath: async (filePath: string) => {
    mockLog('Mock revealPath:', filePath)
    return true
  },
  
  loadAudioFile: async (filePath: string, sourceId?: string) => {
    mockLog('Mock loadAudioFile:', filePath, sourceId)
    // データURLを返す（実際のテストでは空のオーディオファイル）
    return 'data:audio/webm;base64,GkXfo0AgQoaBAUL3gQFC8oEEQvOBCEKCQAR3ZWJtQoeBAkKFgQIYU4BnQI0VSalmQCgq17FAAw9CQE2AQAZ3aGFtbXlXQUAGd2hhbW15RIlACECPQAAAAAAAFlSua0AxrkAu14EBY8WBAZyBACK1nEADdW5khkAFVl9WUDglhohAA1ZQOiWETkvOhEHNtsqAAlxDQ0xUREZEBEQEREQEREQEREQEREQEREQEREQEREQEREQEREQEREQEREQEREQEREQEREQEREQEREQEREQEREQEREQEREQEREQEQ=='
  },
  
  
  
  
  readFile: async (filePath: string) => {
    mockLog('Mock readFile:', filePath)
    return Buffer.from('Mock file content')
  },
  
  // 設定
  loadSettings: async () => {
    mockLog('Mock loadSettings')
    return savedMockSettings
  },

  saveSettings: async (settings) => {
    mockLog('Mock saveSettings:', settings)
    savedMockSettings = { ...savedMockSettings, ...settings }
  },
  
  
  // 音声デバイス
  
  // デスクトップキャプチャ
  
  // ウィンドウ操作
  windowMinimize: async () => {
    mockLog('Mock windowMinimize')
  },
  
  windowMaximize: async () => {
    mockLog('Mock windowMaximize')
  },
  
  windowClose: async () => {
    mockLog('Mock windowClose')
  },
  
  windowIsMaximized: async () => {
    mockLog('Mock windowIsMaximized')
    return false
  },
  
  // イベントリスナー
  
  
  // デバッグ
  
  
  // 音声認識（Kotoba-Whisper）
  speechGetServerStatus: async () => {
    mockLog('Mock speechGetServerStatus')
    return { isRunning: true, pid: 12345 }
  },
  
  speechStartServer: async () => {
    mockLog('Mock speechStartServer')
    // 起動できなかった場合は main と同じく例外を投げる契約
  },
  
  speechStopServer: async () => {
    mockLog('Mock speechStopServer')
  },
  
  speechChangeModel: async (modelName: string) => {
    mockLog('Mock speechChangeModel:', modelName)
    return true
  },

  // post 文字起こしキュー
  transcriptionEnqueueJob: async (req) => {
    mockLog('Mock transcriptionEnqueueJob:', req.target)
    return {
      id: 'job-mock-001',
      target: req.target,
      engine: req.engine ?? 'faster-whisper',
      model: req.model ?? 'small',
      language: req.language ?? 'ja',
      status: 'queued' as const,
      createdAt: new Date().toISOString()
    }
  },
  transcriptionListJobs: async () => [],
  transcriptionCancelJob: async () => true,
  onTranscriptionJobUpdate: () => {
    return () => undefined
  },
  
  // 音声認識イベントリスナー
  
  // 文字起こしファイル操作
  
  loadTranscriptionFile: async (transFilePath: string) => {
    mockLog('Mock loadTranscriptionFile:', transFilePath)
    return {
      metadata: {
        audioFile: 'sample.webm',
        model: 'medium',
        transcribedAt: new Date().toISOString(),
        duration: 30,
        segmentCount: 3,
        language: 'ja',
        speakers: [],
        coverage: 95
      },
      segments: [
        { start: 0, end: 5, text: 'こんにちは' },
        { start: 5, end: 10, text: 'テストです' }
      ],
      filePath: transFilePath,
      isModified: false
    }
  },
  
  
  // AI対話記録操作
  
  
  // ファイル関連操作
  checkTranscriptionExists: async (audioFilePath: string) => {
    mockLog('Mock checkTranscriptionExists:', audioFilePath)
    return true
  },
  
  getTranscriptionPath: async (audioFilePath: string) => {
    mockLog('Mock getTranscriptionPath:', audioFilePath)
    return audioFilePath.replace('.webm', '_transcription.txt')
  },

  // モデル管理
  getModelsPath: async () => '/mock/models',
  getInstalledModels: async () => ['small', 'kotoba-whisper-v2.0-faster'],
  downloadWhisperModel: async () => {
    mockLog('Mock downloadWhisperModel')
  },
  cancelModelDownload: async () => {
    mockLog('Mock cancelModelDownload')
  },
  removeModel: async () => {
    mockLog('Mock removeModel')
  },

  // speech.cpp モデル管理
  speechCppListModels: async () => [],
  speechCppPullModel: async () => {},
  speechCppCancelPull: async () => {},
  speechCppRemoveModel: async () => {},
  onSpeechCppPullProgress: () => {
    return () => undefined
  },

  // サーバー状態通知
  onSpeechServerStatus: () => {
    mockLog('Mock onSpeechServerStatus')
    return () => undefined
  },

  onModelDownloadProgress: () => {
    return () => undefined
  },

  // 追加のファイル操作
  selectFile: async () => null,
  saveFileDialog: async () => null,
  saveFileToPath: async (filePath: string, data: Blob | ArrayBuffer) => {
    mockLog('Mock saveFileToPath:', filePath, data)
    return true
  },
  saveTextFile: async (filePath: string, content: string) => {
    mockLog('Mock saveTextFile:', filePath, content)
    return true
  },
  getWorkingDirectory: async () => '/mock/path',

  // セッション（v2 録音保存形式）
  sessionCreate: async (meta) => {
    mockLog('Mock sessionCreate:', meta)
    return { id: '20261115_134200_x4f2' }
  },
  sessionAppendChunk: async (req) => {
    mockLog('Mock sessionAppendChunk:', req.sessionId, req.sourceId)
    return { file: `audio/${req.sourceId}/chunk_000.wav` }
  },
  sessionUpdate: async (sessionId, patch) => {
    mockLog('Mock sessionUpdate:', sessionId, patch)
    // meta のみ擬似マージ（dev プレビューで印・メモが残るようにする）
    const session = mockSessions.find((s) => s.id === sessionId)
    if (session && patch.meta) {
      session.meta = { ...session.meta, ...patch.meta }
    }
  },
  sessionSaveTranscript: async (sessionId, transcript) => {
    mockLog('Mock sessionSaveTranscript:', sessionId, transcript.id)
  },
  sessionList: async () => mockSessions,
  sessionLoad: async (sessionId) => {
    const session = mockSessions.find((s) => s.id === sessionId)
    if (!session) throw new Error(`セッションが見つかりません: ${sessionId}`)
    return session
  },
  sessionLoadTranscript: async (sessionId, transcriptId) => {
    const t = mockTranscripts[transcriptId]
    if (!t) throw new Error(`transcript が見つかりません: ${sessionId}/${transcriptId}`)
    return t
  },
  sessionDelete: async (sessionId) => {
    const i = mockSessions.findIndex((s) => s.id === sessionId)
    if (i >= 0) mockSessions.splice(i, 1)
  },
  sessionExportAudio: async (sessionId, sourceId, destPath) => {
    mockLog('Mock sessionExportAudio:', sessionId, sourceId, destPath)
    return 0
  },
  searchConversations: async (query) => {
    const q = query.trim()
    if (q.length === 0) return []
    const results: ConversationSearchResult[] = []
    for (const session of mockSessions) {
      const hits: ConversationSearchHit[] = []
      const titleSnippet = session.meta?.title ? makeSnippet(session.meta.title, q) : null
      if (titleSnippet) hits.push({ where: 'title', snippet: titleSnippet })
      const memoSnippet = session.meta?.memo ? makeSnippet(session.meta.memo, q) : null
      if (memoSnippet) hits.push({ where: 'memo', snippet: memoSnippet })
      for (const ref of session.transcripts) {
        const transcript = mockTranscripts[ref.id]
        if (transcript) hits.push(...findSegmentHits(q, transcript.segments, ref.id, ref.sourceId))
      }
      if (hits.length > 0) results.push({ kind: 'session', key: session.id, hits })
    }
    return results
  },

  // ライブ文字起こし
  transcriptionConnect: async () => true,
  transcriptionSendChunk: async () => true,
  transcriptionDisconnect: async () => {
    mockLog('Mock transcriptionDisconnect')
  },
  onTranscriptionConnection: () => {
    return () => undefined
  },
  onTranscriptionResult: () => {
    return () => undefined
  },
  onTranscriptionProgress: () => {
    return () => undefined
  },
  onTranscriptionError: () => {
    return () => undefined
  },

  // ログ（モックでは標準出力へ）
  logWrite: async (message: string) => {
    mockLog('[mock log]', message)
  }
  
  
  // チャンク分割文字起こし
  
  
  
  
  
  // 録音中ファイルの処理
})

// グローバルにモックAPIを設定
export const setupMockElectronAPI = () => {
  if (!window.electronAPI) {
    mockLog('Setting up mock Electron API for browser environment')
    ;(window as any).electronAPI = createMockElectronAPI()
  }
}
