import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * 会話後の音声再生（loadAudioFile → HTMLAudioElement）
 *
 * audioPath が変わるたびに読み直す。position は帯（track）表示に使う。
 */
export function useAudioPlayback(
  audioPath: string | null,
  sourceId?: string
): {
  ready: boolean
  playing: boolean
  position: number
  duration: number
  toggle: () => void
  seek: (seconds: number) => void
} {
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const [ready, setReady] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [position, setPosition] = useState(0)
  const [duration, setDuration] = useState(0)

  useEffect(() => {
    if (!audioPath) {
      setReady(false)
      return
    }
    let cancelled = false
    setReady(false)
    setPlaying(false)
    setPosition(0)

    const audio = new Audio()
    const onTime = (): void => setPosition(audio.currentTime)
    const onMeta = (): void => setDuration(audio.duration || 0)
    const onEnd = (): void => setPlaying(false)
    audio.addEventListener('timeupdate', onTime)
    audio.addEventListener('loadedmetadata', onMeta)
    audio.addEventListener('ended', onEnd)

    void window.electronAPI
      .loadAudioFile(audioPath, sourceId)
      .then((dataUrl) => {
        if (cancelled) return
        audio.src = dataUrl
        audioRef.current = audio
        setReady(true)
      })
      .catch(() => {
        if (!cancelled) setReady(false)
      })

    return () => {
      cancelled = true
      audio.pause()
      audio.removeEventListener('timeupdate', onTime)
      audio.removeEventListener('loadedmetadata', onMeta)
      audio.removeEventListener('ended', onEnd)
      audioRef.current = null
    }
  }, [audioPath, sourceId])

  const toggle = useCallback(() => {
    const audio = audioRef.current
    if (!audio) return
    if (audio.paused) {
      void audio.play()
      setPlaying(true)
    } else {
      audio.pause()
      setPlaying(false)
    }
  }, [])

  const seek = useCallback((seconds: number) => {
    const audio = audioRef.current
    if (!audio) return
    audio.currentTime = seconds
    setPosition(seconds)
  }, [])

  return { ready, playing, position, duration, toggle, seek }
}
