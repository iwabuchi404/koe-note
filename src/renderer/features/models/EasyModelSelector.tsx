/**
 * EasyModelSelector - かんたん設定ビュー（UI-4）
 *
 * 3 段階プリセットカードで 1 クリック選択。
 * 未導入なら「ダウンロードして使う」→ 完了と同時に自動適用まで完結する。
 */
import React from 'react'
import {
  EASY_MODEL_PRESETS,
  parseSpeechCppModelSpec,
  getSpeechCppVariant,
  type EasyModelPreset
} from '@shared/speechCpp'
import type { UseSpeechCppModelsResult } from './useSpeechCppModels'
import './Models.css'

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 MB'
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`
  return `${Math.round(bytes / 1024 ** 2)} MB`
}

interface EasyModelSelectorProps {
  speechCpp: UseSpeechCppModelsResult
  /** 現在適用中の spec（engine === 'speech.cpp' のとき） */
  currentSpec: string | null
  onSelectModel: (spec: string) => void
  /** speech.cpp 未導入時に詳細設定へ誘導する */
  onGoAdvanced: () => void
}

const EasyModelSelector: React.FC<EasyModelSelectorProps> = ({
  speechCpp,
  currentSpec,
  onSelectModel,
  onGoAdvanced
}) => {
  const { models, status, pulling, pullAndSelect, cancelPull } = speechCpp

  if (status === 'loading') {
    return <div className="mm-loading">モデルを確認中…</div>
  }

  if (status === 'unavailable') {
    return (
      <div>
        <p className="mm-note">
          speech.cpp バイナリが見つかりません。`speech-bin/` への配置か
          SPEECH_CPP_PATH 環境変数の設定が必要です。
        </p>
        <p className="mm-note">
          または
          <button type="button" className="mm-btn" onClick={onGoAdvanced}>
            詳細設定で Kotoba-Whisper を選ぶ
          </button>
        </p>
      </div>
    )
  }

  /** プリセットの実サイズをカタログから引く（未取得時は approxSize にフォールバック） */
  const resolveSize = (preset: EasyModelPreset): string => {
    const { name, type } = parseSpeechCppModelSpec(preset.modelSpec)
    const model = models.find((m) => m.name === name)
    if (!model) return preset.approxSize
    const variant = getSpeechCppVariant(model, type)
    return variant && variant.sizeBytes > 0 ? formatBytes(variant.sizeBytes) : preset.approxSize
  }

  /** プリセット spec が導入済みか（type 指定時はその variant のみ見る） */
  const isFetched = (preset: EasyModelPreset): boolean => {
    const { name, type } = parseSpeechCppModelSpec(preset.modelSpec)
    const model = models.find((m) => m.name === name)
    if (!model) return false
    const variant = getSpeechCppVariant(model, type)
    return variant?.fetched ?? false
  }

  return (
    <div className="mm-preset-list">
      {EASY_MODEL_PRESETS.map((preset) => {
        const inUse = currentSpec === preset.modelSpec
        const fetched = isFetched(preset)
        const pull = pulling.get(preset.modelSpec)
        const isPulling = pull !== undefined

        return (
          <div
            key={preset.id}
            className={`mm-preset ${inUse ? 'active' : ''}`}
            data-testid={`preset-${preset.id}`}
          >
            <div className="mm-preset-info">
              <div className="mm-preset-head">
                <span className="mm-preset-title">{preset.title}</span>
                {inUse ? (
                  <span className="mm-badge active">使用中</span>
                ) : fetched ? (
                  <span className="mm-badge installed">導入済み</span>
                ) : null}
              </div>
              <div className="mm-preset-summary">{preset.summary}</div>
              <div className="mm-preset-meta">
                <span>{preset.modelSpec}</span>
                <span>{preset.languageLabel}</span>
                <span>{resolveSize(preset)}</span>
              </div>
            </div>
            <div className="mm-preset-actions">
              {inUse ? null : isPulling ? (
                <div className="mm-progress">
                  <div className="mm-progress-bar">
                    <div
                      className="mm-progress-fill"
                      style={{ width: `${Math.max(pull.percent, 0)}%` }}
                    />
                  </div>
                  <div className="mm-progress-details">
                    <span>{pull.percent >= 0 ? `${Math.round(pull.percent)}%` : '取得中…'}</span>
                    {pull.speed !== undefined && <span>{formatBytes(pull.speed)}/s</span>}
                  </div>
                  <button
                    type="button"
                    className="mm-btn"
                    onClick={() => void cancelPull(preset.modelSpec)}
                  >
                    キャンセル
                  </button>
                </div>
              ) : fetched ? (
                <button
                  type="button"
                  className="mm-btn mm-btn-primary"
                  onClick={() => onSelectModel(preset.modelSpec)}
                >
                  使用する
                </button>
              ) : (
                <button
                  type="button"
                  className="mm-btn mm-btn-primary"
                  onClick={() => void pullAndSelect(preset.modelSpec, onSelectModel)}
                >
                  ダウンロードして使う
                </button>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}

export default EasyModelSelector
