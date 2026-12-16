/**
 * ModelsSettingsTab - 設定モーダル「モデル」画面（UI-4 で本実装）
 *
 * UI-3 時点では 2 ペイン骨格を通すための暫定実装として、
 * 既存のモデル管理コンポーネントをそのまま配置する。
 */
import React from 'react'
import { ModelManager } from '@renderer/features/models/ModelManager'
import { SpeechCppModelManager } from '@renderer/features/models/SpeechCppModelManager'
import { useSettings } from '@renderer/features/settings/SettingsContext'
import { TRANSCRIPTION_ENGINES } from '@shared/speechCpp'
import type { UseSpeechCppModelsResult } from '@renderer/features/models/useSpeechCppModels'

interface ModelsSettingsTabProps {
  speechCpp: UseSpeechCppModelsResult
}

const ModelsSettingsTab: React.FC<ModelsSettingsTabProps> = () => {
  const { settings, updateTranscriptionSettings } = useSettings()
  return (
    <div>
      <ModelManager
        currentModel={settings.transcription.model}
        onModelChange={(modelId) =>
          updateTranscriptionSettings({
            model: modelId,
            engine: TRANSCRIPTION_ENGINES.FASTER_WHISPER
          })
        }
      />
      <SpeechCppModelManager />
    </div>
  )
}

export default ModelsSettingsTab
