import { LoggerFactory, LogCategories } from '@renderer/shared/utils/LoggerFactory'
import React, { createContext, useContext, useState, useEffect, ReactNode } from 'react'
import { DEFAULT_SPEECH_CPP_MODEL, DEFAULT_TRANSCRIPTION_ENGINE, type TranscriptionEngineId } from '@shared/speechCpp'

// 設定の型定義
const logger = LoggerFactory.getLogger(LogCategories.UI_SETTINGS)

export interface RecordingSettings {
  microphone: {
    deviceId: string
    deviceName: string
  }
}

export interface TranscriptionSettings {
  /** ライブ文字起こしに使うエンジン */
  engine: TranscriptionEngineId
  /** faster-whisper 系モデル（engine='faster-whisper' 時に使用） */
  model: string
  /** speech.cpp モデル（engine='speech.cpp' 時に使用） */
  speechCppModel: string
  language: string
}

/**
 * renderer 側が localStorage に持つユーザー設定
 *
 * main プロセスが settings.json で管理する AppSettings（@shared/types）
 * とは別の概念。名前で混同しないよう UserPreferences としている。
 * 保存先フォルダは AppSettings.saveFolder（settings.json）が正で、
 * ここには置かない。
 */
export interface UserPreferences {
  recording: RecordingSettings
  transcription: TranscriptionSettings
}

// コンテキストの型定義
interface SettingsContextType {
  settings: UserPreferences
  updateRecordingSettings: (settings: Partial<RecordingSettings>) => void
  updateTranscriptionSettings: (settings: Partial<TranscriptionSettings>) => void
  resetToDefaults: () => void
  loadSettings: () => Promise<void>
  saveSettings: () => Promise<void>
}

// デフォルト設定
export const DEFAULT_SETTINGS: UserPreferences = {
  recording: {
    microphone: {
      deviceId: 'default',
      deviceName: 'システム既定'
    }
  },
  transcription: {
    engine: DEFAULT_TRANSCRIPTION_ENGINE,
    model: 'kotoba-whisper-v2.0-faster',
    speechCppModel: DEFAULT_SPEECH_CPP_MODEL,
    language: 'ja'
  }
}

// コンテキストの作成
const SettingsContext = createContext<SettingsContextType | null>(null)

// カスタムフック
export const useSettings = (): SettingsContextType => {
  const context = useContext(SettingsContext)
  if (!context) {
    throw new Error('useSettings must be used within a SettingsProvider')
  }
  return context
}

// プロバイダーコンポーネント
interface SettingsProviderProps {
  children: ReactNode
}

export const SettingsProvider: React.FC<SettingsProviderProps> = ({ children }) => {
  const [settings, setSettings] = useState<UserPreferences>(DEFAULT_SETTINGS)

  // 設定の読み込み
  const loadSettings = async () => {
    try {
      // ローカルストレージから設定を読み込み
      // 旧バージョンの保存データはフィールドが足りないことがあるため
      // 既定値に浅くマージする
      const recordingSettings = localStorage.getItem('koeNote_recordingSettings')
      const transcriptionSettings = localStorage.getItem('koeNote_transcriptionSettings')

      const loadedSettings: UserPreferences = {
        recording: {
          ...DEFAULT_SETTINGS.recording,
          ...(recordingSettings ? JSON.parse(recordingSettings) : {})
        },
        transcription: {
          ...DEFAULT_SETTINGS.transcription,
          ...(transcriptionSettings ? JSON.parse(transcriptionSettings) : {})
        }
      }

      setSettings(loadedSettings)
      logger.debug('設定を読み込みました:', loadedSettings)
    } catch (error) {
      logger.error('設定読み込みエラー:', error)
      setSettings(DEFAULT_SETTINGS)
    }
  }

  // 設定の保存
  const saveSettings = async () => {
    try {
      localStorage.setItem('koeNote_recordingSettings', JSON.stringify(settings.recording))
      localStorage.setItem('koeNote_transcriptionSettings', JSON.stringify(settings.transcription))
      
      logger.debug('設定を保存しました:', settings)
    } catch (error) {
      logger.error('設定保存エラー:', error)
    }
  }

  // 初期化時に設定を読み込み
  useEffect(() => {
    loadSettings()
  }, [])

  // 録音設定の更新
  const updateRecordingSettings = (newSettings: Partial<RecordingSettings>) => {
    setSettings(prev => ({
      ...prev,
      recording: { ...prev.recording, ...newSettings }
    }))
  }

  // 文字起こし設定の更新
  const updateTranscriptionSettings = (newSettings: Partial<TranscriptionSettings>) => {
    setSettings(prev => ({
      ...prev,
      transcription: { ...prev.transcription, ...newSettings }
    }))
  }

  // デフォルト設定に戻す（新規参照にして自動保存 effect を発火させる）
  const resetToDefaults = () => {
    setSettings({
      recording: { microphone: { ...DEFAULT_SETTINGS.recording.microphone } },
      transcription: { ...DEFAULT_SETTINGS.transcription }
    })
  }

  // 設定値が変更されたら自動保存
  useEffect(() => {
    if (settings !== DEFAULT_SETTINGS) {
      saveSettings()
    }
  }, [settings])

  const contextValue: SettingsContextType = {
    settings,
    updateRecordingSettings,
    updateTranscriptionSettings,
    resetToDefaults,
    loadSettings,
    saveSettings
  }

  return (
    <SettingsContext.Provider value={contextValue}>
      {children}
    </SettingsContext.Provider>
  )
}

export default SettingsContext