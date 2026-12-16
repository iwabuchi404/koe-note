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
  TRANSCRIPTION_ENGINES,
  type TranscriptionEngineId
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
  // バナーから詳細設定を開いたときの初期エンジン
  const [advancedInitialEngine, setAdvancedInitialEngine] = useState<TranscriptionEngineId | undefined>(undefined)

  const engine = settings.transcription.engine ?? DEFAULT_TRANSCRIPTION_ENGINE
  const currentSpec = engine === TRANSCRIPTION_ENGINES.SPEECH_CPP
    ? settings.transcription.speechCppModel
    : null
  const currentKotobaModel = engine === TRANSCRIPTION_ENGINES.FASTER_WHISPER
    ? settings.transcription.model
    : null

  // 使用中モデルがプリセット外か（カスタムモデル使用中バナーの判定）
  const activeModelSpec = engine === TRANSCRIPTION_ENGINES.SPEECH_CPP
    ? settings.transcription.speechCppModel
    : settings.transcription.model
  const matchingPreset = findMatchingEasyPreset(engine, activeModelSpec)
  const isCustomModel = matchingPreset === null

  /**
   * モデル適用を 1 箇所に集約。
   * - context 更新は localStorage に即時永続化される（SettingsContext の自動保存）
   * - faster-whisper 選択かつサーバー稼働中ならモデル変更を非ブロッキング依頼
   */
  const applyModel = (nextEngine: TranscriptionEngineId, modelSpec: string): void => {
    if (nextEngine === TRANSCRIPTION_ENGINES.SPEECH_CPP) {
      updateTranscriptionSettings({ engine: nextEngine, speechCppModel: modelSpec })
    } else {
      updateTranscriptionSettings({ engine: nextEngine, model: modelSpec })
      void (async () => {
        try {
          const serverStatus = await window.electronAPI.speechGetServerStatus?.()
          if (serverStatus?.isRunning) {
            await window.electronAPI.speechChangeModel(modelSpec)
          }
        } catch (e) {
          logger.warn('モデル変更要求に失敗しました（後で再試行可）:', e)
        }
      })()
    }
  }

  const openAdvanced = (forEngine?: TranscriptionEngineId) => {
    setAdvancedInitialEngine(forEngine)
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
          onClick={() => openAdvanced(undefined)}
        >
          詳細設定
        </button>
      </div>

      {mode === 'easy' && isCustomModel && (
        <div className="mm-banner" data-testid="custom-model-banner">
          <span>
            現在、詳細設定のモデル（{TRANSCRIPTION_ENGINE_LABELS[engine]} · {activeModelSpec}）を使用中です
          </span>
          <button type="button" onClick={() => openAdvanced(engine)}>
            詳細設定を開く
          </button>
        </div>
      )}

      {mode === 'easy' ? (
        <EasyModelSelector
          speechCpp={speechCpp}
          currentSpec={currentSpec}
          onSelectModel={(spec) => applyModel(TRANSCRIPTION_ENGINES.SPEECH_CPP, spec)}
          onGoAdvanced={() => openAdvanced(TRANSCRIPTION_ENGINES.FASTER_WHISPER)}
        />
      ) : (
        <AdvancedModelManager
          speechCpp={speechCpp}
          activeEngine={engine}
          currentSpeechCppSpec={currentSpec}
          currentKotobaModel={currentKotobaModel}
          onSelectSpeechCpp={(spec) => applyModel(TRANSCRIPTION_ENGINES.SPEECH_CPP, spec)}
          onSelectKotoba={(modelId) => applyModel(TRANSCRIPTION_ENGINES.FASTER_WHISPER, modelId)}
          initialEngine={advancedInitialEngine}
        />
      )}
    </div>
  )
}

export default ModelsSettingsTab
