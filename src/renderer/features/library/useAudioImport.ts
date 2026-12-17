import { useCallback, useRef, useState } from 'react'
import { float32ToWav16 } from '@shared/audioFormat'
import { TRANSCRIPTION_ENGINES } from '@shared/speechCpp'
import { enqueueSessionTranscription } from '@renderer/features/transcription/services/PostTranscriptionClient'
import { useSettings } from '@renderer/features/settings/SettingsContext'
import { useWorkspace } from '@renderer/features/workspace/WorkspaceContext'

/**
 * 外部音声ファイルのドラッグ＆ドロップ取り込み（MT-4）
 *
 * Chromium の decodeAudioData が対応する形式（mp3/wav/m4a/aac/ogg/flac 等）は
 * すべてレンダラー側でモノラル WAV に変換してから v2 セッションとして保存する。
 * 保存後は既存の post 清書パイプラインにジョブを投げ、
 * 完了時の自動リロード（ST-2）で本文が表示される。
 */

/** decodeAudioData で扱える可能性がある拡張子（失敗時は decode エラーで検知） */
const ACCEPT_EXTENSIONS = /\.(mp3|wav|m4a|aac|ogg|oga|opus|flac|wma|webm)$/i

const IMPORTED_SOURCE_ID = 'imported'

export type ImportPhase = 'idle' | 'importing' | 'error'

export interface ImportStatus {
  phase: ImportPhase
  message: string | null
}

const fileBaseName = (name: string): string => name.replace(/\.[^.]+$/, '')

/** File → ArrayBuffer（File.arrayBuffer の無い環境では FileReader にフォールバック） */
const readFileBytes = (file: File): Promise<ArrayBuffer> => {
  if (typeof file.arrayBuffer === 'function') return file.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(file)
  })
}

/** 全チャンネルを平均してモノラル Float32 に畳む */
const mixdownToMono = (buffer: AudioBuffer): Float32Array => {
  const frames = buffer.length
  const mono = new Float32Array(frames)
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch)
    for (let i = 0; i < frames; i++) {
      mono[i] += data[i] / buffer.numberOfChannels
    }
  }
  return mono
}

export function useAudioImport(): {
  status: ImportStatus
  acceptsFile: (name: string) => boolean
  /** ドロップされた File 群を順に取り込む。失敗したファイルはエラー表示にする */
  importFiles: (files: Iterable<File>) => Promise<void>
} {
  const { settings } = useSettings()
  const { refreshConversations } = useWorkspace()
  const [status, setStatus] = useState<ImportStatus>({ phase: 'idle', message: null })
  // 同時ドロップの重複実行を防ぐ
  const runningRef = useRef(false)

  const acceptsFile = useCallback(
    (name: string): boolean => ACCEPT_EXTENSIONS.test(name) || name.startsWith('audio/'),
    []
  )

  const importFiles = useCallback(
    async (files: Iterable<File>): Promise<void> => {
      if (runningRef.current) return
      const targets = Array.from(files).filter((f) => acceptsFile(f.name))
      if (targets.length === 0) {
        setStatus({ phase: 'error', message: '対応する音声ファイルがありません' })
        return
      }

      runningRef.current = true
      let audioContext: AudioContext | null = null
      try {
        audioContext = new AudioContext()
        for (const [index, file] of targets.entries()) {
          setStatus({
            phase: 'importing',
            message:
              targets.length > 1
                ? `音声ファイルを取り込んでいます…（${index + 1}/${targets.length}）`
                : '音声ファイルを取り込んでいます…'
          })

          const decoded = await audioContext.decodeAudioData(await readFileBytes(file))
          const wav = float32ToWav16(mixdownToMono(decoded), decoded.sampleRate)
          const startedAt = new Date(file.lastModified).toISOString()
          const endedAt = new Date(file.lastModified + decoded.duration * 1000).toISOString()

          const { id: sessionId } = await window.electronAPI.sessionCreate({
            createdAt: startedAt,
            sources: [
              {
                id: IMPORTED_SOURCE_ID,
                kind: 'imported',
                format: 'wav',
                encoding: {
                  sampleRate: decoded.sampleRate,
                  channels: 1,
                  bitDepth: 16,
                  mp3BitrateKbps: 128
                }
              }
            ],
            meta: { title: fileBaseName(file.name) }
          })
          await window.electronAPI.sessionAppendChunk({
            sessionId,
            sourceId: IMPORTED_SOURCE_ID,
            data: wav.buffer as ArrayBuffer,
            audioOffsetSeconds: 0,
            durationSeconds: decoded.duration,
            recordedAt: startedAt,
            chunkNumber: 1
          })
          await window.electronAPI.sessionUpdate(sessionId, {
            state: 'completed',
            endedAt,
            durationSeconds: decoded.duration
          })

          // 清書ジョブ投入。失敗してもセッション自体は残す
          try {
            const model =
              settings.transcription.engine === TRANSCRIPTION_ENGINES.SPEECH_CPP
                ? settings.transcription.speechCppModel
                : settings.transcription.model
            await enqueueSessionTranscription(
              sessionId,
              IMPORTED_SOURCE_ID,
              settings.transcription.language,
              model,
              settings.transcription.engine
            )
          } catch {
            // ジョブ投入失敗は無視（メニューから後で再文字起こしできる）
          }
          refreshConversations()
        }
        setStatus({ phase: 'idle', message: null })
      } catch (error) {
        setStatus({
          phase: 'error',
          message:
            error instanceof Error
              ? `取り込みに失敗しました: ${error.message}`
              : '取り込みに失敗しました'
        })
      } finally {
        runningRef.current = false
        void audioContext?.close()
      }
    },
    [acceptsFile, refreshConversations, settings.transcription]
  )

  return { status, acceptsFile, importFiles }
}
