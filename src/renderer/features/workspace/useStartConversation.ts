import { useCallback } from 'react'
import { useRecordingContext, AdvancedRecordingConfig } from '@renderer/features/recording/RecordingContext'
import { useSettings, type UserPreferences } from '@renderer/features/settings/SettingsContext'
import { DEFAULT_TRANSCRIPTION_ENGINE, TRANSCRIPTION_ENGINES } from '@shared/speechCpp'
import { normalizeTranscriptionLanguage } from '@shared/languages'
import { useWorkspace, SourceChoice } from './WorkspaceContext'

/** UI の音源選択 → 録音パイプラインのソース指定 */
const SOURCE_MAP: Record<SourceChoice, AdvancedRecordingConfig['recordingSettings']['source']> = {
  microphone: 'microphone',
  desktop: 'desktop',
  both: 'separate'
}

/** ユーザー設定・音源選択から録音開始設定を組み立てる（副作用なし） */
export const buildStartConfig = (
  settings: UserPreferences,
  sourceChoice: SourceChoice,
  micDeviceId: string | null
): AdvancedRecordingConfig => {
  const deviceId = micDeviceId ?? settings.recording.microphone.deviceId
  const engine = settings.transcription.engine ?? DEFAULT_TRANSCRIPTION_ENGINE
  return {
    recordingSettings: {
      source: SOURCE_MAP[sourceChoice],
      // 'default' は getUserMedia の exact 制約に使えないため未指定にする
      deviceId: deviceId === 'default' ? undefined : deviceId,
      chunkSize: 64,
      chunkDuration: 3.0,
      chunkSizeMode: 'silence',
      format: 'mp3'
    },
    transcriptionSettings: {
      enabled: true,
      serverUrl: 'ws://localhost:8770',
      language: normalizeTranscriptionLanguage(settings.transcription.language),
      engine,
      model: engine === TRANSCRIPTION_ENGINES.SPEECH_CPP
        ? settings.transcription.speechCppModel
        : settings.transcription.model
    }
  }
}

/**
 * 「● 新しい会話」: 設定の既定値で即録音開始する。
 * 既定値は SettingsContext から組み立てる（旧 MainControlPanel の
 * ハードコード既定値の置き換え。plan §5）。
 */
export const useStartConversation = (): (() => Promise<void>) => {
  const { settings } = useSettings()
  const { startRecording } = useRecordingContext()
  const { sourceChoice, micDeviceId, select, refreshConversations } = useWorkspace()

  return useCallback(
    async () => {
      try {
        const sessionId = await startRecording(buildStartConfig(settings, sourceChoice, micDeviceId))
        // 録音中アイテムを左ペインへ出し、ライブビューを選択状態にする
        // （一覧は session.json 作成済みのため refresh で即座に現れる）
        refreshConversations()
        if (sessionId) {
          select({ kind: 'session', sessionId })
        }
      } catch {
        // 失敗メッセージは RecordingContext.startError に格納済み（バナー表示）
      }
    },
    [settings, startRecording, sourceChoice, micDeviceId, select, refreshConversations]
  )
}
