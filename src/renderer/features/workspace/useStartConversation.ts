import { useCallback } from 'react'
import { useRecordingContext, AdvancedRecordingConfig } from '@renderer/features/recording/RecordingContext'
import { useSettings } from '@renderer/features/settings/SettingsContext'
import { useWorkspace, SourceChoice } from './WorkspaceContext'

/** UI の音源選択 → 録音パイプラインのソース指定 */
const SOURCE_MAP: Record<SourceChoice, AdvancedRecordingConfig['recordingSettings']['source']> = {
  microphone: 'microphone',
  desktop: 'desktop',
  both: 'separate'
}

/**
 * 「● 新しい会話」: 設定の既定値で即録音開始する。
 * 既定値は SettingsContext から組み立てる（旧 MainControlPanel の
 * ハードコード既定値の置き換え。plan §5）。
 */
export const useStartConversation = (): (() => Promise<void>) => {
  const { settings } = useSettings()
  const { startRecording } = useRecordingContext()
  const { sourceChoice, micDeviceId } = useWorkspace()

  return useCallback(async () => {
    const deviceId = micDeviceId ?? settings.recording.microphone.deviceId
    const config: AdvancedRecordingConfig = {
      recordingSettings: {
        source: SOURCE_MAP[sourceChoice],
        // 'default' は getUserMedia の exact 制約に使えないため未指定にする
        deviceId: deviceId === 'default' ? undefined : deviceId,
        chunkSize: 64,
        chunkDuration: 3.0,
        chunkSizeMode: 'duration',
        format: 'mp3'
      },
      transcriptionSettings: {
        enabled: true,
        serverUrl: 'ws://localhost:8770',
        language: (settings.transcription.language === 'en' || settings.transcription.language === 'auto'
          ? settings.transcription.language
          : 'ja') as 'ja' | 'en' | 'auto',
        model: settings.transcription.model
      }
    }
    await startRecording(config)
  }, [settings, startRecording, sourceChoice, micDeviceId])
}
