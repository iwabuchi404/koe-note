/**
 * SettingsModal - 統合設定モーダル（UP-1: 即時反映一本化）
 *
 * 左カテゴリナビ（一般 / モデル）＋右コンテンツの 2 ペイン構成。
 * 一般・モデル両タブとも変更は即座に SettingsContext へ反映・永続化される
 * （旧来の「OK 確定 / キャンセル破棄」バッファは廃止。タブ切替や「閉じる」で
 * 変更が無警告消失する不統一を解消する）。
 * フッターは全タブ共通で右端「閉じる」のみ（一般タブは左端に「デフォルトに戻す」）。
 */
import { LoggerFactory, LogCategories } from '@renderer/shared/utils/LoggerFactory'
import React, { useState, useEffect, useCallback, useRef } from 'react'
import { useSettings } from '@renderer/features/settings/SettingsContext'
import { modelDownloadService } from '@renderer/features/models/ModelDownloadService'
import { useSpeechCppModels } from '@renderer/features/models/useSpeechCppModels'
import {
  DEFAULT_TRANSCRIPTION_ENGINE,
  TRANSCRIPTION_ENGINE_LABELS,
  TRANSCRIPTION_ENGINES
} from '@shared/speechCpp'
import { normalizeTranscriptionLanguage, type TranscriptionLanguage } from '@shared/languages'
import type { RecordingSettings } from '@renderer/features/settings/SettingsContext'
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

  // 作業フォルダ表示用（settings.json 側の値。選択時に即保存する）
  const [saveFolder, setSaveFolder] = useState<string>('')
  const [validationErrors, setValidationErrors] = useState<SettingsError[]>([])

  // 「保存しました」控えめインジケータ（約 1.5 秒で自動消去・モーダルは閉じない）
  const [saveSuccess, setSaveSuccess] = useState<boolean>(false)
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const showSaved = useCallback((): void => {
    setSaveSuccess(true)
    if (savedTimerRef.current) clearTimeout(savedTimerRef.current)
    savedTimerRef.current = setTimeout(() => setSaveSuccess(false), 1500)
  }, [])
  useEffect(() => {
    return () => {
      if (savedTimerRef.current) clearTimeout(savedTimerRef.current)
    }
  }, [])

  // インライン確認（window.confirm の代替）: 'close'=ダウンロード中の閉じる、'reset'=デフォルトに戻す
  const [pendingConfirm, setPendingConfirm] = useState<'close' | 'reset' | null>(null)

  // タブ管理
  const [activeTab, setActiveTab] = useState<'general' | 'models'>(initialTab ?? 'general')

  // speech.cpp モデル共有状態（モデルタブと DL 中閉じ確認の両方で使う）
  const speechCpp = useSpeechCppModels()

  // Kotoba-Whisper 側のダウンロード状態監視
  const [hasActiveDownloads, setHasActiveDownloads] = useState(false)

  useEffect(() => {
    const checkDownloads = () => {
      setHasActiveDownloads(modelDownloadService.hasActiveDownloads())
    }
    checkDownloads()
    const interval = setInterval(checkDownloads, 1000)
    return () => clearInterval(interval)
  }, [])

  // モーダルが開かれた時だけ初期化する（タブ復帰と作業フォルダ読込）。
  useEffect(() => {
    if (!isOpen) return
    setActiveTab(initialTab ?? 'general')
    void window.electronAPI.loadSettings()
      .then((appSettings) => setSaveFolder(appSettings.saveFolder))
      .catch((e) => logger.warn('saveFolder の読み込みに失敗:', e))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen])

  // 実際のクローズ処理（確認後に呼ぶ）
  const doCancel = useCallback((): void => {
    setValidationErrors([])
    setPendingConfirm(null)
    onClose()
  }, [onClose])

  const isDownloading = hasActiveDownloads || speechCpp.hasActivePulls

  // 閉じる（ダウンロード中はインライン確認）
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

  // デフォルトに戻す（確認後に実行）。即時反映モデルのため
  // context を戻せば一般タブの表示もそのまま追随する
  const doReset = (): void => {
    setPendingConfirm(null)
    try {
      resetToDefaults()
      setValidationErrors([])
      showSaved()
      logger.debug('設定をデフォルトに戻しました')
    } catch (error) {
      setValidationErrors([
        { field: 'general', message: 'デフォルト設定への復元に失敗しました', type: 'unknown' }
      ])
      logger.error('設定リセットエラー:', error)
    }
  }

  // 即時反映ハンドラ（一般タブ）
  const handleRecordingChange = (next: RecordingSettings): void => {
    updateRecordingSettings(next)
    showSaved()
  }

  const handleLanguageChange = (language: TranscriptionLanguage): void => {
    updateTranscriptionSettings({ language })
    showSaved()
  }

  // 作業フォルダ: 選択されたら即座に settings.json へ保存する
  const handleSelectWorkspaceFolder = async (): Promise<void> => {
    try {
      const result = await window.electronAPI.selectFolder()
      if (!result) return
      const appSettings = await window.electronAPI.loadSettings()
      await window.electronAPI.saveSettings({ ...appSettings, saveFolder: result })
      setSaveFolder(result)
      setValidationErrors([])
      showSaved()
    } catch (error) {
      setValidationErrors([
        {
          field: 'saveFolder',
          message: error instanceof Error ? error.message : '作業フォルダの保存に失敗しました',
          type: 'unknown'
        }
      ])
      logger.error('作業フォルダ選択エラー:', error)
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
    <div
      className="sm-overlay"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleCancel()
      }}
    >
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
                recordingSettings={settings.recording}
                onRecordingChange={handleRecordingChange}
                language={normalizeTranscriptionLanguage(settings.transcription.language)}
                onLanguageChange={handleLanguageChange}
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
              <button
                type="button"
                onClick={() => setPendingConfirm('reset')}
                className="sm-btn"
              >
                デフォルトに戻す
              </button>
            ) : (
              <span />
            )}
            <div className="sm-actions-right">
              {saveSuccess && <span className="sm-save-success">保存しました</span>}
              <button type="button" onClick={handleCancel} className="sm-btn sm-btn-primary">
                閉じる
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

export default SettingsModal
