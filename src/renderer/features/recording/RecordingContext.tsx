/**
 * RecordingContext - グローバル録音状態管理
 * タブ切り替え時も録音状態を維持する
 */

import React, { createContext, useContext, useRef, useState, useCallback, useEffect } from 'react'
import { AudioWorkletRecordingService, AudioSourceConfig, ChunkReadyEvent, RecordingStats } from './services/AudioWorkletRecordingService'
import type {
  AudioFile,
  ChunkTranscriptionResult,
  ChunkTranscriptionProgress
} from '@shared/types'
import { RecordingSession } from './usecases/RecordingSession'
import { IpcSessionStore } from './services/IpcSessionStore'
import { DEFAULT_ENCODING, DEFAULT_WAV_SAMPLE_RATE, chunkBytesForDuration, mergeWavParts } from '@shared/audioFormat'
import type { SessionSourceKind } from '@shared/session'
import { presentChunkNumbers, isPermanentSaveError } from '@shared/session'
import {
  retryDelayMs,
  shouldContinueAutoRetry,
  MAX_AUTO_RETRY_ATTEMPTS,
  type SaveHealth
} from './services/saveRetryPolicy'
import { missingLiveChunkNumbers } from '@shared/transcript'
import { enqueueSessionFill } from '@renderer/features/transcription/services/PostTranscriptionClient'
import { normalizeTranscriptionLanguage, type TranscriptionLanguage } from '@shared/languages'
import { RecordingState } from './types'
import { canTransition, type RecordingPhase, canStartRecording, canRequestStop } from './services/recordingLifecycle'
import { LoggerFactory, LogCategories } from '@renderer/shared/utils/LoggerFactory'

const logger = LoggerFactory.getLogger(LogCategories.SERVICE_RECORDING)

// 1a-2: 保存障害対策の定数。
// 保持上限はメモリ保護が目的: mp3(約48KB/3sチャンク)では件数上限が先に効き
// 約15分・14MB、wav(約265KB/3s)ではバイト上限が先に効く。どちらも
// 一時障害の回復待ちとして十分で、Electron アプリの許容メモリ内に収まる。
// drain 待ちの上限は、利用者の停止操作を無限待ちにしないための値
const RETENTION_BYTES_LIMIT = 64 * 1024 * 1024
const RETENTION_COUNT_LIMIT = 300
const DRAIN_WAIT_MS = 30000

/** 録音開始失敗の種類（バナーの追加アクションを決める） */
export type StartErrorKind = 'micPermission'

/** OS のプライバシー設定でマイクが許可されていない */
class MicrophonePermissionError extends Error {
  constructor() {
    super('マイクの使用が許可されていません。OS の設定で KoeNote のマイクをオンにしてください。')
    this.name = 'MicrophonePermissionError'
  }
}

/**
 * 停止直前の端数チャンクは文字起こしに送られず live transcript から
 * 欠落する。確定したセッションの各 live transcript を調べ、未カバーの
 * チャンクがあれば録音時の言語/モデル/エンジンで fill ジョブを投入する
 */
const enqueueMissingLiveChunkFill = async (
  sessionId: string,
  settings: AdvancedRecordingConfig['transcriptionSettings']
): Promise<void> => {
  const session = await window.electronAPI.sessionLoad(sessionId)
  const engine = settings.engine ?? 'speech.cpp'
  for (const ref of session.transcripts) {
    if (ref.mode !== 'live') continue
    const source = session.sources.find((s) => s.id === ref.sourceId && s.enabled)
    if (!source) continue
    const transcript = await window.electronAPI
      .sessionLoadTranscript(session.id, ref.id)
      .catch(() => null)
    if (!transcript) continue
    const missing = missingLiveChunkNumbers(
      presentChunkNumbers(source.audio.chunks),
      transcript.segments
    )
    if (missing.length === 0) continue
    await enqueueSessionFill(session.id, source.id, ref.id, settings.language, settings.model, engine)
    logger.info(`末尾チャンクの自動補完を投入 [${source.id}] ${missing.length}件`, { sessionId })
  }
}

export interface AdvancedRecordingConfig {
  recordingSettings: {
    /**
     * 録音ソース。
     * 'separate' はマイクとデスクトップ音声を別トラックとして録音する
     * （v2 セッションの sources[] に2件。両トラックを個別にライブ文字起こしする）
     */
    source: 'microphone' | 'desktop' | 'mix' | 'separate'
    deviceId?: string
    chunkSize: number
    chunkDuration: number
    chunkSizeMode: 'bytes' | 'duration' | 'silence'
    format: 'mp3' | 'wav'
    /** WAV 出力時のサンプルレート（未指定は 44100） */
    wavSampleRate?: number
  }
  transcriptionSettings: {
    enabled: boolean
    serverUrl: string
    language: TranscriptionLanguage
    model: string  // 動的なモデルIDに対応
    /** 文字起こしエンジン（speech.cpp） */
    engine?: string
  }
}

/** transcript 保存の失敗エントリ（修正5）。対象セッションと音源を識別する */
export interface TranscriptSaveFailure {
  sessionId: string
  /** 保存に失敗した音源。回復が確認された音源から順に外れる */
  sourceIds: string[]
  sinceMs: number
}

interface RecordingContextType {
  // 状態
  recordingData: RecordingState
  isRecording: boolean
  /** 録音ライフサイクルの状態（1b-1。isRecording/isStarting はここから導かれる） */
  phase: RecordingPhase
  /** 削除保護されている使用中セッションの ID（1b-2。idle では null） */
  protectedSessionId: string | null
  /** 開始処理中（デバイス取得・エンジン接続待ち）。録音開始まで数秒かかる */
  isStarting: boolean
  /** 音声保存の健全性（A8。状態の意味は saveRetryPolicy を参照） */
  saveHealth: 'ok' | 'retrying' | 'manualRetrying' | 'actionRequired'
  /** transcript 保存の失敗（修正5）。音声保存とは独立して管理し、
   * 録音停止後も消えない。再文字起こしの完了で該当音源が解除される */
  transcriptSaveFailures: TranscriptSaveFailure[]
  /** 未保存チャンク・transcript の件数（利用者が残量を判断できるように） */
  pendingSaveCount: number
  /** 未保存チャンクの保持バイト数 */
  pendingSaveBytes: number
  /** 保存が回復した時刻（回復確認の表示用。非 ok では null） */
  saveRecoveredAtMs: number | null
  /** 手動再試行。自動再試行の上限到達後や恒久ブロック後の回復操作 */
  retrySave: () => void
  /** 未保存データの明示的な破棄。失われる範囲は未保存チャンクのみ */
  discardUnsavedRecording: () => Promise<void>
  /** 直近の開始失敗メッセージ（非録音時にエラーバナーで表示する） */
  startError: string | null
  /** 開始失敗の種類。micPermission のときバナーに「マイクの設定を開く」を出す */
  startErrorKind: StartErrorKind | null
  clearStartError: () => void
  /** 現在録音中のファイル情報（ライブラリの「録音中」表示用） */
  recordingFile: AudioFile | null
  
  // アクション
  /** 成功時は v2 セッション ID（セッション作成に失敗した場合でも録音自体は続くため null になりうる） */
  startRecording: (config: AdvancedRecordingConfig) => Promise<string | null>
  stopRecording: () => Promise<Blob | null>
  updateConfig: (newConfig: Partial<AdvancedRecordingConfig>) => void
  
  // ヘルパー
  getChunkById: (id: number) => RecordingState['chunks'][0] | undefined
  getTotalDuration: () => number
  getTotalDataSize: () => number
  getChunksCount: () => number
  getErrorsCount: () => number
  getTranscriptionCount: () => number
  hasTranscriptionData: () => boolean
  
  // ダウンロード機能
  downloadChunk: (chunkId: number) => void
  downloadAllChunks: () => Promise<void>
}

const RecordingContext = createContext<RecordingContextType | null>(null)

export const RecordingProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // 録音中ファイル情報（AppContext から移管。ライブラリ側が参照する）
  const [recordingFile, setRecordingFile] = useState<AudioFile | null>(null)
  // 現在の設定を保持
  const currentConfigRef = useRef<AdvancedRecordingConfig>({
    recordingSettings: {
      source: 'microphone',
      deviceId: undefined,
      chunkSize: 64,
      chunkDuration: 3.0,
      chunkSizeMode: 'duration',
      format: 'mp3'
    },
    transcriptionSettings: {
      enabled: true,
      serverUrl: 'ws://localhost:8770',
      language: 'ja',
      model: 'small'
    }
  })

  // 録音データ状態（グローバル）
  const [recordingData, setRecordingData] = useState<RecordingState>({
    startTime: new Date(),
    duration: 0,
    audioLevel: 0,
    isRecording: false,
    recordingSettings: currentConfigRef.current.recordingSettings,
    transcriptionSettings: currentConfigRef.current.transcriptionSettings,
    chunks: [],
    stats: {
      totalChunks: 0,
      totalDataSize: 0,
      currentBitrate: 0,
      processedSamples: 0
    },
    errors: []
  })

  // サービス参照（グローバル）。separate 録音ではソースごとに1本ずつ持つ
  const audioWorkletServicesRef = useRef<Map<string, AudioWorkletRecordingService>>(new Map())
  const statsBySourceRef = useRef<Map<string, RecordingStats>>(new Map())
  // SD-3: ソース別のチャンク累積オフセット（秒。可変長チャンクの実測位置）
  const chunkOffsetsBySourceRef = useRef<Map<string, number>>(new Map())
  // 「両方」録音のソース間キャプチャ開始ずれ（秒）。共有タイムライン補正用
  const chunkSkewBySourceRef = useRef<Map<string, number>>(new Map())
  const recordingStartTimeRef = useRef<number>(0)
  const baseFileNameRef = useRef<string>('')
  const [isStarting, setIsStarting] = useState(false)
  // 録音ライフサイクルの状態（1b-1）。正本はこの phase で、
  // isRecording/isStarting や開始・停止の可否はここから導く。
  // state と ref の分裂を防ぐため、更新は必ず setPhase を通す（A3/A5）
  const [phase, setPhaseState] = useState<RecordingPhase>('idle')
  const phaseRef = useRef<RecordingPhase>('idle')
  // main 側で削除保護されているセッションの ID（1b-2）。
  // ライフサイクルが idle に戻るときに保護も解除されるため連動してクリアする
  const [protectedSessionId, setProtectedSessionId] = useState<string | null>(null)
  const [startError, setStartError] = useState<string | null>(null)
  const [startErrorKind, setStartErrorKind] = useState<StartErrorKind | null>(null)
  // phase の唯一の更新経路。ref を先に更新してから state に反映し、
  // React の再描画前に発生する連続操作も ref 側で正しく判定できるようにする。
  // 不正な遷移は bookkeeping の誤りなのでログに残すが、録音保護そのものは
  // 既存の Promise 共有・世代管理が担っているため遷移自体は適用する
  const setPhase = useCallback((next: RecordingPhase) => {
    const prev = phaseRef.current
    if (prev === next) {
      return
    }
    if (!canTransition(prev, next)) {
      // 不正な遷移は適用しない。ログに残すだけで進めると
      // 状態機械の保証が崩れ、後続の操作可否判定が狂う
      logger.error(`不正な録音状態遷移: ${prev} -> ${next}（拒否）`)
      return
    }
    phaseRef.current = next
    setPhaseState(next)
    setIsStarting(next === 'starting')
    setRecordingData((prevData) => ({ ...prevData, isRecording: next === 'recording' }))
    if (next === 'idle') {
      setProtectedSessionId(null)
    }
  }, [])

  const clearStartError = useCallback(() => {
    setStartError(null)
    setStartErrorKind(null)
  }, [])

  // 停止が要求されているか（stopping/finalizing へ進んでいるか）。
  // 関数経由の読み出しにすることで、await をまたぐ TS の型 narrowing に
  // 左右されず最新の位相を参照できる
  const isStopRequestedPhase = (): boolean =>
    phaseRef.current === 'stopping' || phaseRef.current === 'finalizing'
  // v2 セッション永続化
  const recordingSessionRef = useRef<RecordingSession | null>(null)
  // セッション作成前に到着したチャンク・文字起こし結果の保持キュー。
  // セッションは全ソース起動後に作られるため、起動中に生成された分は
  // ここに保持し、作成後に順番どおり保存する（開始失敗時は破棄する）
  const pendingSessionChunksRef = useRef<Array<{
    sourceId: string
    chunkNumber: number
    blob: Blob
    recordedAt: string
    durationSeconds?: number
  }>>([])
  const pendingSessionTranscriptionsRef = useRef<Array<{
    sourceId: string
    chunkNumber: number
    text: string
  }>>([])
  const sessionPumpRunningRef = useRef(false)
  const sessionPumpPromiseRef = useRef<Promise<void>>(Promise.resolve())
  // ---- 1a-2: 保存障害対策 ----
  // 未保存チャンクの保持バイト数（メモリ上限の管理用。push/shift で増減する）
  const pendingChunkBytesRef = useRef(0)
  // 先頭チャンクの連続失敗回数（バックオフ用。成功で 0 に戻る）
  const chunkRetryCountRef = useRef(0)
  // 失敗の初回だけエラー記録するためのフラグ（再試行ごとにエラーを増やさない）
  const chunkFailureLoggedRef = useRef(false)
  // 音声保存の健全性（A8。状態の意味は saveRetryPolicy の SaveHealth 参照）
  const [saveHealth, setSaveHealth] = useState<SaveHealth>('ok')
  // 利用者が残量を判断できるよう未保存の件数・容量を公開する
  const [pendingSaveCount, setPendingSaveCount] = useState(0)
  const [pendingSaveBytes, setPendingSaveBytes] = useState(0)
  // 音声チャンクのみの未保存件数（終了保護の判定用。transcript は含まない —
  // 文字起こしの保存失敗だけでは終了を妨げない）
  const [pendingAudioCount, setPendingAudioCount] = useState(0)
  // transcript 保存の失敗（修正5）。音声の確定とは独立に管理し、
  // 録音停止後も失敗を把握できるようにする
  const [transcriptSaveFailures, setTranscriptSaveFailures] = useState<TranscriptSaveFailure[]>([])
  // 保存が回復したときの確認表示用（ok に戻った時刻。短時間だけ表示する）
  const [saveRecoveredAtMs, setSaveRecoveredAtMs] = useState<number | null>(null)
  // 自動再試行の上限に達して停止しているか（利用者の回復操作を待つ）
  const autoRetryExhaustedRef = useRef(false)
  // finalize 確定の自動再試行回数（音声チャンクと同じ上限を適用する）
  const finalizeRetryCountRef = useRef(0)
  // 保持上限による自動停止の多重発火防止
  const autoStopTriggeredRef = useRef(false)
  // 停止処理の共有（二重停止でサービス停止・finalize が二重に走らないように: A3）
  const stopPromiseRef = useRef<Promise<Blob | null> | null>(null)
  // 破棄処理の共有（連打で二重に走らないように）
  const discardPromiseRef = useRef<Promise<void> | null>(null)
  // 録音ライフサイクルの世代（A6）。破棄・新規開始で進め、
  // 古い世代の非同期処理（停止・破棄）が新しい世代の共有参照を
  // 操作しないようにする
  const recordingGenerationRef = useRef(0)
  // 停止要求で確定した終了時刻・録音時間（drain 後の finalize で使う）
  const stopEndedAtRef = useRef<string | null>(null)
  const stopDurationRef = useRef(0)
  // 開始処理（音源起動・セッション作成）の完了シグナル。
  // 開始中の停止要求は取り込みを直ちに止めたうえで、キャンセルできない
  // セッション作成の完了だけをこれで待つ（取得済みの音声を保存するため）
  const startCompletionRef = useRef<{ promise: Promise<void>; resolve: () => void } | null>(null)
  // drain 後の finalize 多重実行防止
  const finalizeRunningRef = useRef(false)
  // finalize 失敗時の再試行タイマー（確定失敗を放置しない）
  const finalizeRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // 確定失敗の通知は初回だけにする（10秒ごとの再試行で増殖させない）
  const finalizeErrorLoggedRef = useRef(false)
  // 恒久エラー（内容不一致など）で保存が停止しているか。
  // 再試行しても変わらないためポンプの再試行を止め、利用者の対応を待つ
  const permanentSaveBlockRef = useRef(false)
  // 相互参照の解決用（handleChunkReady→stopRecording、pump→finalizeStoppedSession
  // は定義順の関係で直接参照できないため、レンダー時に代入して使う）
  const stopRecordingRef = useRef<(() => Promise<Blob | null>) | null>(null)
  const retrySaveRef = useRef<(() => void) | null>(null)
  const finalizeStoppedSessionRef = useRef<(() => Promise<void>) | null>(null)

  // 保存状態が非 ok から ok に戻ったとき、回復したことを確認できるよう時刻を記録する
  const prevSaveHealthRef = useRef(saveHealth)
  useEffect(() => {
    if (prevSaveHealthRef.current !== 'ok' && saveHealth === 'ok') {
      setSaveRecoveredAtMs(Date.now())
    }
    if (saveHealth !== 'ok') {
      setSaveRecoveredAtMs(null)
    }
    prevSaveHealthRef.current = saveHealth
  }, [saveHealth])

  // 終了保護（1b-3）: 録音ライフサイクルの状態を main の終了保護に同期する。
  // main は永続化された SessionState ではなくこの実行中の状態で終了可否を
  // 判断する。transcript の保存失敗だけでは終了を妨げない
  // （音声原本は保存済みのため saveHealth には含めない）
  useEffect(() => {
    Promise.resolve(window.electronAPI.setUnsavedAudioState?.({
      phase,
      pendingAudioCount,
      saveHealth
    })).catch(() => {
      // 終了保護の同期失敗は録音本体を妨げない。
      // 同期できない場合は保護が効かないだけなので静かに無視する
    })
  }, [phase, pendingAudioCount, saveHealth])

  // 終了時の動作要求（1b-3）: main の終了フローからの要求を
  // 通常の停止・保存経路で処理する。二重停止や二重再試行は
  // 既存の Promise 共有で吸収される。結果は上の状態同期で
  // main に返り、保存完了を確認してから終了が進む
  useEffect(() => {
    const unsubscribe = window.electronAPI.onQuitAction?.((action) => {
      if (action === 'stopAndSave') {
        void stopRecordingRef.current?.()
      } else if (action === 'retrySave') {
        retrySaveRef.current?.()
      }
    })
    return unsubscribe
    // retrySave はレンダーごとに変わるが実体は同じ要求なので
    // 購読は一度だけでよい（ref 経由で最新の停止処理を呼ぶ）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // transcript 保存失敗からの回復検知（修正5）:
  // 対象セッションの再文字起こし・fill 補完ジョブが完了したら、
  // そのジョブがカバーする音源を失敗エントリから外す。
  // 別セッションのジョブ完了では消えない（無関係な失敗を消さない: A8）
  useEffect(() => {
    const unsubscribe = window.electronAPI.onTranscriptionJobUpdate?.((job) => {
      if (job.status !== 'completed') return
      const target = job.target
      if (target.type !== 'session' && target.type !== 'session-fill') return
      setTranscriptSaveFailures((prev) =>
        prev
          .map((entry) => {
            if (entry.sessionId !== target.sessionId) return entry
            // sourceId 指定のないジョブは全音源をカバーする
            const covered =
              !target.sourceId ? entry.sourceIds : entry.sourceIds.filter((id) => id === target.sourceId)
            if (covered.length === 0) return entry
            return { ...entry, sourceIds: entry.sourceIds.filter((id) => !covered.includes(id)) }
          })
          .filter((entry) => entry.sourceIds.length > 0)
      )
    })
    return () => {
      unsubscribe?.()
    }
  }, [])

  // 未保存の件数・容量を ref から React state へ同期する
  // （キューの push/shift/破棄のたびに呼ぶ）
  const syncPendingSaveState = useCallback(() => {
    setPendingSaveCount(
      pendingSessionChunksRef.current.length + pendingSessionTranscriptionsRef.current.length
    )
    setPendingSaveBytes(pendingChunkBytesRef.current)
    setPendingAudioCount(pendingSessionChunksRef.current.length)
  }, [])

  // エラー追加ヘルパー
  const addError = useCallback((type: 'recording' | 'transcription' | 'encoding', message: string) => {
    const newError = {
      timestamp: new Date(),
      type,
      message
    }
    
    setRecordingData(prev => ({
      ...prev,
      errors: [...prev.errors, newError]
    }))

    logger.error(`グローバル録音 ${type} エラー: ${message}`)
  }, [])

  // 保持キューからセッションへ順番どおり保存するポンプ。
  // セッションが無い間は何もせず（作成後の呼び出しで流れる）。
  // 多重起動はフラグで防ぎ、到着順＝保存順を担保する
  const pumpSessionQueues = useCallback((): void => {
    if (sessionPumpRunningRef.current) {
      return
    }
    // 恒久エラー・自動再試行の上限到達で停止している間はポンプを起動しない
    // （利用者の回復操作で解除されるまでデータは保持したまま待つ）
    if (permanentSaveBlockRef.current || autoRetryExhaustedRef.current) {
      return
    }
    sessionPumpRunningRef.current = true
    sessionPumpPromiseRef.current = (async () => {
      try {
        while (
          recordingSessionRef.current &&
          (pendingSessionChunksRef.current.length > 0 || pendingSessionTranscriptionsRef.current.length > 0)
        ) {
          const session = recordingSessionRef.current
          // チャンクを先に流す（transcript のセグメント位置が早く確定する）
          if (pendingSessionChunksRef.current.length > 0) {
            const item = pendingSessionChunksRef.current[0]
            try {
              await session.appendChunk(
                item.sourceId,
                item.chunkNumber,
                item.blob,
                item.recordedAt,
                item.durationSeconds
              )
              // 成功時だけ先頭を外す。再試行は usecase/main 双方で冪等なので、
              // 同じ chunkNumber の再送で offset 二重加算や重複登録は起きない
              pendingSessionChunksRef.current.shift()
              pendingChunkBytesRef.current -= item.blob.size
              chunkRetryCountRef.current = 0
              chunkFailureLoggedRef.current = false
              syncPendingSaveState()
              if (pendingSessionChunksRef.current.length === 0) {
                // retrying/manualRetrying は保存失敗後にだけ立つ状態なので、
                // キューが空になった時点で滞留は回復している
                setSaveHealth((h) => (h === 'retrying' || h === 'manualRetrying' ? 'ok' : h))
              }
            } catch (error) {
              const rawMessage = error instanceof Error ? error.message : String(error)
              // 恒久エラー（内容の不一致など）は再試行しても変わらない。
              // データは保持したまま再試行を止め、利用者の対応を待つ（A2/A8）
              if (isPermanentSaveError(rawMessage)) {
                permanentSaveBlockRef.current = true
                addError(
                  'recording',
                  `[${item.sourceId}] チャンク#${item.chunkNumber}の保存に永久的な問題があります: ${rawMessage}。` +
                    '未保存の音声は保持しています'
                )
                setSaveHealth('actionRequired')
                break
              }
              // 失敗したチャンクは破棄せず先頭に保持し、バックオフで再試行する
              // （A1/A2: 保存できていないデータを保存済みとして扱わない）。
              // 再試行中も後続チャンクはキューに溜まり、順序を保ったまま
              // 先頭の回復を待つ。保持はメモリ上限で制限し、上限到達時は
              // 取り込みを安全停止する（handleChunkReady 側）
              chunkRetryCountRef.current += 1
              if (!chunkFailureLoggedRef.current) {
                chunkFailureLoggedRef.current = true
                const errorMessage = `[${item.sourceId}] チャンク#${item.chunkNumber}セッション保存失敗（再試行中）: ${rawMessage}`
                addError('recording', errorMessage)
              }
              // 自動再試行には上限を設ける（修正4）。上限を超える障害は
              // 空き容量不足やアクセス権のような利用者の対応が必要な恒久障害
              // の可能性が高く、自動で続けても回復しない。データは保持した
              // まま利用者の回復操作（手動再試行・破棄）を待つ
              if (!shouldContinueAutoRetry(chunkRetryCountRef.current)) {
                autoRetryExhaustedRef.current = true
                addError(
                  'recording',
                  `音声の保存を${MAX_AUTO_RETRY_ATTEMPTS}回再試行しましたが回復しませんでした。` +
                    '未保存の音声は保持しています。保存先を確認して手動で再試行してください'
                )
                setSaveHealth('actionRequired')
                break
              }
              setSaveHealth((h) => (h === 'actionRequired' ? h : 'retrying'))
              await new Promise((resolve) => setTimeout(resolve, retryDelayMs(chunkRetryCountRef.current)))
            }
          } else {
            const item = pendingSessionTranscriptionsRef.current[0]
            try {
              await session.appendTranscription(item.sourceId, item.chunkNumber, item.text)
              logger.info(`グローバル録音 [${item.sourceId}] チャンク#${item.chunkNumber}セッションtranscript保存完了`)
            } catch (error) {
              // transcript 保存は全体書き換えの冪等操作で、後続セグメントの保存や
              // finalize の全体保存・fill 補完で自然に治癒される。
              // 音声保存を妨げないよう再試行はせず、記録だけ残して次へ進む
              const errorMessage = `[${item.sourceId}] チャンク#${item.chunkNumber}セッションtranscript保存失敗: ${error instanceof Error ? error.message : String(error)}`
              addError('transcription', errorMessage)
            }
            pendingSessionTranscriptionsRef.current.shift()
            syncPendingSaveState()
          }
        }
      } finally {
        sessionPumpRunningRef.current = false
        // 退出判定と同時に到着した分の取りこぼしを防ぐ
        if (
          recordingSessionRef.current &&
          !permanentSaveBlockRef.current &&
          !autoRetryExhaustedRef.current &&
          (pendingSessionChunksRef.current.length > 0 || pendingSessionTranscriptionsRef.current.length > 0)
        ) {
          pumpSessionQueues()
        } else if (
          recordingSessionRef.current &&
          stopEndedAtRef.current &&
          pendingSessionChunksRef.current.length === 0 &&
          pendingSessionTranscriptionsRef.current.length === 0
        ) {
          // drain 完了: 停止済みでキューが空になった。
          // 停止時のdrain待ちが打ち切られていた場合でもここで確定に進む
          void finalizeStoppedSessionRef.current?.()
        }
      }
    })()
  }, [addError, syncPendingSaveState])

  // チャンク準備完了コールバック（sourceId = トラック識別子）
  const handleChunkReady = useCallback((sourceId: string, generation: number) => async (event: ChunkReadyEvent) => {
    // 古い録音世代からの遅延イベントは新しい録音に混入させない（A6）。
    // 世代はサービス生成時に捕捉し、破棄・新規開始で世代が進んでいたら無視する
    if (generation !== recordingGenerationRef.current) {
      logger.info(`グローバル録音 [${sourceId}] 古い世代のチャンク#${event.chunkNumber}を破棄`, {})
      return
    }
    logger.info(`グローバル録音 [${sourceId}] チャンク#${event.chunkNumber}生成`, { size: event.size })

    // SD-3: ソース別累積オフセットを実測タイムスタンプとして記録する。
    // 可変長チャンクでは event.durationSeconds がチャンクごとに異なるため、
    // 固定 chunkDuration による近似（ライブ行時刻のズレ）を避ける。
    // 「両方」ではソース間のキャプチャ開始ずれ（chunkSkewBySourceRef）を足して
    // 共有タイムラインに乗せる。累積値とは分離して管理し、ずれ確定前に
    // 到着したチャンクで累積が潰れないようにする
    const accumulated = chunkOffsetsBySourceRef.current.get(sourceId) ?? 0
    const durationSeconds = event.durationSeconds
    chunkOffsetsBySourceRef.current.set(sourceId, accumulated + (durationSeconds ?? 0))
    const offsetSeconds = (chunkSkewBySourceRef.current.get(sourceId) ?? 0) + accumulated

    const newChunk = {
      id: event.chunkNumber,
      sourceId,
      size: event.size,
      timestamp: new Date(event.timestamp),
      blob: event.chunk,
      transcriptionStatus: 'pending' as const,
      offsetSeconds,
      durationSeconds
    }

    setRecordingData(prev => ({
      ...prev,
      chunks: [...prev.chunks, newChunk]
    }))

    // セッションへの保存は保持キュー経由で順序どおり行う。
    // セッション作成前（開始処理中）に到着した分もここに保持され、
    // 作成後にポンプが流す（開始失敗時はキューごと破棄される）。
    // 開始完了後にセッションが無い場合は作成に失敗しているため、
    // 無制限に溜めないよう従来どおり破棄する
    // セッション作成前（開始処理中）に到着した分も保持する。
    // 開始中の停止では phase は既に stopping へ進んでいるため、位相ではなく
    // 開始完了シグナルの有無で作成待ちを判定する（停止時の flush チャンクを落とさない）
    if (recordingSessionRef.current || startCompletionRef.current) {
      pendingSessionChunksRef.current.push({
        sourceId,
        chunkNumber: event.chunkNumber,
        blob: event.chunk,
        recordedAt: new Date(event.timestamp).toISOString(),
        durationSeconds: event.durationSeconds
      })
      pendingChunkBytesRef.current += event.size
      syncPendingSaveState()
      // 保持上限: 64MB または 300 チャンク（先に達した方）。
      // 保存障害が継続してもメモリが無制限に増えないようにし、
      // 上限到達時は古いチャンクを黙って破棄するのではなく、
      // データを保持したまま取り込みを安全停止して再試行を継続する（A1/A2）。
      // mp3(約48KB/3s)では件数上限が先に効き約15分・14MB、
      // wav(約265KB/3s)ではバイト上限が先に効き約12分以内に収まる
      // セッション作成を待たずに適用する: 保存先の応答停止や起動遅延で
      // starting が長引いても、保持量は上限で止める（A2）
      if (
        !autoStopTriggeredRef.current &&
        (pendingChunkBytesRef.current >= RETENTION_BYTES_LIMIT ||
          pendingSessionChunksRef.current.length >= RETENTION_COUNT_LIMIT)
      ) {
        autoStopTriggeredRef.current = true
        setSaveHealth('actionRequired')
        addError(
          'recording',
          '音声の保存が追いつかないため録音を安全に停止しました。' +
            '未保存の音声は保持したまま保存を再試行しています。保存先の空き容量とアクセス可否を確認してください'
        )
        // 停止は排他制御された stopRecording に任せる（取り込みが止まれば
        // メモリは増えず、ポンプの再試行でdrainが進む）
        void stopRecordingRef.current?.().catch((error) => {
          logger.error(`保持上限到達時の自動停止に失敗: ${error instanceof Error ? error.message : String(error)}`)
        })
      }
      pumpSessionQueues()
    }
  }, [addError, pumpSessionQueues])

  // 録音統計更新コールバック（複数ソースの統計は合算。音量は最大値）
  const handleStatsUpdate = useCallback((sourceId: string, generation: number) => (stats: RecordingStats) => {
    if (generation !== recordingGenerationRef.current) {
      return
    }
    statsBySourceRef.current.set(sourceId, stats)

    const merged = [...statsBySourceRef.current.values()].reduce(
      (acc, s) => ({
        totalChunks: acc.totalChunks + s.chunksGenerated,
        totalDataSize: acc.totalDataSize + s.totalDataSize,
        currentBitrate: acc.currentBitrate + s.currentBitrate,
        processedSamples: acc.processedSamples + s.processedSamples,
        audioLevel: Math.max(acc.audioLevel, s.audioLevel)
      }),
      { totalChunks: 0, totalDataSize: 0, currentBitrate: 0, processedSamples: 0, audioLevel: 0 }
    )

    const currentTime = Date.now()
    const duration = recordingStartTimeRef.current ? (currentTime - recordingStartTimeRef.current) / 1000 : 0

    setRecordingData(prev => ({
      ...prev,
      duration,
      audioLevel: merged.audioLevel,
      stats: {
        totalChunks: merged.totalChunks,
        totalDataSize: merged.totalDataSize,
        currentBitrate: merged.currentBitrate,
        processedSamples: merged.processedSamples
      }
    }))
  }, [])

  // エラーコールバック（sourceId をメッセージに付けて区別可能に）
  const handleError = useCallback((sourceId: string, generation: number) => (error: Error) => {
    if (generation !== recordingGenerationRef.current) {
      return
    }
    addError('recording', `[${sourceId}] ${error.message}`)
  }, [addError])

  // 文字起こし結果コールバック（sourceId = トラック識別子）
  const handleTranscriptionResult = useCallback((sourceId: string, generation: number) => async (result: ChunkTranscriptionResult) => {
    if (generation !== recordingGenerationRef.current) {
      return
    }
    logger.info(`グローバル録音 [${sourceId}] 文字起こし結果 #${result.chunkNumber}:`, result.text)

    setRecordingData(prev => ({
      ...prev,
      chunks: prev.chunks.map(chunk =>
        chunk.sourceId === sourceId && chunk.id === result.chunkNumber
          ? { ...chunk, transcriptionStatus: 'completed' as const, transcriptionText: result.text }
          : chunk
      )
    }))

    // 文字起こし結果をセッションの transcript に反映する。
    // チャンクと同じく保持キュー経由にし、セッション作成前に
    // 到着した結果も作成後に順番どおり保存する（失敗しても録音は継続する）
    if (result.text && result.text.trim()) {
      if (recordingSessionRef.current || startCompletionRef.current) {
        pendingSessionTranscriptionsRef.current.push({
          sourceId,
          chunkNumber: result.chunkNumber,
          text: result.text
        })
        pumpSessionQueues()
      }
    }
  }, [addError, pumpSessionQueues])

  // 文字起こし進捗コールバック（sourceId = トラック識別子）
  const handleTranscriptionProgress = useCallback((sourceId: string, generation: number) => (progress: ChunkTranscriptionProgress) => {
    if (generation !== recordingGenerationRef.current) {
      return
    }
    logger.info(`グローバル録音 [${sourceId}] 文字起こし進捗 #${progress.chunkNumber}:`, progress.status)

    const status = progress.status === 'completed' ? 'completed' :
                   progress.status === 'failed' ? 'failed' : 'processing'

    setRecordingData(prev => ({
      ...prev,
      chunks: prev.chunks.map(chunk =>
        chunk.sourceId === sourceId && chunk.id === progress.chunkNumber
          ? { ...chunk, transcriptionStatus: status }
          : chunk
      )
    }))
  }, [])

  // 録音開始
  const startRecording = useCallback(async (config: AdvancedRecordingConfig) => {
    // 開始の可否は phase が正本（1b-1）。idle でない間は開始できない。
    // ref を見るため React の再描画前の連続操作も防げる。
    // finalizing（未保存データの保存・確定中）での拒否は、
    // 利用者が対応できるよう具体的な理由を示す
    // 操作可能条件の正本は recordingLifecycle の純粋関数（1b-1）。
    // UI の無効化と処理入口で同じ判定を使う。
    // 未保存の音声が残っている間は新しい録音を開始しない（A1/A2）:
    // 前回の停止時にdrainが間に合わなかった場合、保持キューとセッションは
    // 残ったままバックグラウンドで再試行されている。ここで開始を許すと
    // キューを破棄するか混入するかの二者択一になり、どちらもデータを失う
    const hasUnsavedData =
      recordingSessionRef.current !== null ||
      pendingSessionChunksRef.current.length > 0 ||
      pendingSessionTranscriptionsRef.current.length > 0
    if (!canStartRecording(phaseRef.current, hasUnsavedData)) {
      logger.warn('既に録音中または開始・停止処理中です')
      // finalizing（保存・確定の処理中）と未保存データの滞留では、
      // 利用者が対応できるよう具体的な理由を示す
      if (phaseRef.current === 'finalizing' || hasUnsavedData) {
        const message =
          '前回の録音で保存できていない音声があります。保存の再試行が完了するまで' +
          '新しい録音を開始できません。保存先の空き容量とアクセス可否を確認してください'
        addError('recording', message)
        setStartError(message)
        setStartErrorKind(null)
      }
      return null
    }
    // 前回の停止・破棄が残っていれば完了を待つ（A3/A6）。
    // 待たずに開始すると、古い停止処理のクリーンアップが新しい録音の
    // サービス参照を消してしまう。未保存データがある場合は上のガードで
    // 既に拒否されているため、ここで待つのは正常終了の短い処理だけ
    if (stopPromiseRef.current) {
      await stopPromiseRef.current
    }
    if (discardPromiseRef.current) {
      await discardPromiseRef.current
    }
    // 待っている間に保存状態が変わっている可能性があるため再検査する
    if (
      recordingSessionRef.current ||
      pendingSessionChunksRef.current.length > 0 ||
      pendingSessionTranscriptionsRef.current.length > 0
    ) {
      const message =
        '前回の録音で保存できていない音声があります。保存の再試行が完了するまで' +
        '新しい録音を開始できません。保存先の空き容量とアクセス可否を確認してください'
      addError('recording', message)
      setStartError(message)
      setStartErrorKind(null)
      return null
    }
    // 世代を進める。これより前の世代の停止・破棄処理は
    // 共有参照に触れないようになる
    recordingGenerationRef.current += 1
    setPhase('starting')
    setStartError(null)
    setStartErrorKind(null)
    // 開始完了シグナル（開始中の停止がセッション作成を待つために使う。
    // 成功・失敗どちらでも finally で解決する）
    let resolveStartCompletion: () => void = () => undefined
    const startCompletion: { promise: Promise<void>; resolve: () => void } = {
      promise: new Promise<void>((resolve) => {
        resolveStartCompletion = resolve
      }),
      resolve: () => resolveStartCompletion()
    }
    startCompletionRef.current = startCompletion
    // 表示用データは開始要求の受付時点で一度だけ初期化する（A3/A6）。
    // 最初の音声イベントより前に行う必要がある: セッション作成完了時に
    // 初期化すると、開始処理中に受信済みのチャンクがライブ表示から消える。
    // ここより前に拒否された開始（二重開始・未保存滞留）はこの初期化に
    // 到達しないため、既存の表示データやエラー状態は消えない。
    // この後の開始処理で記録されるエラーは初期化済みの配列に追加されるため、
    // 開始失敗のエラー表示が消えることもない。
    // React の state 更新は適用順が呼び出し順に保たれ、チャンク追加は
    // 関数型更新（prev.chunks に追加）なので、バッチ処理で順序が逆転しない
    setRecordingData(prev => ({
      ...prev,
      startTime: new Date(),
      duration: 0,
      audioLevel: 0,
      recordingSettings: config.recordingSettings,
      transcriptionSettings: config.transcriptionSettings,
      chunks: [],
      stats: {
        totalChunks: 0,
        totalDataSize: 0,
        currentBitrate: 0,
        processedSamples: 0
      },
      errors: []
    }))
    try {
      logger.info('グローバル録音システム開始', { config })

      // OS でマイクが許可されていないと getUserMedia はエラーにならず無音を返すため、
      // 開始前に確認する（Store 版はパッケージ単位の同意。doc/store-mic-permission-plan.md）
      if (config.recordingSettings.source !== 'desktop') {
        const access = await window.electronAPI.getMicrophoneAccess().catch(() => 'unknown' as const)
        if (access === 'denied') {
          throw new MicrophonePermissionError()
        }
      }

      // 設定を更新
      currentConfigRef.current = config

      // ベースファイル名生成（design-doc準拠）
      const timestamp = new Date().toISOString()
        .replace(/:/g, '')
        .replace(/\./g, '')
        .replace(/[-T]/g, '_')
        .slice(0, 15) // YYYYMMDD_HHMMSS
      baseFileNameRef.current = `recording_${timestamp}`

      // 録音パイプライン定義（separate はマイク・デスクトップの2トラック）
      // connectionId はライブ文字起こし WS の多重化 ID とする。
      // 録音ごとに一意にする: 再利用すると main 側から遅延して届く
      // 前回録音の認識結果を、同じ connectionId で接続した次の録音の
      // サービスが受け取り、世代チェックを通過して混入する（A6）
      const recordingInstanceId = crypto.randomUUID()
      const sourceKindMap: Record<AudioSourceConfig['type'], SessionSourceKind> = {
        microphone: 'microphone',
        desktop: 'desktop',
        mix: 'mixed'
      }
      const pipelines: Array<{
        sourceId: string
        kind: SessionSourceKind
        audioConfig: AudioSourceConfig
        connectionId?: string
      }> = config.recordingSettings.source === 'separate'
        ? [
            {
              sourceId: 'microphone',
              kind: 'microphone',
              audioConfig: { type: 'microphone', deviceId: config.recordingSettings.deviceId },
              connectionId: `${recordingInstanceId}:microphone`
            },
            {
              sourceId: 'desktop',
              kind: 'desktop',
              audioConfig: { type: 'desktop' },
              connectionId: `${recordingInstanceId}:desktop`
            }
          ]
        : [
            {
              sourceId: sourceKindMap[config.recordingSettings.source],
              kind: sourceKindMap[config.recordingSettings.source],
              audioConfig: {
                type: config.recordingSettings.source as AudioSourceConfig['type'],
                deviceId: config.recordingSettings.deviceId
              },
              connectionId: `${recordingInstanceId}:${sourceKindMap[config.recordingSettings.source]}`
            }
          ]

      // 実エンコーディング（WAV 直接書き出し時は設定レートが実レート。
      // offset/duration 換算・チャンク閾値を実ファイルに合わせるため）
      const recordingEncoding = {
        ...DEFAULT_ENCODING,
        sampleRate: config.recordingSettings.format === 'wav'
          ? (config.recordingSettings.wavSampleRate ?? DEFAULT_WAV_SAMPLE_RATE)
          : DEFAULT_ENCODING.sampleRate
      }

      // v2 セッションは全ソースの起動成功後に作成する（開始失敗で
      // ゴミセッションが sessions/ に残らないようにするため）
      recordingSessionRef.current = null
      // 開始前のガードで未保存が無いことを確認済みだが、開始失敗で残った
      // 空のキューを念のため初期化する（保存データの破棄ではない）
      pendingSessionChunksRef.current = []
      pendingSessionTranscriptionsRef.current = []
      pendingChunkBytesRef.current = 0
      chunkRetryCountRef.current = 0
      chunkFailureLoggedRef.current = false
      autoStopTriggeredRef.current = false
      permanentSaveBlockRef.current = false
      autoRetryExhaustedRef.current = false
      finalizeRetryCountRef.current = 0
      finalizeErrorLoggedRef.current = false
      syncPendingSaveState()
      setSaveHealth('ok')

      // 残存サービスの後始末。停止漏れ（二重開始や停止失敗）で残った
      // サービスは録音・文字起こし送信を続けて新しいセッションに混入する
      // ため、新規作成の前に必ず止める（サービス停止で WS 購読も解除される）
      for (const [, service] of audioWorkletServicesRef.current) {
        try {
          await service.stop()
        } catch (error) {
          logger.warn('残存録音サービスの停止に失敗:', error)
        }
      }

      // ソースごとの AudioWorkletRecordingService を作成して開始する。
      // 1つでも失敗したら開始済みのサービスも全て止めて例外を投げる
      // （「両方」指定時の片肺録音を禁止する）
      audioWorkletServicesRef.current = new Map()
      statsBySourceRef.current = new Map()
      chunkOffsetsBySourceRef.current = new Map()
      chunkSkewBySourceRef.current = new Map()
      const startedServices: AudioWorkletRecordingService[] = []
      // ソースごとの実キャプチャ開始時刻（ms epoch）。「両方」ではソース間で
      // 開始がずれるため、共有タイムラインへの補正とセッション開始時刻に使う
      const captureStartTimes = new Map<string, number>()
      // PC 音声（getDisplayMedia）はクリック直後のユーザー操作の有効期間内に
      // 呼ばないと拒否される。マイクの getUserMedia も非同期で待つため、
      // 念のため PC 音声を先に開始する（セッションのソース順は pipelines のまま）
      // なお逐次起動でソース間のキャプチャ開始はずれるが、
      // captureStartTimes による補正で共有タイムラインに揃える
      const startOrder = [...pipelines].sort(
        (a, b) => Number(b.kind === 'desktop') - Number(a.kind === 'desktop')
      )
      // サービス生成時の世代を捕捉し、コールバックが古い世代からの
      // 遅延イベントを新しい録音に混入させないようにする（A6）
      const serviceGeneration = recordingGenerationRef.current
      // 実際に起動した音源。停止要求で後続の音源起動を省略した場合に
      // セッションへ正直なソース構成を登録するために使う
      const startedSourceIds = new Set<string>()
      for (const pipeline of startOrder) {
        // 停止要求済みならこれ以上音源を増やさない（A3: 停止要求時点で
        // 取り込みを終わらせる。起動途中の音源は下で即座に停止する）
        if (phaseRef.current === 'stopping') {
          break
        }
        const service = new AudioWorkletRecordingService(
          handleChunkReady(pipeline.sourceId, serviceGeneration),
          handleError(pipeline.sourceId, serviceGeneration),
          handleStatsUpdate(pipeline.sourceId, serviceGeneration),
          handleTranscriptionResult(pipeline.sourceId, serviceGeneration),
          handleTranscriptionProgress(pipeline.sourceId, serviceGeneration)
        )

        if (config.transcriptionSettings.enabled) {
          service.setTranscriptionConfig({
            enabled: true,
            serverUrl: config.transcriptionSettings.serverUrl,
            language: normalizeTranscriptionLanguage(config.transcriptionSettings.language),
            connectionId: pipeline.connectionId,
            engine: config.transcriptionSettings.engine,
            model: config.transcriptionSettings.model
          })
        }
        if (config.recordingSettings.chunkSizeMode === 'silence') {
          // SD-3: 無音切り可変長チャンク分割
          service.setChunkingConfig({ mode: 'silence' })
        } else {
          // duration モードは実フォーマットで閾値を再計算する
          // （UI の chunkSize は MP3 前提の表示値なので WAV ではずれる）
          const thresholdBytes = config.recordingSettings.chunkSizeMode === 'duration'
            ? chunkBytesForDuration(
                config.recordingSettings.chunkDuration,
                config.recordingSettings.format,
                recordingEncoding
              )
            : config.recordingSettings.chunkSize * 1024
          service.setChunkSizeThreshold(thresholdBytes)
        }
        service.setOutputFormat(
          config.recordingSettings.format,
          config.recordingSettings.wavSampleRate ?? DEFAULT_WAV_SAMPLE_RATE
        )

        try {
          await service.startWithConfig(pipeline.audioConfig)
          audioWorkletServicesRef.current.set(pipeline.sourceId, service)
          startedServices.push(service)
          startedSourceIds.add(pipeline.sourceId)
          // 起動の完了が停止要求と前後した場合: 停止処理のスナップショットに
          // 間に合わなかったこの音源はここで直ちに止め、取り込みを終わらせる
          // （セッション作成の完了を待って録音が続かないようにする）
          // （await をまたいでも TS はプロパティの型 narrowing をリセット
          //  しないため、関数経由で読み直す）
          if (isStopRequestedPhase()) {
            try {
              await service.stop()
            } catch (stopError) {
              logger.warn('停止要求済み音源の即時停止に失敗:', stopError)
            }
          }

          // 実キャプチャ開始時刻を記録し、最も早いソースを 0 とする
          // 共有タイムライン上のずれをこのソースの初期オフセットにする。
          // 逐次起動のため先に開始したソースほど早く、後のソースは
          // 正のずれを持つ（チャンクのオフセットはこの値から積み上がる）
          const captureStart = service.getCaptureStartTime() || Date.now()
          captureStartTimes.set(pipeline.sourceId, captureStart)
          const earliestSoFar = Math.min(...captureStartTimes.values())
          chunkSkewBySourceRef.current.set(pipeline.sourceId, (captureStart - earliestSoFar) / 1000)
        } catch (error) {
          service.stop().catch(() => undefined)
          for (const started of startedServices) {
            try {
              await started.stop()
            } catch (stopError) {
              logger.warn('開始失敗時のサービス停止に失敗:', stopError)
            }
          }
          audioWorkletServicesRef.current = new Map()
          const detail = error instanceof Error ? error.message : String(error)
          throw new Error(`[${pipeline.sourceId}] 録音開始失敗: ${detail}`)
        }
      }

      // 停止要求が最初の音源起動より前に来た場合: 取得した音声はなく
      // 保存すべきものがないため、セッションは作らず静かに終える。
      // 利用者自身の停止操作なのでエラーにはしない。停止処理は開始完了
      // シグナルで進行し、セッションが無いため確定せずクリーンアップだけ行う
      if (startedSourceIds.size === 0) {
        logger.info('停止要求により音源起動前に開始処理を終了します')
        return null
      }

      // 停止要求済みで1件もチャンクを取得できていない場合もセッションを
      // 作らない。音源は起動したものの停止要求前に音声を取り込めなかった
      // ケースで、0秒の空の completed セッションがライブラリに残るのを防ぐ。
      // 起動した音源は既に停止済み（開始ループで即時停止）なので、
      // ここまでにフラッシュを含む全チャンクが保持キューに届いている
      if (isStopRequestedPhase() && pendingSessionChunksRef.current.length === 0) {
        logger.info('停止要求までに音声を取得できなかったためセッションを作成しません')
        return null
      }

      // 録音開始時刻は実際に音声取り込みを始めた時刻に合わせる。
      // エンジン起動を待たずに capture を始めるため、ここまでの
      // セットアップ時間も録音に含まれる（最も早いソースの開始時刻）
      const earliestCaptureStart = Math.min(...captureStartTimes.values())
      recordingStartTimeRef.current = earliestCaptureStart

      // v2 セッション開始（失敗しても録音は継続する）。
      // 停止要求で起動を省略した音源は含めない（正直なソース構成にする）
      const startedPipelines = pipelines.filter((pipeline) => startedSourceIds.has(pipeline.sourceId))
      try {
        const session = new RecordingSession(new IpcSessionStore())
        await session.start({
          sources: startedPipelines.map((pipeline) => ({
            id: pipeline.sourceId,
            kind: pipeline.kind,
            device: pipeline.audioConfig.deviceId,
            format: config.recordingSettings.format,
            encoding: { ...recordingEncoding },
            // キャプチャ開始が他ソースより遅い場合はずれ量を初期オフセットにし、
            // 全ソースを共有タイムラインに乗せる（「両方」の行時刻のずれ補正）
            initialOffsetSeconds:
              ((captureStartTimes.get(pipeline.sourceId) ?? earliestCaptureStart) - earliestCaptureStart) / 1000,
            transcription: config.transcriptionSettings.enabled
              ? {
                  engine: config.transcriptionSettings.engine ?? 'speech.cpp',
                  model: config.transcriptionSettings.model,
                  language: normalizeTranscriptionLanguage(config.transcriptionSettings.language)
                }
              : undefined
          })),
          startedAt: new Date(earliestCaptureStart).toISOString(),
          meta: { displayName: baseFileNameRef.current }
        })
        recordingSessionRef.current = session
        logger.info('v2 セッション開始', { sessionId: session.id })
        // セッション作成前に保持していたチャンク・文字起こし結果を流す
        pumpSessionQueues()
      } catch (error) {
        // セッション作成に失敗した場合は保存先に書き込めないため、
        // 録音を安全に中止する（A2: 保存できない録音を継続しない）。
        // 開始済みの全音源を停止解放し、開始失敗として扱う。
        // 保持キューは外側の catch で破棄される
        // （セッションが無い以上チャンクの保存先は今後も存在しない）
        const detail = error instanceof Error ? error.message : String(error)
        logger.error('セッション作成失敗のため録音を中止します:', detail)
        for (const [, service] of audioWorkletServicesRef.current) {
          try {
            await service.stop()
          } catch (stopError) {
            logger.warn('セッション作成失敗時のサービス停止に失敗:', stopError)
          }
        }
        audioWorkletServicesRef.current = new Map()
        statsBySourceRef.current = new Map()
        chunkOffsetsBySourceRef.current = new Map()
        chunkSkewBySourceRef.current = new Map()
        recordingStartTimeRef.current = 0
        throw new Error(`保存先にセッションを作成できません: ${detail}`)
      }

      // 表示用データは開始受付時に初期化済みで、開始処理中に受信した
      // チャンクと認識結果が残っている。ここで chunks をリセットすると
      // 冒頭の発言がライブ表示から消えるため、開始時刻の確定だけ行う
      // （isRecording は直後の setPhase('recording') が設定する）
      const now = new Date(earliestCaptureStart)
      setRecordingData(prev => ({
        ...prev,
        startTime: now
      }))

      // 左ペインとの連携: 録音中ファイル情報を設定
      // セッションが作れている場合はセッション ID を表示名にする
      // （停止後にライブラリへ現れる項目と一致させるため）
      const sessionId = recordingSessionRef.current?.id
      if (sessionId) {
        setProtectedSessionId(sessionId)
      }
      const recordingFileInfo = {
        id: sessionId ?? baseFileNameRef.current,
        filename: sessionId ?? `${baseFileNameRef.current}.${config.recordingSettings.format}`,
        isSession: sessionId != null,
        sessionId: sessionId ?? undefined,
        filepath: '', // 保存先は後で決定
        format: config.recordingSettings.format,
        size: 0,
        createdAt: now,
        duration: 0,
        isRecording: true,
        hasTranscriptionFile: config.transcriptionSettings.enabled,
        transcriptionPath: recordingSessionRef.current?.transcriptFile,
        isPairedFile: config.transcriptionSettings.enabled
      }
      setRecordingFile(recordingFileInfo)

      // 左ペインは setRecordingFile の変更で自動更新される

      // 録音成立。停止要求が開始中に来ていた場合は停止処理側が既に
      // stopping へ進めているため、ここで recording に戻さない
      // （停止処理は開始完了シグナルを待って保存・確定に進む）
      if (phaseRef.current === 'starting') {
        setPhase('recording')
      }

      logger.info('グローバル録音システム開始完了', { baseName: baseFileNameRef.current })

      return recordingSessionRef.current?.id ?? null

    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error)
      addError('recording', `録音開始失敗: ${errorMessage}`)
      // セッション作成後の開始失敗では、これ以上保存されないセッションを
      // interrupted として記録し削除保護を解放する（1b-2。最善 effort）
      const failedSession = recordingSessionRef.current
      if (failedSession) {
        try {
          await failedSession.markInterrupted()
        } catch (markError) {
          logger.warn('開始失敗セッションの interrupted 記録に失敗:', markError)
        }
      }
      recordingSessionRef.current = null
      // 開始失敗時は保持キューを破棄する（ゴミのセッションを残さない
      // 動作と同様、保存されないチャンクを溜め続けない）
      pendingSessionChunksRef.current = []
      pendingSessionTranscriptionsRef.current = []
      // ライブビューが開かないため、非録音画面のバナーで失敗を知らせる
      setStartError(errorMessage)
      setStartErrorKind(error instanceof MicrophonePermissionError ? 'micPermission' : null)
      // 開始失敗: 音源・セッションは内側で解放済み。idle に戻して再開を許す
      setPhase('idle')
      throw error
    } finally {
      // 成功・失敗どちらでも開始処理はここで終わる。開始中に停止が
      // 要求されていた場合、停止処理はこの完了を待ってから保存・確定に進む
      startCompletion.resolve()
      if (startCompletionRef.current === startCompletion) {
        startCompletionRef.current = null
      }
    }
  }, [recordingData.isRecording, handleChunkReady, handleError, handleStatsUpdate, handleTranscriptionResult, handleTranscriptionProgress, addError, setRecordingFile, pumpSessionQueues])

  // drain 完了後にセッションを確定して後始末する共通処理。
  // 停止時にキューが間に合えばインラインで、間に合わなければ
  // ポンプが空になった時点でバックグラウンドから呼ばれる。
  // 多重実行は finalizeRunningRef で防ぐ
  const finalizeStoppedSession = useCallback(async (): Promise<void> => {
    const session = recordingSessionRef.current
    if (!session || finalizeRunningRef.current || !stopEndedAtRef.current) {
      return
    }
    finalizeRunningRef.current = true
    // この確定が属する世代。確定の途中で破棄・新規開始が世代を進めたら
    // 共有参照には触れない（A6。確定自体は冪等なので途中結果は無害）
    const generation = recordingGenerationRef.current
    // finalize できるのは作成済みセッションだけなので id は存在する
    const finishedSessionId = session.id
    const endedAt = stopEndedAtRef.current
    if (!endedAt || !finishedSessionId) {
      finalizeRunningRef.current = false
      return
    }
    try {
      const result = await session.finalize(endedAt, stopDurationRef.current)
      if (generation !== recordingGenerationRef.current) {
        return
      }
      if (finalizeRetryTimerRef.current) {
        clearTimeout(finalizeRetryTimerRef.current)
        finalizeRetryTimerRef.current = null
      }
      finalizeErrorLoggedRef.current = false
      finalizeRetryCountRef.current = 0

      // transcript 保存だけ失敗した音源があれば利用者に通知する
      // （音声は確定済み。fill 補完や文字起こしの再実行で回復できる）
      if (result.transcriptFailedSourceIds.length > 0) {
        addError(
          'transcription',
          `文字起こし結果の保存に失敗しました（音声は保存されています）: ${result.transcriptFailedSourceIds.join(', ')}。` +
            '会話を開き直すか、文字起こしを再実行してください'
        )
        // 修正5: 録音停止後も失敗を把握できるよう永続エントリに登録する。
        // ライブ画面が閉じても StatusBar に残り、再文字起こしの完了で解除される
        const failedSources = result.transcriptFailedSourceIds
        setTranscriptSaveFailures((prev) => {
          const existing = prev.find((entry) => entry.sessionId === finishedSessionId)
          if (existing) {
            const merged = Array.from(new Set([...existing.sourceIds, ...failedSources]))
            return prev.map((entry) =>
              entry.sessionId === finishedSessionId ? { ...entry, sourceIds: merged } : entry
            )
          }
          return [
            ...prev,
            { sessionId: finishedSessionId, sourceIds: [...failedSources], sinceMs: Date.now() }
          ]
        })
      }

      // 末尾欠落の自動補完（失敗はログのみ）
      if (currentConfigRef.current.transcriptionSettings.enabled) {
        const settings = currentConfigRef.current.transcriptionSettings
        void enqueueMissingLiveChunkFill(finishedSessionId, settings).catch((error) =>
          logger.warn('末尾チャンクの自動補完に失敗:', error)
        )
      }

      // 確定できたので後始末する（ここまで来た時点で保持キューは空）
      recordingSessionRef.current = null
      stopEndedAtRef.current = null
      pendingSessionChunksRef.current = []
      pendingSessionTranscriptionsRef.current = []
      pendingChunkBytesRef.current = 0
      chunkRetryCountRef.current = 0
      chunkFailureLoggedRef.current = false
      syncPendingSaveState()
      setSaveHealth('ok')
      setRecordingFile(null)
      // バックグラウンドでの確定完了がライフサイクルを終える
      setPhase('idle')
    } catch (error) {
      // session.json の確定に失敗した。音声チャンクは保存済みで、finalize は
      // 冪等なので再実行しても既存データを壊さない。10秒ごとに再試行し、
      // 利用者には対応が必要な状態として通知する（トーストで消さない: A8）
      const errorMessage =
        `セッションの確定に失敗しました（音声データは保存されています）: ${error instanceof Error ? error.message : String(error)}。` +
        '保存を再試行しています。アプリを終了せず、保存先の状態を確認してください'
      finalizeRetryCountRef.current += 1
      if (!finalizeErrorLoggedRef.current) {
        finalizeErrorLoggedRef.current = true
        addError('recording', errorMessage)
      }
      setSaveHealth('actionRequired')
      // 音声チャンクと同じ考え方で自動再試行に上限を設ける（修正4）。
      // 上限後は利用者の回復操作（手動再試行）を待つ
      if (finalizeRetryCountRef.current < MAX_AUTO_RETRY_ATTEMPTS) {
        if (!finalizeRetryTimerRef.current) {
          finalizeRetryTimerRef.current = setTimeout(() => {
            finalizeRetryTimerRef.current = null
            void finalizeStoppedSessionRef.current?.()
          }, 10000)
        }
      } else if (finalizeRetryCountRef.current === MAX_AUTO_RETRY_ATTEMPTS) {
        addError(
          'recording',
          'セッションの確定を繰り返し再試行しましたが回復しませんでした。' +
            '音声データは保存されています。保存先を確認して手動で再試行してください'
        )
      }
    } finally {
      finalizeRunningRef.current = false
    }
  }, [addError, setRecordingFile])

  // 録音停止
  const stopRecording = useCallback(async (): Promise<Blob | null> => {
    // 二重停止は進行中の処理を共有する（自動停止と利用者操作の競合、
    // 連打などでサービス停止・finalize が二重に走らないように: A3）
    if (stopPromiseRef.current) {
      return stopPromiseRef.current
    }
    // idle では停止要求を受け付けない（操作可能条件の正本は純粋関数）。
    // starting/recording は通常の停止、stopping/finalizing は
    // 上のプロミス共有で進行中の処理に合流する
    if (!canRequestStop(phaseRef.current)) {
      return null
    }
    // この停止が属する世代。停止の途中で破棄や新規開始が世代を進めたら、
    // 共有参照（サービスマップ・キュー・確定情報）は新しい世代のものなので
    // この古い処理は触ってはいけない（A6）
    const generation = recordingGenerationRef.current
    // 実行本体は先にローカル変数へ保持し、ref へ登録してから外側で await する。
    // 本体が同期的に完了（早期 return 等）した場合、IIFE 内の finally は
    // ref への代入より先に走ってしまい、完了済みプロミスが ref に残って
    // 以降の停止が実行されなくなる。登録解除は必ず await の後ろで行い、
    // 自分が登録したプロミスと一致するときだけ外す（A3/A6）
    const work = (async (): Promise<Blob | null> => {
    try {
      // 停止要求を受け付けた時点を固定する（A7: 終了時刻に保存・解析の
      // 待ち時間を加えない）。開始中の停止でもこの時刻が終了時刻になる
      const stoppedAt = Date.now()
      const wasStarting = phaseRef.current === 'starting'
      // starting/recording どちらからでも stopping へ進める
      // （stopping/finalizing からの停止は冒頭のプロミス共有で合流済み。
      // 開始中の停止でも取り込みは直ちに止める: 開始処理の完了を待つ間に
      // 録音が伸びると、停止を押した利用者の意図に反するため — A3）
      setPhase('stopping')

      logger.info('グローバル録音システム停止開始')

      // 録音中なのにサービスが無いのは異常。開始中は音源の起動前でありうる
      // （起動途中の音源は開始ループ側が起動完了時に即座に停止する）
      if (audioWorkletServicesRef.current.size === 0 && !wasStarting) {
        addError('recording', '録音サービスが初期化されていません')
        return null
      }

      // 後処理を待つ前に全トラックの取り込みを止める
      const blobs = await Promise.all(Array.from(audioWorkletServicesRef.current, async ([sourceId, service]) => {
        try {
          return await service.stop()
        } catch (error) {
          addError('recording', '[' + sourceId + '] 録音停止エラー: ' + (error instanceof Error ? error.message : String(error)))
          return null
        }
      }))
      const finalBlob = blobs.find(Boolean) ?? new Blob()

      // 世代が変わっていたら（破棄・新規録音）、共有状態は新しい世代の
      // 処理に委ねられている。この古い処理は参照を操作せず終える
      if (generation !== recordingGenerationRef.current) {
        return finalBlob
      }

      // 開始中の停止では、キャンセルできないセッション作成の完了をここで待つ。
      // 取り込みは既に止まっているため待っている間に録音は伸びない。
      // 作成が成功すれば停止要求までに取得した音声を保持キューから保存し、
      // 失敗していれば開始失敗の後始末（キュー破棄）が済んでいるため
      // 後続の確定処理はセッションの有無で自然に枝分かれする
      if (wasStarting) {
        await startCompletionRef.current?.promise
        if (generation !== recordingGenerationRef.current) {
          return finalBlob
        }
      }

      // 未処理チャンクをキャンセル処理
      setRecordingData(prev => ({
        ...prev,
        isRecording: false,
        audioLevel: 0,
        chunks: prev.chunks.map(chunk => {
          if (chunk.transcriptionStatus === 'pending' || chunk.transcriptionStatus === 'processing') {
            return {
              ...chunk,
              transcriptionStatus: 'failed' as const,
              transcriptionText: '録音停止によりキャンセル'
            }
          }
          return chunk
        })
      }))

      // 停止要求の確定情報を記録する（drain 後の確定処理で使う。
      // stopEndedAtRef の存在が「停止済み・確定待ち」の印になる）
      // 停止要求が音源取得の遅延でキャプチャの物理的な開始より前だった
      // 場合、終了時刻が開始時刻を下回って逆転する。録音は物理開始前には
      // 終われないため、終了時刻は開始時刻までしか遡らない
      // （この場合の録音時間は 0 で開始=終了の一貫した表現になる）
      stopEndedAtRef.current = new Date(
        recordingStartTimeRef.current
          ? Math.max(stoppedAt, recordingStartTimeRef.current)
          : stoppedAt
      ).toISOString()
      // 停止要求がキャプチャの物理的な開始より前だった場合は負になりうる
      // ため 0 に丸める（停止要求時刻が終了時刻。A7）
      stopDurationRef.current = recordingStartTimeRef.current
        ? Math.max(0, (stoppedAt - recordingStartTimeRef.current) / 1000)
        : 0

      // 音声取り込みは止まった。ここからは未保存データの保存と確定処理
      if (phaseRef.current === 'stopping') {
        setPhase('finalizing')
      }

      // 保持キューのdrainを待つが、保存障害が続いている場合に無限待ちに
      // ならないよう30秒で打ち切る。間に合えばここで確定し、間に合わなければ
      // データを保持したままバックグラウンドの再試行に委ね、drain 完了時に
      // finalizeStoppedSession が確定する（未保存音声を破棄しない: A1/A2）
      const drainDeadline = Date.now() + DRAIN_WAIT_MS
      while (
        recordingSessionRef.current &&
        (pendingSessionChunksRef.current.length > 0 || pendingSessionTranscriptionsRef.current.length > 0) &&
        Date.now() < drainDeadline
      ) {
        pumpSessionQueues()
        // ポンプのプロミスを直接待つと、ポンプが既に退出済み（恒久ブロック等）の
        // 場合に解決済みプロミスでビジースピンするため、一定間隔でポーリングする
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      const drained =
        pendingSessionChunksRef.current.length === 0 &&
        pendingSessionTranscriptionsRef.current.length === 0
      if (recordingSessionRef.current && drained) {
        await finalizeStoppedSession()
      } else if (recordingSessionRef.current) {
        addError(
          'recording',
          '音声の保存が完了していないため、バックグラウンドで保存を継続します。' +
            '完了するまでアプリを終了しないでください'
        )
      }

      // サービスクリーンアップ（取り込み系は確定の有無に関わらず解放する。
      // 未保存データは保持キューとセッション参照に残り、再試行が継続する）
      audioWorkletServicesRef.current = new Map()
      statsBySourceRef.current = new Map()
      chunkOffsetsBySourceRef.current = new Map()
      chunkSkewBySourceRef.current = new Map()
      recordingStartTimeRef.current = 0
      if (!recordingSessionRef.current) {
        // 確定済みならライフサイクルは終了。未保存が残る場合は finalizing
        // のままバックグラウンドの再試行・確定が idle に戻す
        setPhase('idle')
        // 確定済みならキュー参照も空（finalizeStoppedSession で処理済み）
        pendingSessionChunksRef.current = []
        pendingSessionTranscriptionsRef.current = []
        // 左ペインとの連携: 録音中状態をクリア
        setRecordingFile(null)
      }

      logger.info('グローバル録音システム停止完了', { finalBlobSize: finalBlob.size, drained })
      return finalBlob

    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error)
      addError('recording', `録音停止失敗: ${errorMessage}`)
      return null
    }
    })()
    stopPromiseRef.current = work
    try {
      return await work
    } finally {
      if (stopPromiseRef.current === work) {
        stopPromiseRef.current = null
      }
    }
  }, [addError, setRecordingFile, pumpSessionQueues, finalizeStoppedSession])

  stopRecordingRef.current = stopRecording
  finalizeStoppedSessionRef.current = finalizeStoppedSession

  // 手動再試行（修正4）: 自動再試行の上限到達・恒久ブロックのあとに
  // 利用者が保存先を確認してから実行する。予算とブロックをリセットして
  // ポンプ（または確定処理）を再開する。連打してもポンプの多重起動は
  // フラグで防がれ、予算のリセットは冪等なので処理は重複しない
  const retrySave = useCallback(() => {
    const hasPending =
      pendingSessionChunksRef.current.length > 0 || pendingSessionTranscriptionsRef.current.length > 0
    const hasUnfinalized = recordingSessionRef.current !== null && stopEndedAtRef.current !== null
    if (!hasPending && !hasUnfinalized) {
      return
    }
    chunkRetryCountRef.current = 0
    chunkFailureLoggedRef.current = false
    permanentSaveBlockRef.current = false
    autoRetryExhaustedRef.current = false
    finalizeRetryCountRef.current = 0
    finalizeErrorLoggedRef.current = false
    if (finalizeRetryTimerRef.current) {
      clearTimeout(finalizeRetryTimerRef.current)
      finalizeRetryTimerRef.current = null
    }
    setSaveHealth('manualRetrying')
    if (hasPending) {
      pumpSessionQueues()
    } else {
      void finalizeStoppedSessionRef.current?.()
    }
  }, [pumpSessionQueues])

  retrySaveRef.current = retrySave

  // 未保存データの明示的な破棄（修正3/4）: 失われるのは未保存のチャンク
  // のみで、保存済みのチャンクとセッションはディスクに残る。
  // 確定（finalize）は行わない —— 不完全な録音を completed として
  // 扱わないためで、セッションは interrupted として残る（A2）。
  // 利用者が破棄を選んだ以上キャプチャを続けても保存されないため、
  // 取り込みが残っていれば止める
  const discardUnsavedRecording = useCallback(async (): Promise<void> => {
    // 連打しても破棄処理は1つだけ（停止処理との直列化を破らない: A3）
    if (discardPromiseRef.current) {
      return discardPromiseRef.current
    }
    // 世代を進める。進行中の停止処理は世代の変化を検出して
    // 共有参照に触らず終えるようになる（A6）
    recordingGenerationRef.current += 1
    const generation = recordingGenerationRef.current
    // 停止と同じ構造にする: 本体を先にローカル変数へ保持し、ref へ登録してから
    // 外側で await する。サービスが解放済みで停止処理も残っていない場合、
    // 本体は同期的に完了しうるが、そのとき IIFE 内の finally は ref への代入より
    // 先に走るため、完了済みプロミスが残り次回以降の破棄が実行されなくなる。
    // 解除は await の後で、自分が登録したプロミスと一致するときだけ行う
    const work = (async (): Promise<void> => {
      try {
        // 録音中・開始中の破棄では、破棄自体が取り込みを止める役割を持つ。
        // 停止と同じ経路に載せるため stopping に進める
        if (phaseRef.current === 'recording' || phaseRef.current === 'starting') {
          setPhase('stopping')
        }
        // 保存待ちの解除: キューとセッション参照を先に空にする。
        // 停止処理が drain を待っている場合、次のポーリングで直ちに抜ける
        if (finalizeRetryTimerRef.current) {
          clearTimeout(finalizeRetryTimerRef.current)
          finalizeRetryTimerRef.current = null
        }
        // 破棄するセッションはこれ以上保存されないため interrupted として
        // 記録し、main 側の削除保護を解除できるようにする（1b-2）。
        // 失敗しても破棄は成立しているため最善 effort でよい
        const discardedSession = recordingSessionRef.current
        if (discardedSession) {
          try {
            await discardedSession.markInterrupted()
          } catch (error) {
            logger.warn('破棄セッションの interrupted 記録に失敗:', error)
          }
        }
        recordingSessionRef.current = null
        stopEndedAtRef.current = null
        pendingSessionChunksRef.current = []
        pendingSessionTranscriptionsRef.current = []
        pendingChunkBytesRef.current = 0
        chunkRetryCountRef.current = 0
        chunkFailureLoggedRef.current = false
        permanentSaveBlockRef.current = false
        autoRetryExhaustedRef.current = false
        autoStopTriggeredRef.current = false
        finalizeRetryCountRef.current = 0
        finalizeErrorLoggedRef.current = false
        syncPendingSaveState()

        // サービスマップは先に切り離す。停止中でなければ自分で止め、
        // 停止処理が進行中ならサービス停止はそちらに任せて二重停止しない
        const services = audioWorkletServicesRef.current
        audioWorkletServicesRef.current = new Map()
        const inFlightStop = stopPromiseRef.current
        if (!inFlightStop) {
          for (const [, service] of services) {
            try {
              await service.stop()
            } catch (error) {
              logger.warn('破棄時の録音サービス停止に失敗:', error)
            }
          }
        } else {
          // 停止処理と直列化する。参照は既に空なので drain 待ちは
          // 直ちに抜け、世代が変わっているため共有参照には触れず終わる
          await inFlightStop
        }

        // 待っている間に新しい録音が始まっていたら、共有参照は
        // 新しい世代のものなので触らず終える
        if (generation !== recordingGenerationRef.current) {
          return
        }
        statsBySourceRef.current = new Map()
        chunkOffsetsBySourceRef.current = new Map()
        chunkSkewBySourceRef.current = new Map()
        recordingStartTimeRef.current = 0
        setRecordingData((prev) => ({ ...prev, audioLevel: 0 }))
        setRecordingFile(null)
        setSaveHealth('ok')
        setPhase('idle')
        addError(
          'recording',
          '未保存の音声を破棄しました。保存済みの部分はセッションとして残っています'
        )
      } catch (error) {
        // 予期しない例外はログに残して呼び出し側へ伝える。
        // ref の解除は外側の finally が全経路で行う
        logger.warn('未保存データの破棄中にエラー:', error)
        throw error
      }
    })()
    discardPromiseRef.current = work
    try {
      await work
    } finally {
      if (discardPromiseRef.current === work) {
        discardPromiseRef.current = null
      }
    }
  }, [addError, syncPendingSaveState])

  // 設定更新
  const updateConfig = useCallback((newConfig: Partial<AdvancedRecordingConfig>) => {
    if (recordingData.isRecording) {
      addError('recording', '録音中は設定を変更できません')
      return
    }

    // 現在の設定を更新
    currentConfigRef.current = {
      recordingSettings: { ...currentConfigRef.current.recordingSettings, ...newConfig.recordingSettings },
      transcriptionSettings: { ...currentConfigRef.current.transcriptionSettings, ...newConfig.transcriptionSettings }
    }

    setRecordingData(prev => ({
      ...prev,
      recordingSettings: { ...prev.recordingSettings, ...newConfig.recordingSettings },
      transcriptionSettings: { ...prev.transcriptionSettings, ...newConfig.transcriptionSettings }
    }))

    logger.info('グローバル録音設定更新', newConfig)
  }, [recordingData.isRecording, addError])

  // チャンクダウンロード
  const downloadChunk = useCallback((chunkId: number) => {
    const chunk = recordingData.chunks.find(c => c.id === chunkId)
    if (!chunk) {
      addError('recording', `チャンク#${chunkId}が見つかりません`)
      return
    }

    const url = URL.createObjectURL(chunk.blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `recording_chunk_${chunkId}.${recordingData.recordingSettings.format}`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)

    logger.info(`チャンク#${chunkId}ダウンロード完了`)
  }, [recordingData.chunks, recordingData.recordingSettings.format, addError])

  // 全チャンク統合ダウンロード（トラック別。WAV はヘッダを再構成する）
  const downloadAllChunks = useCallback(async () => {
    if (recordingData.chunks.length === 0) {
      addError('recording', 'ダウンロード可能なチャンクがありません')
      return
    }

    const format = recordingData.recordingSettings.format
    const mimeType = format === 'mp3' ? 'audio/mp3' : 'audio/wav'

    // separate 録音では複数ソースのチャンクが混在するため
    // sourceId ごとに分けて結合する（混ぜると破損する）
    const bySource = new Map<string, typeof recordingData.chunks>()
    for (const chunk of recordingData.chunks) {
      const key = chunk.sourceId ?? 'audio'
      const list = bySource.get(key) ?? []
      list.push(chunk)
      bySource.set(key, list)
    }

    const timestamp = new Date().toISOString()
      .replace(/:/g, '')
      .replace(/\./g, '')
      .replace(/[-T]/g, '_')
      .slice(0, 15) // YYYYMMDD_HHMMSS

    for (const [sourceId, chunks] of bySource) {
      let finalBlob: Blob
      if (format === 'wav') {
        // WAV は各チャンク先頭の RIFF ヘッダを剥がして PCM 連結し
        // data サイズを書き換えたヘッダを付け直す（素連結は破損する）
        const parts = await Promise.all(
          chunks.map(async (chunk) => new Uint8Array(await chunk.blob.arrayBuffer()))
        )
        finalBlob = new Blob([mergeWavParts(parts)], { type: mimeType })
      } else {
        // MP3 はフレーム連結が有効なので素連結でよい
        finalBlob = new Blob(chunks.map((chunk) => chunk.blob), { type: mimeType })
      }

      const suffix = bySource.size > 1 ? `_${sourceId}` : ''
      const url = URL.createObjectURL(finalBlob)
      const a = document.createElement('a')
      a.href = url
      a.download = `recording_${timestamp}${suffix}.${format}`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
    }

    logger.info(`統合ファイルダウンロード完了`, {
      chunksCount: recordingData.chunks.length,
      sources: bySource.size
    })
  }, [recordingData.chunks, recordingData.recordingSettings.format, addError])

  // クリーンアップ（アプリ終了時）
  useEffect(() => {
    return () => {
      for (const service of audioWorkletServicesRef.current.values()) {
        service.stop().catch(error => {
          logger.error('グローバル録音サービスクリーンアップエラー:', error)
        })
      }
    }
  }, [])

  const contextValue: RecordingContextType = {
    // 状態
    recordingData,
    isRecording: recordingData.isRecording,
    phase,
    protectedSessionId,
    isStarting,
    saveHealth,
    transcriptSaveFailures,
    pendingSaveCount,
    pendingSaveBytes,
    saveRecoveredAtMs,
    retrySave,
    discardUnsavedRecording,
    startError,
    startErrorKind,
    clearStartError,
    recordingFile,

    // アクション
    startRecording,
    stopRecording,
    updateConfig,

    // ヘルパー
    getChunkById: (id: number) => recordingData.chunks.find(c => c.id === id),
    getTotalDuration: () => recordingData.duration,
    getTotalDataSize: () => recordingData.stats.totalDataSize,
    getChunksCount: () => recordingData.chunks.length,
    getErrorsCount: () => recordingData.errors.length,
    getTranscriptionCount: () => recordingData.chunks.reduce((n, c) => (c.transcriptionText ? n + 1 : n), 0),
    hasTranscriptionData: () => recordingData.chunks.some(c => c.transcriptionText && c.transcriptionText.trim()),

    // ダウンロード機能
    downloadChunk,
    downloadAllChunks
  }

  return (
    <RecordingContext.Provider value={contextValue}>
      {children}
    </RecordingContext.Provider>
  )
}

// RecordingContextの使用フック
export const useRecordingContext = (): RecordingContextType => {
  const context = useContext(RecordingContext)
  if (!context) {
    throw new Error('useRecordingContext must be used within RecordingProvider')
  }
  return context
}
