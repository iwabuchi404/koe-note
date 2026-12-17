/**
 * SpeechCppModelManager - speech.cpp モデル一覧（UI-4: 詳細設定）
 *
 * 量子化（NAME:TYPE）選択・フィルタピル・「使用する」ボタンを備えた
 * 1 カード 1 行のコンパクト一覧。状態は共有フック useSpeechCppModels。
 */
import React, { useMemo, useState } from 'react'
import {
  formatSpeechCppModelSpec,
  parseSpeechCppModelSpec,
  type SpeechCppModelInfo
} from '@shared/speechCpp'
import { TRANSCRIPTION_LANGUAGES } from '@shared/languages'
import { useSpeechCppModels, type UseSpeechCppModelsResult } from './useSpeechCppModels'
import './Models.css'

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 MB'
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`
  return `${Math.round(bytes / 1024 ** 2)} MB`
}

const LANGUAGE_SHORT_LABELS: Readonly<Record<string, string>> = Object.fromEntries(
  TRANSCRIPTION_LANGUAGES.map(({ code, label }) => [code, label.split('（')[0]])
)

function formatLanguageBadge(languages: string[]): string | null {
  const list = languages.filter((code) => code && code !== 'any')
  if (list.length === 0) return null
  if (list.length >= 2) return `多言語（${list.length}言語）`
  return LANGUAGE_SHORT_LABELS[list[0]] ?? list[0]
}

type FilterKey = 'all' | 'ja' | 'multi' | 'installed'

const FILTERS: Array<{ key: FilterKey; label: string }> = [
  { key: 'all', label: 'すべて' },
  { key: 'ja', label: '日本語' },
  { key: 'multi', label: '多言語' },
  { key: 'installed', label: '導入済み' }
]

interface SpeechCppModelManagerProps {
  /** engine === 'speech.cpp' のとき適用中の spec */
  currentModel?: string | null
  onSelectModel?: (spec: string) => void
  /** 共有フックの状態（外部から注入。省略時は内部で生成＝単体利用互換） */
  speechCpp?: UseSpeechCppModelsResult
}

export const SpeechCppModelManager: React.FC<SpeechCppModelManagerProps> = ({
  currentModel,
  onSelectModel,
  speechCpp: injected
}) => {
  // 親から状態が注入されている場合は自前の IPC 取得・イベント購読を抑止する
  const own = useSpeechCppModels(!injected)
  const { models, status, error, pulling, pull, cancelPull, remove, clearError } = injected ?? own

  const [filter, setFilter] = useState<FilterKey>('all')
  // 削除のインライン確認対象 spec
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null)
  // 行ごとの量子化選択（model.name → variantType）
  const [variantChoice, setVariantChoice] = useState<Map<string, string>>(new Map())

  const filteredModels = useMemo(() => {
    return models.filter((model) => {
      switch (filter) {
        case 'ja': {
          const langs = model.languages.filter((c) => c && c !== 'any')
          return langs.length === 1 && langs[0] === 'ja'
        }
        case 'multi':
          return model.languages.filter((c) => c && c !== 'any').length >= 2
        case 'installed':
          return model.fetched || model.variants.some((v) => v.fetched)
        default:
          return true
      }
    })
  }, [models, filter])

  if (status === 'loading') {
    return <div className="mm-loading">speech.cpp モデルを確認中…</div>
  }

  if (status === 'unavailable') {
    return (
      <p className="mm-note">
        speech.cpp バイナリが見つかりません。`speech-bin/` への配置か
        SPEECH_CPP_PATH 環境変数の設定が必要です。
      </p>
    )
  }

  /**
   * 行の量子化選択を解決する。
   * 優先順: ユーザー選択 → 使用中 variant → fetched variant → 既定タイプ
   */
  const resolveVariantType = (model: SpeechCppModelInfo): string => {
    const chosen = variantChoice.get(model.name)
    if (chosen && model.variants.some((v) => v.type === chosen)) return chosen
    if (currentModel) {
      const current = parseSpeechCppModelSpec(currentModel)
      if (current.name === model.name) {
        const type = current.type ?? model.type
        if (type && model.variants.some((v) => v.type === type)) return type
      }
    }
    const fetched = model.variants.find((v) => v.fetched)
    if (fetched) return fetched.type
    return model.type ?? model.variants[0]?.type ?? ''
  }

  return (
    <div>
      {error && (
        <div className="mm-error">
          <span>{error}</span>
          <button type="button" onClick={clearError}>×</button>
        </div>
      )}

      <div className="mm-filters">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            className={`mm-filter ${filter === f.key ? 'active' : ''}`}
            data-testid={`filter-${f.key}`}
            onClick={() => setFilter(f.key)}
          >
            {f.label}
          </button>
        ))}
      </div>

      <div className="mm-model-list">
        {filteredModels.map((model) => {
          const variantType = resolveVariantType(model)
          const spec = formatSpeechCppModelSpec(model, variantType || null)
          const variant = model.variants.find((v) => v.type === variantType) ?? null
          const specFetched = variant?.fetched ?? false
          const inUse = currentModel === spec
          const pullProgress = pulling.get(spec)
          const isPulling = pullProgress !== undefined
          const languageBadge = formatLanguageBadge(model.languages)

          return (
            <div key={model.name} className={`mm-model ${inUse ? 'active' : ''}`}>
              <div className="mm-model-info">
                <div className="mm-model-name">{model.label}</div>
                <div className="mm-model-sub">
                  <span>{model.name}</span>
                  {languageBadge && <span>{languageBadge}</span>}
                  {model.nonCommercial && <span>非商用のみ</span>}
                </div>
              </div>

              <div className="mm-model-actions">
                {model.variants.length > 1 && (
                  <select
                    className="mm-variant-select"
                    data-testid={`variant-select-${model.name}`}
                    value={variantType}
                    onChange={(e) =>
                      setVariantChoice((prev) => new Map(prev).set(model.name, e.target.value))
                    }
                  >
                    {model.variants.map((v) => (
                      <option key={v.type} value={v.type}>
                        {v.type} ({formatBytes(v.sizeBytes)}){v.fetched ? ' ✓' : ''}
                      </option>
                    ))}
                  </select>
                )}

                {isPulling ? (
                  <span className="mm-badge">取得中…</span>
                ) : specFetched ? (
                  <>
                    {inUse ? (
                      <span className="mm-badge active">使用中</span>
                    ) : (
                      <button
                        type="button"
                        className="mm-btn mm-btn-primary"
                        onClick={() => onSelectModel?.(spec)}
                      >
                        使用する
                      </button>
                    )}
                    {confirmRemove !== spec && (
                      <button
                        type="button"
                        className="mm-btn mm-btn-danger"
                        disabled={inUse}
                        title={inUse ? '使用中のモデルは削除できません' : undefined}
                        onClick={() => setConfirmRemove(spec)}
                      >
                        削除
                      </button>
                    )}
                  </>
                ) : (
                  <button
                    type="button"
                    className="mm-btn mm-btn-primary"
                    onClick={() => void pull(spec)}
                  >
                    ダウンロード
                  </button>
                )}
              </div>

              {isPulling && (
                <div className="mm-model-drawer" data-testid={`pull-drawer-${model.name}`}>
                  <div className="mm-progress">
                    <div className="mm-progress-bar">
                      <div
                        className="mm-progress-fill"
                        style={{ width: `${Math.max(pullProgress.percent, 0)}%` }}
                      />
                    </div>
                    <div className="mm-progress-details">
                      <span>{pullProgress.percent >= 0 ? `${Math.round(pullProgress.percent)}%` : '取得中…'}</span>
                      {pullProgress.speed !== undefined && <span>{formatBytes(pullProgress.speed)}/s</span>}
                    </div>
                  </div>
                  <button type="button" className="mm-btn" onClick={() => void cancelPull(spec)}>
                    キャンセル
                  </button>
                </div>
              )}

              {!isPulling && specFetched && confirmRemove === spec && (
                <div className="mm-model-drawer">
                  <div className="mm-confirm">
                    <span>削除しますか？</span>
                    <button
                      type="button"
                      className="mm-btn"
                      onClick={() => setConfirmRemove(null)}
                    >
                      キャンセル
                    </button>
                    <button
                      type="button"
                      className="mm-btn mm-btn-danger"
                      onClick={() => {
                        setConfirmRemove(null)
                        void remove(spec)
                      }}
                    >
                      削除
                    </button>
                  </div>
                </div>
              )}
            </div>
          )
        })}
        {filteredModels.length === 0 && (
          <div className="mm-empty">該当するモデルがありません</div>
        )}
      </div>
    </div>
  )
}
