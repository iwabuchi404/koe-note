/**
 * transcription:connect / sendChunk / disconnect — ライブ文字起こし
 *
 * Phase 2: renderer→WS 直結を廃止し、WS は main 側
 * LiveTranscriptionEngine が保持する。renderer はこの IPC 経由で
 * チャンクを送り、結果は push イベント（transcription:result 等）で受ける。
 *
 * connectionId で複数接続を多重化できる（separate トラック録音で
 * マイク・デスクトップを個別にライブ文字起こしするため）。
 * 未指定時は 'default'（従来どおり単一接続として振る舞う）。
 * 同一 connectionId で再 connect した場合は既存接続を破棄して張り替える。
 */
import type { WebContents } from 'electron'
import type { IpcEvents, LiveTranscriptionChunkRequest } from '@shared/ipcContract'
import type { ChunkTranscriptionProgress, ChunkTranscriptionResult } from '@shared/types'
import { TRANSCRIPTION_ENGINES, DEFAULT_SPEECH_CPP_MODEL, DEFAULT_TRANSCRIPTION_ENGINE } from '@shared/speechCpp'
import { LiveTranscriptionEngine } from '../services/liveTranscription'
import { SpeechCppLiveEngine } from '../services/speechCppLive'
import { getSpeechCppServer } from '../services/speechCppRuntime'
import { writeLog } from '../services/appLog'
import { handle } from './handle'
import type { MainContext } from './context'

const DEFAULT_CONNECTION_ID = 'default'

/** ライブ文字起こしエンジンの共通面（faster-whisper WS / speech.cpp HTTP） */
interface LiveEngine {
  connect(): Promise<boolean>
  sendChunk(chunk: LiveTranscriptionChunkRequest): boolean
  disconnect(): void
}

const engines = new Map<string, LiveEngine>()

/** window が生きている時だけ push する（終了後の送信を防ぐ） */
const sendTo = <E extends keyof IpcEvents>(
  sender: WebContents,
  channel: E,
  payload: IpcEvents[E]
): void => {
  if (!sender.isDestroyed()) sender.send(channel, payload)
}

export function registerLiveTranscriptionIpc(ctx: MainContext): void {
  handle('transcription:connect', async (event, serverUrl, language, connectionId, options) => {
    const connId = connectionId ?? DEFAULT_CONNECTION_ID
    // 同一 connectionId の既存接続が残っていれば破棄（録音停止漏れ等の後始末）
    engines.get(connId)?.disconnect()

    const sender = event.sender
    const callbacks = {
      onConnectionChange: (connected: boolean) =>
        sendTo(sender, 'transcription:connection', { connected, connectionId: connId }),
      onChunkResult: (result: ChunkTranscriptionResult) =>
        sendTo(sender, 'transcription:result', { ...result, connectionId: connId }),
      onChunkProgress: (progress: ChunkTranscriptionProgress) =>
        sendTo(sender, 'transcription:progress', { ...progress, connectionId: connId }),
      onError: (message: string) =>
        sendTo(sender, 'transcription:error', { message, connectionId: connId })
    }

    const engineId = options?.engine ?? DEFAULT_TRANSCRIPTION_ENGINE
    if (engineId === TRANSCRIPTION_ENGINES.FASTER_WHISPER) {
      // faster-whisper 利用時のみ Python サーバーを遅延起動する
      await ctx.whisperServer.ensureRunning().catch((error) => {
        writeLog(`Pythonサーバー遅延起動エラー: ${error}`)
      })
    }
    const engine: LiveEngine =
      engineId === TRANSCRIPTION_ENGINES.SPEECH_CPP
        ? new SpeechCppLiveEngine({
            model: options?.model ?? DEFAULT_SPEECH_CPP_MODEL,
            language,
            callbacks,
            server: getSpeechCppServer()
          })
        : new LiveTranscriptionEngine({ serverUrl, language, callbacks })

    engines.set(connId, engine)

    writeLog(`ライブ文字起こし 接続要求: ${serverUrl} (conn=${connId}, engine=${engineId})`)
    return engine.connect()
  })

  handle('transcription:sendChunk', (_event, chunk, connectionId) => {
    // 未接続はエラーではなく「送信できなかった」として false を返す
    // （旧 renderer 実装の sendChunkForTranscription と同じ契約）
    const engine = engines.get(connectionId ?? DEFAULT_CONNECTION_ID)
    if (!engine) return false
    return engine.sendChunk(chunk)
  })

  handle('transcription:disconnect', (_event, connectionId) => {
    const connId = connectionId ?? DEFAULT_CONNECTION_ID
    engines.get(connId)?.disconnect()
    engines.delete(connId)
  })
}

/** アプリ終了時の後始末用 */
export function disposeLiveTranscription(): void {
  for (const engine of engines.values()) {
    engine.disconnect()
  }
  engines.clear()
}
