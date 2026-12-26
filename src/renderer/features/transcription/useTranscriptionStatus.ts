import { useEffect, useRef, useState } from 'react'
import type { TranscriptionJob } from '@shared/transcriptionJob'
import {
  isSpeechCppModelFetched,
  TRANSCRIPTION_ENGINES,
  type SpeechCppModelInfo
} from '@shared/speechCpp'

/** 文字起こしの健全性（StatusBar 左端の状態表示用） */
export type TranscriptionHealth =
  | 'checking'
  | 'ok'
  | 'server-stopped'
  | 'model-missing'

export interface QueueProgress {
  /** 処理中のジョブが全体の何番目か（1始まり） */
  current: number
  /** このバッチのジョブ総数 */
  total: number
}

export interface TranscriptionStatus {
  health: TranscriptionHealth
  /** 実行待ちを含むアクティブな後処理ジョブがあるときだけ値を持つ */
  queue: QueueProgress | null
  /** 話者分離ジョブの進行（ASR のキューとは区別して表示する） */
  diarizeQueue: QueueProgress | null
  /** 直近で失敗した後処理ジョブのエラー短文 */
  jobError: string | null
}

const ACTIVE: ReadonlySet<TranscriptionJob['status']> = new Set(['queued', 'running'])

/**
 * StatusBar の左側表示に必要な状態を集約する。
 * 健全性（speech.cpp モデルの fetch 有無）・後処理キューを1箇所で監視する。
 */
export const useTranscriptionStatus = (engine: string, selectedModel: string): TranscriptionStatus => {
  const [serverRunning, setServerRunning] = useState<boolean | null>(null)
  const [speechCppModels, setSpeechCppModels] = useState<SpeechCppModelInfo[] | null>(null)
  const [jobs, setJobs] = useState<TranscriptionJob[]>([])
  const batchTotalRef = useRef(0)
  const diarizeBatchTotalRef = useRef(0)

  useEffect(() => {
    let disposed = false

    // speech.cpp はジョブ/録音時に遅延起動するため「サーバー停止」は
    // 状態として存在しない。モデルが fetch 済みなら使える
    setServerRunning(true)
    void window.electronAPI.speechCppListModels().then((models) => {
      if (!disposed) setSpeechCppModels(models)
    }).catch(() => {
      // バイナリ未導入など — エンジン自体が使えない → サーバー停止相当
      if (!disposed) {
        setSpeechCppModels([])
        setServerRunning(false)
      }
    })
    void window.electronAPI.transcriptionListJobs().then((list) => {
      if (!disposed) setJobs(list)
    }).catch(() => undefined)

    const unsubJob = window.electronAPI.onTranscriptionJobUpdate((updated) => {
      setJobs((prev) => {
        const idx = prev.findIndex((j) => j.id === updated.id)
        if (idx < 0) return [...prev, updated]
        const next = prev.slice()
        next[idx] = updated
        return next
      })
    })
    return () => {
      disposed = true
      unsubJob()
    }
  }, [engine])

  // 話者分離ジョブは ASR とは別の進行として数える（「文字起こし中」と混ぜない）
  const active = jobs.filter((j) => ACTIVE.has(j.status))
  const activeAsr = active.filter((j) => j.target.type !== 'diarize')
  const activeDiarize = active.filter((j) => j.target.type === 'diarize')

  const progressOf = (
    list: TranscriptionJob[],
    totalRef: React.MutableRefObject<number>
  ): QueueProgress | null => {
    if (list.length === 0) {
      totalRef.current = 0
      return null
    }
    totalRef.current = Math.max(totalRef.current, list.length)
    const running = list.some((j) => j.status === 'running')
    return {
      // まだ running が無い（全部 queued）場合でも表示は 1 始まりにする
      current: Math.max(1, totalRef.current - list.length + (running ? 1 : 0)),
      total: totalRef.current
    }
  }

  const queue = progressOf(activeAsr, batchTotalRef)
  const diarizeQueue = progressOf(activeDiarize, diarizeBatchTotalRef)

  const jobError = [...jobs].reverse().find((j) => j.status === 'failed')?.error ?? null

  let health: TranscriptionHealth = 'checking'
  if (serverRunning !== null && speechCppModels !== null) {
    if (!serverRunning) {
      health = 'server-stopped'
    } else {
      health = isSpeechCppModelFetched(speechCppModels, selectedModel) ? 'ok' : 'model-missing'
    }
  }

  return { health, queue, diarizeQueue, jobError }
}
