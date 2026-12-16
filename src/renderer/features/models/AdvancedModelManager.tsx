/**
 * AdvancedModelManager - 詳細設定ビュー（UI-4）
 *
 * エンジン切替セグメント（speech.cpp / Kotoba-Whisper）＋エンジン別モデル一覧。
 * 旧 2 段目タブは廃止し、1 セグメント切替のみ。
 */
import React, { useState } from 'react'
import { TRANSCRIPTION_ENGINES, type TranscriptionEngineId } from '@shared/speechCpp'
import { SpeechCppModelManager } from './SpeechCppModelManager'
import KotobaModelsList from './KotobaModelsList'
import type { UseSpeechCppModelsResult } from './useSpeechCppModels'
import './Models.css'

interface AdvancedModelManagerProps {
  speechCpp: UseSpeechCppModelsResult
  /** 現在適用中のエンジン */
  activeEngine: TranscriptionEngineId
  /** speech.cpp 適用中の spec（engine === 'speech.cpp' のとき） */
  currentSpeechCppSpec: string | null
  /** Kotoba-Whisper 適用中のモデル id（engine === 'faster-whisper' のとき） */
  currentKotobaModel: string | null
  onSelectSpeechCpp: (spec: string) => void
  onSelectKotoba: (modelId: string) => void
  /** 初期表示エンジン（バナーからの誘導用） */
  initialEngine?: TranscriptionEngineId
}

const AdvancedModelManager: React.FC<AdvancedModelManagerProps> = ({
  speechCpp,
  activeEngine,
  currentSpeechCppSpec,
  currentKotobaModel,
  onSelectSpeechCpp,
  onSelectKotoba,
  initialEngine
}) => {
  const [engineTab, setEngineTab] = useState<TranscriptionEngineId>(
    initialEngine ?? activeEngine ?? TRANSCRIPTION_ENGINES.SPEECH_CPP
  )

  return (
    <div>
      <div className="mm-subtabs" role="tablist" aria-label="エンジン切替">
        <button
          type="button"
          role="tab"
          aria-selected={engineTab === TRANSCRIPTION_ENGINES.SPEECH_CPP}
          className={`mm-subtab ${engineTab === TRANSCRIPTION_ENGINES.SPEECH_CPP ? 'active' : ''}`}
          data-testid="engine-tab-speech-cpp"
          onClick={() => setEngineTab(TRANSCRIPTION_ENGINES.SPEECH_CPP)}
        >
          speech.cpp
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={engineTab === TRANSCRIPTION_ENGINES.FASTER_WHISPER}
          className={`mm-subtab ${engineTab === TRANSCRIPTION_ENGINES.FASTER_WHISPER ? 'active' : ''}`}
          data-testid="engine-tab-faster-whisper"
          onClick={() => setEngineTab(TRANSCRIPTION_ENGINES.FASTER_WHISPER)}
        >
          Kotoba-Whisper
        </button>
      </div>

      {engineTab === TRANSCRIPTION_ENGINES.SPEECH_CPP ? (
        <SpeechCppModelManager
          currentModel={activeEngine === TRANSCRIPTION_ENGINES.SPEECH_CPP ? currentSpeechCppSpec : null}
          onSelectModel={onSelectSpeechCpp}
          speechCpp={speechCpp}
        />
      ) : (
        <KotobaModelsList
          currentModel={activeEngine === TRANSCRIPTION_ENGINES.FASTER_WHISPER ? currentKotobaModel : null}
          onSelectModel={onSelectKotoba}
        />
      )}
    </div>
  )
}

export default AdvancedModelManager
