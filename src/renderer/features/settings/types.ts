import type { TranscriptionLanguage } from '@shared/languages'

// 対応言語
export type SupportedLanguage = TranscriptionLanguage

// 型安全なデバイス情報
export interface SafeAudioDeviceInfo {
  deviceId: string
  label: string
  kind: 'audioinput' | 'audiooutput'
  groupId?: string
}

// 設定エラー情報
export interface SettingsError {
  field: string
  message: string
  type: 'validation' | 'device' | 'permission' | 'unknown'
}
