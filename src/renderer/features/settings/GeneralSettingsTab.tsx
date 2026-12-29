/**
 * GeneralSettingsTab - 設定モーダル「一般」画面（UI-3）
 *
 * 責務を「録音・言語・保存先の既定」に絞る。
 * エンジン・モデルの選択はモデルタブで即時反映するため、ここには
 * 現在のモデル概要と「モデル設定へ」リンクだけを置く。
 */
import React, { useCallback, useEffect, useState } from 'react'
import type { RecordingSettings } from '@renderer/features/settings/SettingsContext'
import { TRANSCRIPTION_LANGUAGES, type TranscriptionLanguage } from '@shared/languages'
import { LoggerFactory, LogCategories } from '@renderer/shared/utils/LoggerFactory'
import type { SafeAudioDeviceInfo, SettingsError } from './types'
import { filterSelectableAudioInputs } from '@renderer/shared/utils/audioDevices'

const logger = LoggerFactory.getLogger(LogCategories.UI_SETTINGS)

interface GeneralSettingsTabProps {
  recordingSettings: RecordingSettings
  onRecordingChange: (next: RecordingSettings) => void
  language: TranscriptionLanguage
  onLanguageChange: (language: TranscriptionLanguage) => void
  saveFolder: string
  onSelectFolder: () => void
  /** 現在適用中のモデル概要（例: speech.cpp · kanaria-v1.0） */
  currentModelLabel: string
  onGoModels: () => void
  validationErrors: SettingsError[]
}

const GeneralSettingsTab: React.FC<GeneralSettingsTabProps> = ({
  recordingSettings,
  onRecordingChange,
  language,
  onLanguageChange,
  saveFolder,
  onSelectFolder,
  currentModelLabel,
  onGoModels,
  validationErrors
}) => {
  const [availableDevices, setAvailableDevices] = useState<SafeAudioDeviceInfo[]>([])
  const [deviceLoadError, setDeviceLoadError] = useState<SettingsError | null>(null)

  const loadDevices = useCallback(async () => {
    try {
      setDeviceLoadError(null)
      const devices = await navigator.mediaDevices.enumerateDevices()
      // UP-1: 'default' / 'communications' の仮想デバイスは除外（二重表示防止）
      const audioInputDevices: SafeAudioDeviceInfo[] = filterSelectableAudioInputs(devices)
        .map((device) => ({
          deviceId: device.deviceId,
          label: device.label || `マイクロフォン ${device.deviceId.slice(0, 8)}`,
          kind: device.kind as 'audioinput',
          groupId: device.groupId
        }))
      setAvailableDevices(audioInputDevices)
    } catch (error) {
      setDeviceLoadError({
        field: 'devices',
        message: error instanceof Error ? error.message : 'デバイス取得に失敗しました',
        type: error instanceof Error && error.name === 'NotAllowedError' ? 'permission' : 'device'
      })
      logger.error('デバイス取得エラー:', error)
    }
  }, [])

  useEffect(() => {
    void loadDevices()
  }, [loadDevices])

  return (
    <div>
      {/* 録音設定 */}
      <section className="sm-section">
        <h3 className="sm-section-title">録音設定</h3>
        <div className="sm-item">
          <label htmlFor="sm-mic-device">デフォルトのマイク</label>
          <div className="sm-row">
            <select
              id="sm-mic-device"
              className="sm-select"
              value={recordingSettings.microphone.deviceId}
              onChange={(e) => {
                const device = availableDevices.find((d) => d.deviceId === e.target.value)
                onRecordingChange({
                  ...recordingSettings,
                  microphone: {
                    deviceId: e.target.value,
                    deviceName: e.target.value === 'default'
                      ? 'システム既定'
                      : (device?.label || 'マイク')
                  }
                })
              }}
            >
              <option value="default">既定のマイク</option>
              {availableDevices.map((device) => (
                <option key={device.deviceId} value={device.deviceId}>
                  {device.label || `Device ${device.deviceId.slice(0, 8)}`}
                </option>
              ))}
              {/* 保存済みデバイスが現在接続されていない場合も選択値が落ちないようフォールバック */}
              {recordingSettings.microphone.deviceId !== 'default' &&
                !availableDevices.some((d) => d.deviceId === recordingSettings.microphone.deviceId) && (
                  <option value={recordingSettings.microphone.deviceId}>
                    {recordingSettings.microphone.deviceName || '以前のマイク'}（未接続）
                  </option>
                )}
            </select>
            <button type="button" className="sm-btn sm-btn-sm" onClick={() => void loadDevices()}>
              更新
            </button>
          </div>
          {deviceLoadError && <div className="sm-error">{deviceLoadError.message}</div>}
          <div className="sm-hint">
            普段の切替はタイトルバーの「新しい会話」横の ▾ メニューから行えます。
          </div>
        </div>
      </section>

      {/* 文字起こし設定 */}
      <section className="sm-section">
        <h3 className="sm-section-title">文字起こし設定</h3>
        <div className="sm-item">
          <label htmlFor="sm-language">言語</label>
          <select
            id="sm-language"
            className="sm-select"
            value={language}
            onChange={(e) => onLanguageChange(e.target.value as TranscriptionLanguage)}
          >
            {TRANSCRIPTION_LANGUAGES.map((lang) => (
              <option key={lang.code} value={lang.code}>
                {lang.label}
              </option>
            ))}
          </select>
        </div>
        <div className="sm-item">
          <label>現在のモデル</label>
          <div className="sm-current-model">
            <span data-testid="general-current-model">{currentModelLabel}</span>
            <button type="button" className="sm-link" onClick={onGoModels}>
              変更…
            </button>
          </div>
        </div>
      </section>

      {/* 保存設定 */}
      <section className="sm-section">
        <h3 className="sm-section-title">保存設定</h3>
        <div className="sm-item">
          <label htmlFor="sm-workspace-folder">作業フォルダ</label>
          <div className="sm-row">
            <input type="text" id="sm-workspace-folder" className="sm-input" value={saveFolder} readOnly />
            <button type="button" className="sm-btn sm-btn-sm" onClick={onSelectFolder}>
              参照…
            </button>
          </div>
          <div className="sm-hint">録音セッション・音声・文字起こし結果の保存・読み込みに使います</div>
          <div className="sm-hint" data-testid="workspace-folder-move-note">
            変更すると今後の保存は新しいフォルダに行います。既存の会話は移動・複製されず以前のフォルダに残るため、一覧には新しいフォルダの内容が表示されます
          </div>
          {validationErrors
            .filter((e) => e.field === 'saveFolder')
            .map((e) => (
              <div key={e.field} className="sm-error">
                {e.message}
              </div>
            ))}
        </div>
      </section>

      {/* ライセンス */}
      <section className="sm-section">
        <h3 className="sm-section-title">このアプリについて</h3>
        <div className="sm-item">
          <button
            type="button"
            className="sm-btn sm-btn-sm"
            data-testid="open-third-party-notices"
            onClick={() => {
              void window.electronAPI.openThirdPartyNotices?.()
            }}
          >
            第三者ライセンス
          </button>
          <div className="sm-hint">同梱ソフトウェアのライセンス一覧（THIRD-PARTY-NOTICES.md）を開きます</div>
        </div>
      </section>
    </div>
  )
}

export default GeneralSettingsTab
