/**
 * インストール済みモデルステータス表示コンポーネント
 */

import React, { useState } from 'react'
import { ModelInfo } from './ModelTypes'
import './ModelStatus.css'

interface ModelStatusProps {
  installedModels: ModelInfo[]
  currentModel?: string
  onModelSelect?: (modelId: string) => void
  onModelRemoved?: () => void
  onError?: (error: string) => void
  isLoading: boolean
}

export const ModelStatus: React.FC<ModelStatusProps> = ({
  installedModels,
  currentModel,
  onModelSelect,
  onModelRemoved,
  onError,
  isLoading
}) => {
  // 削除のインライン確認対象モデル
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null)

  const handleModelSelect = (modelId: string) => {
    onModelSelect?.(modelId)
  }

  const handleModelRemove = async (modelId: string) => {
    setConfirmRemoveId(null)
    try {
      const { modelDownloadService } = await import('./ModelDownloadService')
      await modelDownloadService.removeModel(modelId)
      onModelRemoved?.()
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Failed to remove model'
      onError?.(errorMessage)
    }
  }

  const formatFileSize = (bytes: number): string => {
    if (bytes === 0) return '0 Bytes'
    const k = 1024
    const sizes = ['Bytes', 'KB', 'MB', 'GB']
    const i = Math.floor(Math.log(bytes) / Math.log(k))
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i]
  }

  if (isLoading) {
    return (
      <div className="model-status">
        <div className="loading">インストール済みモデルを読み込み中…</div>
      </div>
    )
  }

  if (installedModels.length === 0) {
    return (
      <div className="model-status">
        <div className="empty-state">
          <h3>モデルがインストールされていません</h3>
          <p>「ダウンロード」タブからモデルを取得できます。</p>
        </div>
      </div>
    )
  }

  return (
    <div className="model-status">
      <h3>インストール済みモデル（{installedModels.length}）</h3>
      
      <div className="models-grid">
        {installedModels.map((model) => (
          <div 
            key={model.id} 
            className={`model-card ${currentModel === model.id ? 'active' : ''}`}
            onClick={() => handleModelSelect(model.id)}
          >
            <div className="model-card-header">
              <h4>{model.name}</h4>
              {currentModel === model.id && (
                <span className="current-badge">使用中</span>
              )}
            </div>
            
            <div className="model-card-body">
              <p className="model-description">{model.description}</p>
              
              <div className="model-meta">
                <div className="meta-item">
                  <span className="meta-label">サイズ:</span>
                  <span className="meta-value">{model.size}</span>
                </div>
                <div className="meta-item">
                  <span className="meta-label">バージョン:</span>
                  <span className="meta-value">{model.version}</span>
                </div>
                <div className="meta-item">
                  <span className="meta-label">ライセンス:</span>
                  <span className="meta-value">{model.license}</span>
                </div>
                {model.lastUpdated && (
                  <div className="meta-item">
                    <span className="meta-label">更新:</span>
                    <span className="meta-value">
                      {model.lastUpdated.toLocaleDateString()}
                    </span>
                  </div>
                )}
              </div>
            </div>
            
            <div className="model-card-actions">
              <button
                className="btn btn-primary"
                onClick={(e) => {
                  e.stopPropagation()
                  handleModelSelect(model.id)
                }}
                disabled={currentModel === model.id}
              >
                {currentModel === model.id ? '選択中' : '使用する'}
              </button>

              {confirmRemoveId === model.id ? (
                <div className="remove-confirm">
                  <span>削除しますか？</span>
                  <button
                    className="btn btn-secondary"
                    onClick={(e) => {
                      e.stopPropagation()
                      setConfirmRemoveId(null)
                    }}
                  >
                    キャンセル
                  </button>
                  <button
                    className="btn btn-danger"
                    onClick={(e) => {
                      e.stopPropagation()
                      void handleModelRemove(model.id)
                    }}
                  >
                    削除
                  </button>
                </div>
              ) : (
                <button
                  className="btn btn-danger"
                  onClick={(e) => {
                    e.stopPropagation()
                    setConfirmRemoveId(model.id)
                  }}
                >
                  削除
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

