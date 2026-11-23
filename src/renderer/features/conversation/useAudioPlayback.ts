import { useCallback, useEffect, useRef, useState } from 'react'

export type PlaybackRate = 1 | 1.25 | 1.5 | 2
export const PLAYBACK_RATES: readonly PlaybackRate[] = [1, 1.25, 1.5, 2]

/** 再生トラック1本分（separate 録音ではソースごとに1本ずつ保持） */
interface Track {
  audio: HTMLAudioElement
  /** loadedmetadata で確定する実長（未取得は 0） */
  duration: number
  ended: boolean
}

/** 表示位置の基準となる主トラック（最長のもの） */
const pickMainTrack = (tracks: Track[]): Track | undefined =>
  tracks.reduce<Track | undefined>(
    (main, t) => (!main || t.duration > main.duration ? t : main),
    undefined
  )

/**
 * 会話後の音声再生（loadAudioFile → HTMLAudioElement）
 *
 * audioPath が変わるたびに読み直す。position は帯（track）表示に使う。
 * sourceIds が複数（separate 録音）のときはトラックごとに読み込み、
 * 再生/一時停止/シーク/倍速を全要素に同期適用する。
 */
export function useAudioPlayback(
  audioPath: string | null,
  sourceIds?: string[]
): {
  ready: boolean
  /** 音声データ読込中 */
  loading: boolean
  playing: boolean
  position: number
  duration: number
  rate: PlaybackRate
  toggle: () => void
  seek: (seconds: number) => void
  /** 指定秒へシークして再生（一時停止中・停止中どちらからでも開始する） */
  playFrom: (seconds: number) => void
  cycleRate: () => void
} {
  const tracksRef = useRef<Track[]>([])
  const rateRef = useRef<PlaybackRate>(1)
  const [ready, setReady] = useState(false)
  const [loading, setLoading] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [position, setPosition] = useState(0)
  const [duration, setDuration] = useState(0)
  const [rate, setRate] = useState<PlaybackRate>(1)

  // 読み直しのキー（配列の同一性ではなく内容で判定する）
  const sourceKey = sourceIds?.join(',') ?? ''

  useEffect(() => {
    setReady(false)
    setPlaying(false)
    setPosition(0)
    setDuration(0)
    tracksRef.current = []
    if (!audioPath) {
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    const ids = sourceIds && sourceIds.length > 0 ? sourceIds : [undefined]
    const tracks: Track[] = []

    const recomputeDuration = (): void => {
      setDuration(Math.max(0, ...tracks.map((t) => (Number.isFinite(t.duration) ? t.duration : 0))))
    }

    void Promise.all(
      ids.map(async (id) => {
        const dataUrl = await window.electronAPI.loadAudioFile(audioPath, id)
        if (cancelled) return
        const audio = new Audio()
        audio.playbackRate = rateRef.current
        const track: Track = { audio, duration: 0, ended: false }
        tracks.push(track)
        audio.addEventListener('timeupdate', () => {
          const main = pickMainTrack(tracks)
          setPosition(main ? main.audio.currentTime : audio.currentTime)
        })
        audio.addEventListener('loadedmetadata', () => {
          track.duration = audio.duration
          recomputeDuration()
        })
        audio.addEventListener('ended', () => {
          track.ended = true
          // 短いトラックが先に終わっても全トラック終了まで再生扱いを続ける
          if (tracks.every((t) => t.ended)) setPlaying(false)
        })
        audio.src = dataUrl
      })
    )
      .then(() => {
        if (cancelled) return
        tracksRef.current = tracks
        setLoading(false)
        setReady(true)
      })
      .catch(() => {
        if (cancelled) return
        setLoading(false)
        setReady(false)
      })

    return () => {
      cancelled = true
      tracks.forEach((t) => t.audio.pause())
      tracksRef.current = []
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audioPath, sourceKey])

  const toggle = useCallback(() => {
    const tracks = tracksRef.current
    if (tracks.length === 0) return
    if (playing) {
      tracks.forEach((t) => t.audio.pause())
      setPlaying(false)
    } else {
      tracks.forEach((t) => {
        t.ended = false
        void t.audio.play()
      })
      setPlaying(true)
    }
  }, [playing])

  const seek = useCallback((seconds: number) => {
    tracksRef.current.forEach((t) => {
      t.ended = false
      // トラックごとの実長内にクランプする
      t.audio.currentTime = t.duration > 0 ? Math.min(seconds, t.duration) : seconds
    })
    setPosition(seconds)
  }, [])

  const playFrom = useCallback(
    (seconds: number) => {
      const tracks = tracksRef.current
      if (tracks.length === 0) return
      seek(seconds)
      if (!playing) {
        tracks.forEach((t) => {
          t.ended = false
          void t.audio.play()
        })
        setPlaying(true)
      }
    },
    [seek, playing]
  )

  const cycleRate = useCallback(() => {
    setRate((current) => {
      const next = PLAYBACK_RATES[(PLAYBACK_RATES.indexOf(current) + 1) % PLAYBACK_RATES.length]
      rateRef.current = next
      tracksRef.current.forEach((t) => {
        t.audio.playbackRate = next
      })
      return next
    })
  }, [])

  return { ready, loading, playing, position, duration, rate, toggle, seek, playFrom, cycleRate }
}

/** 入力欄にフォーカスがあるか（ショートカットを抑制する判定用） */
const isEditableTarget = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  target.closest('input, textarea, select, [contenteditable="true"]') !== null

/**
 * 再生のキーボードショートカット（会話後ビューのマウント中のみ有効）
 * Space=再生/一時停止、←/→=±5秒シーク。入力欄フォーカス中は無効。
 */
export function usePlaybackShortcuts({
  ready,
  position,
  totalSec,
  toggle,
  seek
}: {
  ready: boolean
  position: number
  totalSec: number
  toggle: () => void
  seek: (seconds: number) => void
}): void {
  useEffect(() => {
    if (!ready) return
    const onKeyDown = (e: KeyboardEvent): void => {
      if (isEditableTarget(e.target)) return
      if (e.key === ' ') {
        e.preventDefault()
        toggle()
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault()
        seek(Math.max(0, position - 5))
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        seek(Math.min(totalSec, position + 5))
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [ready, position, totalSec, toggle, seek])
}
