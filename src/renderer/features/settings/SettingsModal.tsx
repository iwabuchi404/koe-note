/**
 * SettingsModal - 統合設定モーダル（UI-3: 2 ペイン骨格）
 *
 * 左カテゴリナビ（一般 / モデル）＋右コンテンツの 2 ペイン構成。
 * - 一般: 編集は「OK」で確定、「キャンセル」で破棄（従来どおり）
 * - モデル: 選択・ダウンロード・削除はその場で即時反映されるため
 *   フッターは「閉じる」のみ（二重保存を排除）
 *
 * 注意: 初期化 effect の依存は [isOpen] のみ。settings に依存すると
 * モデルタブでの即時反映が一般タブの編集中ローカル状態を巻き戻してしまう。
 */
import { LoggerFactory, LogCategories } from '@renderer/shared/utils/LoggerFactory'
import React, { useState, useEffect, useCallback } from 'react'
import { useSettings, RecordingSettings, DEFAULT_SETTINGS } from '@renderer/features/settings/SettingsContext'
import { modelDownloadService } from '@renderer/features/models/ModelDownloadService'
import { useSpeechCppModels } from '@renderer/features/models/useSpeechCppModels'
import {
  DEFAULT_TRANSCRIPTION_ENGINE,
  TRANSCRIPTION_ENGINE_LABELS,
  TRANSCRIPTION_ENGINES
} from '@shared/speechCpp'
import { normalizeTranscriptionLanguage, type TranscriptionLanguage } from '@shared/languages'
import GeneralSettingsTab from './GeneralSettingsTab'
import ModelsSettingsTab from './ModelsSettingsTab'
import './SettingsModal.css'

import { SettingsError } from './types'

const logger = LoggerFactory.getLogger(LogCategories.UI_SETTINGS)

interface SettingsModalProps {
  isOpen: boolean
  onClose: () => void
  /** 開いたときに表示するタブ（StatusBar からモデル管理を直接開く用途） */
  initialTab?: 'general' | 'models'
}

const SettingsModal: React.FC<SettingsModalProps> = ({ isOpen, onClose, initialTab }) => {
  const {
    settings,
    updateRecordingSettings,
    updateTranscriptionSettings,
    resetToDefaults
  } = useSettings()

  // 一般タブのローカル編集状態（OK 確定まで context に書かない）
  const [localRecordingSettings, setLocalRecordingSettings] = useState<RecordingSettings>(settings.recording)
  const [localLanguage, setLocalLanguage] = useState<TranscriptionLanguage>(normalizeTranscriptionLanguage(settings.transcription.language))
  const [saveFolder, setSaveFolder] = useState<string>('')

  // 保存状態
  const [isSaving, setIsSaving] = useState<boolean>(false)
  const [saveSuccess, setSaveSuccess] = useState<boolean>(false)
  const [validationErrors, setValidationErrors] = useState<SettingsError[]>([])

  // インライン確認（window.confirm の代替）: 'close'=ダウンロード中の閉じる、'reset'=デフォルトに戻す
  const [pendingConfirm, setPendingConfirm] = useState<'close' | 'reset' | null>(null)

  // タブ管理
  const [activeTab, setActiveTab] = useState<'general' | 'models'>(initialTab ?? 'general')

  // speech.cpp モデル共有状態（モデルタブと DL 中閉じ確認の両方で使う）
  const speechCpp = useSpeechCppModels()

  // Kotoba-Whisper 側のダウンロード状態監視
  const [hasActiveDownloads, setHasActiveDownloads] = useState(false)
  const [activeDownloads, setActiveDownloads] = useState<string[]>([])

  useEffect(() => {
    const checkDownloads = () => {
      setHasActiveDownloads(modelDownloadService.hasActiveDownloads())
      setActiveDownloads(modelDownloadService.getActiveDownloads())
    }
    checkDownloads()
    const interval = setInterval(checkDownloads, 1000)
    return () => clearInterval(interval)
  }, [])

  // モーダルが開かれた時だけ初期化する。
  // settings を依存に入れると、モデルタブでの即時反映（context 更新）で
  // 一般タブの編集中ローカル状態が巻き戻るため入れない。
  useEffect(() => {
    if (!isOpen) return
    setLocalRecordingSettings(settings.recording)
    setLocalLanguage(normalizeTranscriptionLanguage(settings.transcription.language))
    setActiveTab(initialTab ?? 'general')
    void window.electronAPI.loadSettings()
      .then((appSettings) => setSaveFolder(appSettings.saveFolder))
      .catch((e) => logger.warn('saveFolder の読み込みに失敗:', e))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen])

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

  // 一般タブの保存（OK）
  const handleSave = async (): Promise<void> => {
    try {
      setIsSaving(true)
      setValidationErrors([])
      setSaveSuccess(false)

      const errors = validateSettings()
      if (errors.length > 0) {
        setValidationErrors(errors)
        setIsSaving(false)
        return
      }

      updateRecordingSettings(localRecordingSettings)
      updateTranscriptionSettings({ language: localLanguage })

      const appSettings = await window.electronAPI.loadSettings()
      await window.electronAPI.saveSettings({ ...appSettings, saveFolder })

      logger.debug('設定を保存しました:', {
        recording: localRecordingSettings,
        language: localLanguage,
        saveFolder
      })

      setSaveSuccess(true)
      setTimeout(() => {
        setSaveSuccess(false)
        onClose()
      }, 1000)
    } catch (error) {
      setValidationErrors([
        {
          field: 'general',
          message: error instanceof Error ? error.message : '設定の保存に失敗しました',
          type: 'unknown'
        }
      ])
      logger.error('設定保存エラー:', error)
    } finally {
      setIsSaving(false)
    }
  }

  // 実際のクローズ処理（確認後に呼ぶ）
  const doCancel = useCallback((): void => {
    setValidationErrors([])
    setSaveSuccess(false)
    setPendingConfirm(null)
    onClose()
  }, [onClose])

  const isDownloading = hasActiveDownloads || speechCpp.hasActivePulls

  // キャンセル/閉じる（ダウンロード中はインライン確認）
  const handleCancel = useCallback((): void => {
    if (isDownloading) {
      setPendingConfirm('close')
      return
    }
    doCancel()
  }, [isDownloading, doCancel])

  // Escape で閉じる
  useEffect(() => {
    if (!isOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleCancel()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isOpen, handleCancel])

  // デフォルトに戻す（確認後に実行）
  const doReset = (): void => {
    setPendingConfirm(null)
    try {
      resetToDefaults()
      // context だけでなく一般タブのローカル編集状態も既定値に戻す
      // （初期化 effect は isOpen 依存のため reset では走らない）
      setLocalRecordingSettings(DEFAULT_SETTINGS.recording)
      setLocalLanguage(normalizeTranscriptionLanguage(DEFAULT_SETTINGS.transcription.language))
      setValidationErrors([])
      logger.debug('設定をデフォルトに戻しました')
    } catch (error) {
      setValidationErrors([
        { field: 'general', message: 'デフォルト設定への復元に失敗しました', type: 'unknown' }
      ])
      logger.error('設定リセットエラー:', error)
    }
  }

  const handleSelectWorkspaceFolder = async () => {
    try {
      const result = await window.electronAPI.selectFolder()
      if (result) setSaveFolder(result)
    } catch (error) {
      logger.error('フォルダ選択エラー:', error)
    }
  }

  if (!isOpen) return null

  // 現在適用中のモデル概要は context のライブ値から出す（モデルタブでの即時反映を写す）
  const engine = settings.transcription.engine ?? DEFAULT_TRANSCRIPTION_ENGINE
  const activeModel = engine === TRANSCRIPTION_ENGINES.SPEECH_CPP
    ? settings.transcription.speechCppModel
    : settings.transcription.model
  const currentModelLabel = `${TRANSCRIPTION_ENGINE_LABELS[engine]} · ${activeModel}`

  return (
    <div className="sm-overlay">
      <div className="sm-modal">
        <div className="sm-header">
          <h2>KoeNote 設定</h2>
          <button className="sm-close" onClick={handleCancel} title="閉じる">
            ✕
          </button>
        </div>

        <div className="sm-body">
          <nav className="sm-nav">
            <button
              className={`sm-navitem ${activeTab === 'general' ? 'active' : ''}`}
              data-testid="settings-nav-general"
              onClick={() => setActiveTab('general')}
            >
              一般
            </button>
            <button
              className={`sm-navitem ${activeTab === 'models' ? 'active' : ''}`}
              data-testid="settings-nav-models"
              onClick={() => setActiveTab('models')}
            >
              モデル
            </button>
          </nav>

          <div className="sm-content">
            {activeTab === 'general' ? (
              <GeneralSettingsTab
                recordingSettings={localRecordingSettings}
                onRecordingChange={setLocalRecordingSettings}
                language={localLanguage}
                onLanguageChange={setLocalLanguage}
                saveFolder={saveFolder}
                onSelectFolder={() => void handleSelectWorkspaceFolder()}
                currentModelLabel={currentModelLabel}
                onGoModels={() => setActiveTab('models')}
                validationErrors={validationErrors}
              />
            ) : (
              <ModelsSettingsTab speechCpp={speechCpp} />
            )}
          </div>
        </div>

        <div className="sm-footer">
          {pendingConfirm && (
            <div className="sm-confirm" data-testid="settings-confirm">
              <span>
                {pendingConfirm === 'close'
                  ? 'モデルのダウンロードが進行中です。閉じてもよろしいですか？'
                  : '設定を初期値に戻しますか？'}
              </span>
              <button
                type="button"
                className="sm-btn sm-btn-sm"
                onClick={() => setPendingConfirm(null)}
              >
                キャンセル
              </button>
              <button
                type="button"
                className="sm-btn sm-btn-primary sm-btn-sm"
                data-testid="settings-confirm-go"
                onClick={() => (pendingConfirm === 'close' ? doCancel() : doReset())}
              >
                {pendingConfirm === 'close' ? '閉じる' : '戻す'}
              </button>
            </div>
          )}
          <div className="sm-actions">
            {activeTab === 'general' ? (
              <>
                <button
                  type="button"
                  onClick={() => setPendingConfirm('reset')}
                  className="sm-btn"
                >
                  デフォルトに戻す
                </button>
                <div className="sm-actions-right">
                  {saveSuccess && <span className="sm-save-success">保存しました</span>}
                  <button type="button" onClick={handleCancel} className="sm-btn">
                    キャンセル
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSave()}
                    className="sm-btn sm-btn-primary"
                    disabled={isSaving}
                  >
                    OK
                  </button>
                </div>
              </>
            ) : (
              <>
                <span />
                <div className="sm-actions-right">
                  <button type="button" onClick={handleCancel} className="sm-btn sm-btn-primary">
                    閉じる
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

export default SettingsModal
