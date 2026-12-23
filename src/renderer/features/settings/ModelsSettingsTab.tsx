/**
 * ModelsSettingsTab - 設定モーダル「モデル」画面（UI-4 本実装）
 *
 * 「かんたん設定」（3 段階プリセット）と「詳細設定」（エンジン・量子化を直接指定）
 * の 2 モード。モデル選択はその場で即時反映される
 * （updateTranscriptionSettings は SettingsContext 経由で localStorage に即永続化される）。
 */
import React, { useState } from 'react'
import { useSettings } from '@renderer/features/settings/SettingsContext'
import {
  DEFAULT_TRANSCRIPTION_ENGINE,
  findMatchingEasyPreset,
  TRANSCRIPTION_ENGINE_LABELS,
  TRANSCRIPTION_ENGINES
} from '@shared/speechCpp'
import { LoggerFactory, LogCategories } from '@renderer/shared/utils/LoggerFactory'
import EasyModelSelector from '@renderer/features/models/EasyModelSelector'
import AdvancedModelManager from '@renderer/features/models/AdvancedModelManager'
import type { UseSpeechCppModelsResult } from '@renderer/features/models/useSpeechCppModels'
import '@renderer/features/models/Models.css'

const logger = LoggerFactory.getLogger(LogCategories.UI_SETTINGS)

interface ModelsSettingsTabProps {
  speechCpp: UseSpeechCppModelsResult
}

const ModelsSettingsTab: React.FC<ModelsSettingsTabProps> = ({ speechCpp }) => {
  const { settings, updateTranscriptionSettings } = useSettings()
  const [mode, setMode] = useState<'easy' | 'advanced'>('easy')

  const engine = settings.transcription.engine ?? DEFAULT_TRANSCRIPTION_ENGINE
  const currentSpec = settings.transcription.speechCppModel

  // 使用中モデルがプリセット外か（カスタムモデル使用中バナーの判定）
  const activeModelSpec = settings.transcription.speechCppModel
  const matchingPreset = findMatchingEasyPreset(engine, activeModelSpec)
  const isCustomModel = matchingPreset === null

  /**
   * モデル適用を 1 箇所に集約。
   * context 更新は localStorage に即時永続化される（SettingsContext の自動保存）
   */
  const applyModel = (modelSpec: string): void => {
    updateTranscriptionSettings({ engine: TRANSCRIPTION_ENGINES.SPEECH_CPP, speechCppModel: modelSpec })
  }

  const openAdvanced = () => {
    setMode('advanced')
  }

  return (
    <div>
      <div className="mm-segment">
        <button
          type="button"
          className={`mm-segment-item ${mode === 'easy' ? 'active' : ''}`}
          data-testid="models-mode-easy"
          onClick={() => setMode('easy')}
        >
          かんたん設定
        </button>
        <button
          type="button"
          className={`mm-segment-item ${mode === 'advanced' ? 'active' : ''}`}
          data-testid="models-mode-advanced"
          onClick={() => openAdvanced()}
        >
          詳細設定
        </button>
      </div>

      {mode === 'easy' && isCustomModel && (
        <div className="mm-banner" data-testid="custom-model-banner">
          <span>
            現在、詳細設定のモデル（{TRANSCRIPTION_ENGINE_LABELS[engine]} · {activeModelSpec}）を使用中です
          </span>
          <button type="button" onClick={() => openAdvanced()}>
            詳細設定を開く
          </button>
        </div>
      )}

      {mode === 'easy' ? (
        <EasyModelSelector
          speechCpp={speechCpp}
          currentSpec={currentSpec}
          onSelectModel={(spec) => applyModel(spec)}
          onGoAdvanced={() => openAdvanced()}
        />
      ) : (
        <AdvancedModelManager
          speechCpp={speechCpp}
          currentSpeechCppSpec={currentSpec}
          onSelectSpeechCpp={(spec) => applyModel(spec)}
        />
      )}
    </div>
  )
}

export default ModelsSettingsTab
