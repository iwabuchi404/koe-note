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
  /** 直近で失敗した後処理ジョブのエラー短文 */
  jobError: string | null
}

const ACTIVE: ReadonlySet<TranscriptionJob['status']> = new Set(['queued', 'running'])

/**
 * StatusBar の左側表示に必要な状態を集約する。
 * 選択エンジンの健全性（faster-whisper: サーバー＋モデル、
 * speech.cpp: モデル fetch 有無）・後処理キューを1箇所で監視する。
 */
export const useTranscriptionStatus = (engine: string, selectedModel: string): TranscriptionStatus => {
  const [serverRunning, setServerRunning] = useState<boolean | null>(null)
  const [installedModels, setInstalledModels] = useState<string[] | null>(null)
  const [speechCppModels, setSpeechCppModels] = useState<SpeechCppModelInfo[] | null>(null)
  const [jobs, setJobs] = useState<TranscriptionJob[]>([])
  const batchTotalRef = useRef(0)

  useEffect(() => {
    let disposed = false

    if (engine === TRANSCRIPTION_ENGINES.SPEECH_CPP) {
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
    } else {
      let autoStartAttempted = false
      const statusPromise = Promise.resolve(window.electronAPI.speechGetServerStatus?.())
        .then((s) => Boolean(s?.isRunning))
        .catch(() => false)
      const modelsPromise = window.electronAPI.getInstalledModels()
        .catch(() => [] as string[])
      void Promise.all([statusPromise, modelsPromise]).then(([running, ids]) => {
        if (disposed) return
        setServerRunning(running)
        setInstalledModels(ids)
        if (running || autoStartAttempted || !ids.includes(selectedModel)) return
        autoStartAttempted = true
        // 手動起動を強いないよう1回だけ非ブロッキングで自動起動を試す
        void window.electronAPI.speechStartServer()
          .then(async () => {
            const s = await window.electronAPI.speechGetServerStatus?.()
            if (!disposed) setServerRunning(Boolean(s?.isRunning))
          })
          .catch(() => undefined)
      })
    }
    void window.electronAPI.transcriptionListJobs().then((list) => {
      if (!disposed) setJobs(list)
    }).catch(() => undefined)

    const unsubServer = window.electronAPI.onSpeechServerStatus((ev) => {
      // external は既存の外部サーバーに接続した状態（利用可能）
      setServerRunning(ev.status === 'running' || ev.status === 'external')
    })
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
      unsubServer()
      unsubJob()
    }
  }, [engine])

  const active = jobs.filter((j) => ACTIVE.has(j.status))
  let queue: QueueProgress | null = null
  if (active.length > 0) {
    batchTotalRef.current = Math.max(batchTotalRef.current, active.length)
    const running = active.some((j) => j.status === 'running')
    queue = {
      // まだ running が無い（全部 queued）場合でも表示は 1 始まりにする
      current: Math.max(1, batchTotalRef.current - active.length + (running ? 1 : 0)),
      total: batchTotalRef.current
    }
  } else {
    batchTotalRef.current = 0
  }

  const jobError = [...jobs].reverse().find((j) => j.status === 'failed')?.error ?? null

  let health: TranscriptionHealth = 'checking'
  if (engine === TRANSCRIPTION_ENGINES.SPEECH_CPP) {
    if (serverRunning !== null && speechCppModels !== null) {
      health = isSpeechCppModelFetched(speechCppModels, selectedModel) ? 'ok' : 'model-missing'
    }
  } else if (serverRunning !== null && installedModels !== null) {
    if (!installedModels.includes(selectedModel)) {
      health = 'model-missing'
    } else if (!serverRunning) {
      health = 'server-stopped'
    } else {
      health = 'ok'
    }
  }

  return { health, queue, jobError }
}
