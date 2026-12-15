import { LoggerFactory, LogCategories } from '@renderer/shared/utils/LoggerFactory'
import React, { useState, useEffect } from 'react'
import { useSettings, RecordingSettings, TranscriptionSettings } from '@renderer/features/settings/SettingsContext'
import { ModelManager } from '@renderer/features/models/ModelManager'
import { SpeechCppModelManager } from '@renderer/features/models/SpeechCppModelManager'
import { modelDownloadService } from '@renderer/features/models/ModelDownloadService'
import {
  listInstalledSpeechCppModels,
  TRANSCRIPTION_ENGINES,
  type TranscriptionEngineId
} from '@shared/speechCpp'
import { TRANSCRIPTION_LANGUAGES, type TranscriptionLanguage } from '@shared/languages'
import './SettingsModal.css'

import { SafeAudioDeviceInfo, SettingsError } from './types'

const logger = LoggerFactory.getLogger(LogCategories.UI_SETTINGS)

interface SettingsModalProps {
  isOpen: boolean
  onClose: () => void
  /** 開いたときに表示するタブ（StatusBar からモデル管理を直接開く用途） */
  initialTab?: 'general' | 'models'
}

/** エンジン変更で model 側の表示も切り替えるため、選択肢はエンジンごとに持つ */
interface ModelOption {
  id: string
  label: string
}

/**
 * 統合設定モーダルコンポーネント
 * アプリケーション全体の設定を集約管理
 */
const SettingsModal: React.FC<SettingsModalProps> = ({ isOpen, onClose, initialTab }) => {
  const {
    settings,
    updateRecordingSettings,
    updateTranscriptionSettings,
    resetToDefaults
  } = useSettings()

  // 型安全なローカル編集状態
  const [localRecordingSettings, setLocalRecordingSettings] = useState<RecordingSettings>(settings.recording)
  const [localTranscriptionSettings, setLocalTranscriptionSettings] = useState<TranscriptionSettings>(settings.transcription)
  // 保存先は AppSettings.saveFolder（settings.json）が正 — UserPreferences には置かない
  const [saveFolder, setSaveFolder] = useState<string>('')

  // 型安全なデバイス管理
  const [availableDevices, setAvailableDevices] = useState<SafeAudioDeviceInfo[]>([])
  const [deviceLoadError, setDeviceLoadError] = useState<SettingsError | null>(null)

  // 設定検証エラー
  const [validationErrors, setValidationErrors] = useState<SettingsError[]>([])

  // 保存状態
  const [isSaving, setIsSaving] = useState<boolean>(false)
  const [saveSuccess, setSaveSuccess] = useState<boolean>(false)

  // インライン確認（window.confirm の代替）: 'close'=ダウンロード中の閉じる、'reset'=デフォルトに戻す
  const [pendingConfirm, setPendingConfirm] = useState<'close' | 'reset' | null>(null)

  // タブ管理
  const [activeTab, setActiveTab] = useState<'general' | 'models'>(initialTab ?? 'general')

  // ダウンロード状態監視
  const [hasActiveDownloads, setHasActiveDownloads] = useState(false)
  const [activeDownloads, setActiveDownloads] = useState<string[]>([])

  // エンジン別の選択可能モデル
  const [installedModels, setInstalledModels] = useState<ModelOption[]>([])
  const [speechCppModels, setSpeechCppModels] = useState<ModelOption[]>([])

  // インストール済みモデル一覧（エンジン別）
  useEffect(() => {
    const load = async () => {
      try {
        const models = await modelDownloadService.getInstalledModels()
        setInstalledModels(models.map(m => ({ id: m.id, label: m.name || m.id })))
      } catch (e) {
        logger.warn('インストール済みモデル取得失敗:', e)
      }
      try {
        const speechModels = await window.electronAPI.speechCppListModels()
        setSpeechCppModels(listInstalledSpeechCppModels(speechModels))
      } catch (e) {
        // バイナリ未導入などは選択肢なしとして扱う
        logger.warn('speech.cpp モデル取得失敗:', e)
        setSpeechCppModels([])
      }
    }
    void load()
  }, [])

  // ダウンロード状態を監視
  useEffect(() => {
    const checkDownloads = () => {
      const hasDownloads = modelDownloadService.hasActiveDownloads()
      const downloads = modelDownloadService.getActiveDownloads()
      setHasActiveDownloads(hasDownloads)
      setActiveDownloads(downloads)
    }

    // 初回チェック
    checkDownloads()

    // 定期的にチェック（1秒間隔）
    const interval = setInterval(checkDownloads, 1000)

    return () => clearInterval(interval)
  }, [])

  // 型安全なデバイス一覧取得
  const getAvailableDevices = async (): Promise<void> => {
    try {
      setDeviceLoadError(null)

      const devices = await navigator.mediaDevices.enumerateDevices()
      const audioInputDevices: SafeAudioDeviceInfo[] = devices
        .filter((device): device is MediaDeviceInfo => device.kind === 'audioinput')
        .map(device => ({
          deviceId: device.deviceId,
          label: device.label || `マイクロフォン ${device.deviceId.slice(0, 8)}`,
          kind: device.kind as 'audioinput',
          groupId: device.groupId
        }))

      setAvailableDevices(audioInputDevices)

    } catch (error) {
      const deviceError: SettingsError = {
        field: 'devices',
        message: error instanceof Error ? error.message : 'デバイス取得に失敗しました',
        type: error instanceof Error && error.name === 'NotAllowedError' ? 'permission' : 'device'
      }

      setDeviceLoadError(deviceError)
      logger.error('デバイス取得エラー:', error)
    }
  }

  // デバイス取得のuseEffect
  useEffect(() => {
    if (isOpen) {
      getAvailableDevices()
    }
  }, [isOpen])

  // モーダルが開かれた時の初期化
  useEffect(() => {
    if (!isOpen) return
    setLocalRecordingSettings(settings.recording)
    setLocalTranscriptionSettings(settings.transcription)
    setActiveTab(initialTab ?? 'general')
    // 保存先は settings.json から都度読む（UserPreferences には無い）
    void window.electronAPI.loadSettings()
      .then(appSettings => setSaveFolder(appSettings.saveFolder))
      .catch(e => logger.warn('saveFolder の読み込みに失敗:', e))
  }, [isOpen, settings, initialTab])

  // 型安全な設定バリデーション
  const validateSettings = (): SettingsError[] => {
    const errors: SettingsError[] = []

    if (!saveFolder.trim()) {
      errors.push({
        field: 'saveFolder',
        message: '作業フォルダを指定してください',
        type: 'validation'
      })
    }

    return errors
  }

  // 型安全な設定保存
  const handleSave = async (): Promise<void> => {
    try {
      setIsSaving(true)
      setValidationErrors([])
      setSaveSuccess(false)

      // 設定バリデーション
      const errors = validateSettings()
      if (errors.length > 0) {
        setValidationErrors(errors)
        setIsSaving(false)
        return
      }

      // SettingsContextに設定を反映
      updateRecordingSettings(localRecordingSettings)
      updateTranscriptionSettings(localTranscriptionSettings)

      // 保存先は settings.json 側（AppSettings）に書く
      const appSettings = await window.electronAPI.loadSettings()
      await window.electronAPI.saveSettings({ ...appSettings, saveFolder })

      // サーバーが起動中かつ選択モデルがインストール済みならモデル変更を依頼
      // （faster-whisper 系のみ。speech.cpp は ensureRunning で遅延切替）
      if (localTranscriptionSettings.engine === TRANSCRIPTION_ENGINES.FASTER_WHISPER) {
        try {
          const installed = await modelDownloadService.getInstalledModels()
          const selectedInstalled = installed.some(m => m.id === localTranscriptionSettings.model)
          const serverStatus = await window.electronAPI.speechGetServerStatus?.()
          if (serverStatus?.isRunning && selectedInstalled) {
            await window.electronAPI.speechChangeModel(localTranscriptionSettings.model)
          }
        } catch (e) {
          logger.warn('モデル変更要求に失敗しました（後で再試行可）:', e)
        }
      }

      logger.debug('設定を保存しました:', {
        recording: localRecordingSettings,
        transcription: localTranscriptionSettings,
        saveFolder
      })

      // 成功通知
      setSaveSuccess(true)
      setTimeout(() => {
        setSaveSuccess(false)
        onClose()
      }, 1000)

    } catch (error) {
      const saveError: SettingsError = {
        field: 'general',
        message: error instanceof Error ? error.message : '設定の保存に失敗しました',
        type: 'unknown'
      }

      setValidationErrors([saveError])
      logger.error('設定保存エラー:', error)
    } finally {
      setIsSaving(false)
    }
  }

  // 実際のクローズ処理（確認後に呼ぶ）
  const doCancel = (): void => {
    // エラー状態をリセット
    setValidationErrors([])
    setDeviceLoadError(null)
    setSaveSuccess(false)
    setPendingConfirm(null)

    // ローカル設定を元に戻す
    setLocalRecordingSettings(settings.recording)
    setLocalTranscriptionSettings(settings.transcription)

    onClose()
  }

  // 型安全なキャンセル処理
  const handleCancel = (): void => {
    // ダウンロード中の場合はフッター内で確認を取る
    if (hasActiveDownloads) {
      setPendingConfirm('close')
      return
    }
    doCancel()
  }

  // 実際のリセット処理（確認後に呼ぶ）
  const doReset = (): void => {
    setPendingConfirm(null)
    try {
      // saveFolder（実データの保存先）はリセット対象外
      resetToDefaults()
      setLocalRecordingSettings(settings.recording)
      setLocalTranscriptionSettings(settings.transcription)
      setValidationErrors([])
      setDeviceLoadError(null)

      logger.debug('設定をデフォルトに戻しました')

    } catch (error) {
      const resetError: SettingsError = {
        field: 'general',
        message: 'デフォルト設定への復元に失敗しました',
        type: 'unknown'
      }

      setValidationErrors([resetError])
      logger.error('設定リセットエラー:', error)
    }
  }

  // 型安全なリセット処理（1回目のクリックは確認表示に切り替える）
  const handleReset = (): void => {
    setPendingConfirm('reset')
  }

  // ワークスペースフォルダ選択
  const handleSelectWorkspaceFolder = async () => {
    try {
      const result = await window.electronAPI.selectFolder()
      if (result) {
        setSaveFolder(result)
      }
    } catch (error) {
      logger.error('フォルダ選択エラー:', error)
    }
  }

  if (!isOpen) return null

  const engine: TranscriptionEngineId = localTranscriptionSettings.engine
  const modelOptions = engine === TRANSCRIPTION_ENGINES.SPEECH_CPP ? speechCppModels : installedModels
  const modelValue = engine === TRANSCRIPTION_ENGINES.SPEECH_CPP
    ? localTranscriptionSettings.speechCppModel
    : localTranscriptionSettings.model

  return (
    <div className="settings-modal-overlay">
      <div className="settings-modal">
        <div className="settings-modal__header">
          <h2>KoeNote 設定</h2>
          <button
            className="settings-modal__close"
            onClick={handleCancel}
            title="閉じる"
          >
            ✕
          </button>
        </div>

        <div className="settings-modal__content">
          {/* タブナビゲーション */}
          <div className="settings-modal__tabs">
            <button
              className={`settings-tab ${activeTab === 'general' ? 'active' : ''}`}
              onClick={() => setActiveTab('general')}
            >
              一般設定
            </button>
            <button
              className={`settings-tab ${activeTab === 'models' ? 'active' : ''}`}
              onClick={() => setActiveTab('models')}
            >
              モデル管理
            </button>
          </div>

          {activeTab === 'general' ? (
            <div className="settings-modal__body">
              {/* 録音設定 */}
              <section className="settings-section">
            <h3>録音設定</h3>

            <div className="settings-item">
              <label htmlFor="mic-device">入力デバイス:</label>
              <select
                id="mic-device"
                value={localRecordingSettings.microphone.deviceId}
                onChange={(e) => {
                  const device = availableDevices.find(d => d.deviceId === e.target.value)
                  setLocalRecordingSettings(prev => ({
                    ...prev,
                    microphone: {
                      deviceId: e.target.value,
                      deviceName: device?.label || 'Unknown Device'
                    }
                  }))
                }}
              >
                <option value="default">既定のマイク</option>
                {availableDevices.map(device => (
                  <option key={device.deviceId} value={device.deviceId}>
                    {device.label || `Device ${device.deviceId.slice(0, 8)}`}
                  </option>
                ))}
              </select>
            </div>
          </section>

          {/* 文字起こし設定 */}
          <section className="settings-section">
            <h3>文字起こし設定</h3>

            <div className="settings-item">
              <label htmlFor="transcription-engine">エンジン:</label>
              <select
                id="transcription-engine"
                value={engine}
                onChange={(e) => setLocalTranscriptionSettings(prev => ({
                  ...prev,
                  engine: e.target.value as TranscriptionEngineId
                }))}
              >
                <option value={TRANSCRIPTION_ENGINES.FASTER_WHISPER}>Kotoba-Whisper</option>
                <option value={TRANSCRIPTION_ENGINES.SPEECH_CPP}>speech.cpp</option>
              </select>
            </div>

            <div className="settings-item">
              <label htmlFor="transcription-model">モデル:</label>
              <select
                id="transcription-model"
                value={modelValue}
                onChange={(e) => setLocalTranscriptionSettings(prev => (
                  engine === TRANSCRIPTION_ENGINES.SPEECH_CPP
                    ? { ...prev, speechCppModel: e.target.value }
                    : { ...prev, model: e.target.value }
                ))}
                disabled={modelOptions.length === 0}
              >
                {modelOptions.length > 0 ? (
                  modelOptions.map(m => (
                    <option key={m.id} value={m.id}>{m.label}</option>
                  ))
                ) : (
                  <option value="" disabled>モデルをダウンロードしてください</option>
                )}
              </select>
              {modelOptions.length === 0 && (
                <div className="settings-hint">モデル管理タブからモデルをダウンロードしてください</div>
              )}
            </div>


            <div className="settings-item">
              <label htmlFor="transcription-language">言語:</label>
              <select
                id="transcription-language"
                value={localTranscriptionSettings.language}
                onChange={(e) => setLocalTranscriptionSettings(prev => ({
                  ...prev,
                  language: e.target.value as TranscriptionLanguage
                }))}
              >
                {TRANSCRIPTION_LANGUAGES.map(language => (
                  <option key={language.code} value={language.code}>
                    {language.label}
                  </option>
                ))}
              </select>
            </div>
          </section>

          {/* 保存設定 */}
          <section className="settings-section">
            <h3>保存設定</h3>

            <div className="settings-item">
              <label htmlFor="workspace-folder">作業フォルダ:</label>
              <div className="folder-input">
                <input
                  type="text"
                  id="workspace-folder"
                  value={saveFolder}
                  readOnly
                />
                <button
                  type="button"
                  onClick={handleSelectWorkspaceFolder}
                  className="btn btn--secondary"
                >
                  参照...
                </button>
              </div>
              <div className="settings-hint">録音・文字起こし結果の保存・読み込み先</div>
            </div>

          </section>

            </div>
          ) : (
            <div className="settings-modal__body">
              <ModelManager
                currentModel={localTranscriptionSettings.model}
                onModelChange={(modelId) => setLocalTranscriptionSettings(prev => ({
                  ...prev,
                  model: modelId,
                  engine: TRANSCRIPTION_ENGINES.FASTER_WHISPER
                }))}
              />
              <SpeechCppModelManager />
            </div>
          )}
        </div>

        <div className="settings-modal__footer">
          {pendingConfirm && (
            <div className="settings-confirm" data-testid="settings-confirm">
              <span>
                {pendingConfirm === 'close'
                  ? `モデルのダウンロードが進行中です（${activeDownloads.join(', ')}）。閉じますか？`
                  : 'すべての設定をデフォルトに戻しますか？'}
              </span>
              <button
                type="button"
                className="btn btn--secondary"
                onClick={() => setPendingConfirm(null)}
              >
                キャンセル
              </button>
              <button
                type="button"
                className="btn btn--primary"
                data-testid="settings-confirm-go"
                onClick={() => (pendingConfirm === 'close' ? doCancel() : doReset())}
              >
                {pendingConfirm === 'close' ? '閉じる' : '戻す'}
              </button>
            </div>
          )}
          <div className="settings-modal__actions">
            <button
              type="button"
              onClick={handleReset}
              className="btn btn--secondary"
            >
              デフォルトに戻す
            </button>
            <div className="settings-modal__main-actions">
              <button
                type="button"
                onClick={handleCancel}
                className="btn btn--secondary"
              >
                キャンセル
              </button>
              <button
                type="button"
                onClick={handleSave}
                className="btn btn--primary"
                disabled={isSaving}
              >
                OK
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

export default SettingsModal
