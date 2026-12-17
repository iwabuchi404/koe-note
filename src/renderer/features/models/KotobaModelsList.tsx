/**
 * KotobaModelsList - Kotoba-Whisper（faster-whisper）モデル一覧（UI-4: 詳細設定）
 *
 * 旧 ModelManager/ModelDownloader/ModelStatus の 2 段目タブを廃止し、
 * 入手可能モデルと導入済みモデルを 1 リストに統合表示する。
 */
import React, { useCallback, useEffect, useState } from 'react'
import type { ModelInfo } from '@shared/types'
import { modelDownloadService } from './ModelDownloadService'
import { LoggerFactory, LogCategories } from '@renderer/shared/utils/LoggerFactory'
import './Models.css'

const logger = LoggerFactory.getLogger(LogCategories.UI_SETTINGS)

interface KotobaModelsListProps {
  /** engine === 'faster-whisper' のとき適用中のモデル id */
  currentModel?: string | null
  onSelectModel?: (modelId: string) => void
}

interface DownloadState {
  percent: number
  speed?: number
}

const KotobaModelsList: React.FC<KotobaModelsListProps> = ({ currentModel, onSelectModel }) => {
  const [models, setModels] = useState<ModelInfo[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [downloading, setDownloading] = useState<Map<string, DownloadState>>(new Map())
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null)

  const loadModels = useCallback(async () => {
    try {
      const [available, installed] = await Promise.all([
        modelDownloadService.getAvailableModels(),
        modelDownloadService.getInstalledModels()
      ])
      // 入手可能モデルを基準に、導入済みフラグをマージ
      const installedIds = new Set(installed.map((m) => m.id))
      const merged = available.map((m) => ({ ...m, isInstalled: installedIds.has(m.id) }))
      // カタログ外だが導入済みのものも残す
      for (const inst of installed) {
        if (!merged.some((m) => m.id === inst.id)) merged.push({ ...inst, isInstalled: true })
      }
      setModels(merged)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'モデル一覧の取得に失敗しました')
    } finally {
      setIsLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadModels()
  }, [loadModels])

  const handleDownload = async (modelId: string) => {
    setError(null)
    setDownloading((prev) => new Map(prev).set(modelId, { percent: 0 }))
    try {
      await modelDownloadService.downloadModel({
        modelId,
        onProgress: (progress) => {
          setDownloading((prev) =>
            new Map(prev).set(modelId, { percent: progress.progress, speed: progress.speed })
          )
        }
      })
      await loadModels()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ダウンロードに失敗しました')
    } finally {
      setDownloading((prev) => {
        const next = new Map(prev)
        next.delete(modelId)
        return next
      })
    }
  }

  const handleCancel = async (modelId: string) => {
    try {
      await modelDownloadService.cancelDownload(modelId)
    } catch (err) {
      logger.error('ダウンロードの中断に失敗しました', err)
    }
  }

  const handleRemove = async (modelId: string) => {
    setError(null)
    setConfirmRemove(null)
    try {
      await modelDownloadService.removeModel(modelId)
      await loadModels()
    } catch (err) {
      setError(err instanceof Error ? err.message : '削除に失敗しました')
    }
  }

  if (isLoading) {
    return <div className="mm-loading">モデルを確認中…</div>
  }

  return (
    <div>
      {error && (
        <div className="mm-error">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)}>×</button>
        </div>
      )}

      <div className="mm-model-list">
        {models.map((model) => {
          const dl = downloading.get(model.id)
          const isDownloading = dl !== undefined
          const inUse = currentModel === model.id

          return (
            <div key={model.id} className={`mm-model ${inUse ? 'active' : ''}`}>
              <div className="mm-model-info">
                <div className="mm-model-name">{model.name || model.id}</div>
                <div className="mm-model-sub">
                  <span>{model.id}</span>
                  <span>{model.size}</span>
                  {model.license && <span>{model.license}</span>}
                </div>
                {model.description && <div className="mm-model-desc">{model.description}</div>}
              </div>

              <div className="mm-model-actions">
                {isDownloading ? (
                  <span className="mm-badge">取得中…</span>
                ) : model.isInstalled ? (
                  <>
                    {inUse ? (
                      <span className="mm-badge active">使用中</span>
                    ) : (
                      <button
                        type="button"
                        className="mm-btn mm-btn-primary"
                        onClick={() => onSelectModel?.(model.id)}
                      >
                        使用する
                      </button>
                    )}
                    {confirmRemove !== model.id && (
                      <button
                        type="button"
                        className="mm-btn mm-btn-danger"
                        disabled={inUse}
                        title={inUse ? '使用中のモデルは削除できません' : undefined}
                        onClick={() => setConfirmRemove(model.id)}
                      >
                        削除
                      </button>
                    )}
                  </>
                ) : (
                  <button
                    type="button"
                    className="mm-btn mm-btn-primary"
                    onClick={() => void handleDownload(model.id)}
                  >
                    ダウンロード
                  </button>
                )}
              </div>

              {isDownloading && (
                <div className="mm-model-drawer">
                  <div className="mm-progress">
                    <div className="mm-progress-bar">
                      <div className="mm-progress-fill" style={{ width: `${Math.max(dl.percent, 0)}%` }} />
                    </div>
                    <div className="mm-progress-details">
                      <span>{Math.round(dl.percent)}%</span>
                    </div>
                  </div>
                  <button type="button" className="mm-btn" onClick={() => void handleCancel(model.id)}>
                    キャンセル
                  </button>
                </div>
              )}

              {!isDownloading && model.isInstalled && confirmRemove === model.id && (
                <div className="mm-model-drawer">
                  <div className="mm-confirm">
                    <span>削除しますか？</span>
                    <button type="button" className="mm-btn" onClick={() => setConfirmRemove(null)}>
                      キャンセル
                    </button>
                    <button
                      type="button"
                      className="mm-btn mm-btn-danger"
                      onClick={() => void handleRemove(model.id)}
                    >
                      削除
                    </button>
                  </div>
                </div>
              )}
            </div>
          )
        })}
        {models.length === 0 && <div className="mm-empty">モデルが見つかりません</div>}
      </div>
    </div>
  )
}

export default KotobaModelsList
