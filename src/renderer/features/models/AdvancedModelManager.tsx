/**
 * AdvancedModelManager - 詳細設定ビュー
 *
 * speech.cpp のモデル一覧（量子化タイプ指定つき）を直接管理する。
 */
import React from 'react'
import { SpeechCppModelManager } from './SpeechCppModelManager'
import type { UseSpeechCppModelsResult } from './useSpeechCppModels'
import './Models.css'

interface AdvancedModelManagerProps {
  speechCpp: UseSpeechCppModelsResult
  /** speech.cpp 適用中の spec */
  currentSpeechCppSpec: string | null
  onSelectSpeechCpp: (spec: string) => void
}

const AdvancedModelManager: React.FC<AdvancedModelManagerProps> = ({
  speechCpp,
  currentSpeechCppSpec,
  onSelectSpeechCpp
}) => {
  return (
    <div>
      <SpeechCppModelManager
        currentModel={currentSpeechCppSpec}
        onSelectModel={onSelectSpeechCpp}
        speechCpp={speechCpp}
      />
    </div>
  )
}

export default AdvancedModelManager
