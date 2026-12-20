import React from 'react'

/**
 * ノートカード（引用/メモ）の共通部品: アクションボタン・DnD・時刻フォーマット
 */

export const pad2 = (n: number): string => String(n).padStart(2, '0')

/** m:ss 形式（録音中メモの関連時刻表示用） */
export const formatSeconds = (seconds: number): string => {
  const total = Math.max(0, Math.round(seconds))
  return `${Math.floor(total / 60)}:${pad2(total % 60)}`
}

interface CardActionProps {
  readOnly: boolean
  onMove: (dir: -1 | 1) => void
  onDuplicate: () => void
  onRemove: () => void
}

/** ホバー/フォーカス時に出す並べ替え・複製・削除ボタン */
export const CardActions: React.FC<CardActionProps & { testPrefix: string }> = ({
  readOnly,
  onMove,
  onDuplicate,
  onRemove,
  testPrefix
}) => {
  if (readOnly) return null
  return (
    <span className="cactions">
      <button data-testid={`${testPrefix}-up`} title="上へ移動" onClick={() => onMove(-1)}>
        ↑
      </button>
      <button data-testid={`${testPrefix}-down`} title="下へ移動" onClick={() => onMove(1)}>
        ↓
      </button>
      <button data-testid={`${testPrefix}-duplicate`} title="複製" onClick={onDuplicate}>
        複製
      </button>
      <button data-testid={`${testPrefix}-remove`} title="削除" onClick={onRemove}>
        ×
      </button>
    </span>
  )
}

export interface DragProps {
  dragIdRef: React.MutableRefObject<string | null>
  /** ドラッグ中のカード id（半透明表示用） */
  draggingId: string | null
  setDraggingId: (id: string | null) => void
  /** ホバー中のカード位置へ即時移動する（リアルタイム並べ替え） */
  onDragOverCard: (targetId: string, before: boolean) => void
  onDragEnd: () => void
}

/** カードの DnD ハンドラをまとめて作る（リアルタイム移動方式） */
export const useCardDnD = (id: string, readOnly: boolean, drag: DragProps) => {
  const { dragIdRef, setDraggingId, onDragOverCard, onDragEnd } = drag
  return {
    draggable: !readOnly,
    onDragStart: (e: React.DragEvent) => {
      dragIdRef.current = id
      setDraggingId(id)
      e.dataTransfer.effectAllowed = 'move'
    },
    onDragOver: (e: React.DragEvent) => {
      if (!dragIdRef.current || dragIdRef.current === id) return
      e.preventDefault()
      const rect = e.currentTarget.getBoundingClientRect()
      const before = e.clientY < rect.top + rect.height / 2
      onDragOverCard(id, before)
    },
    onDrop: (e: React.DragEvent) => {
      // 移動自体は dragover で済んでいる。デフォルト動作（リンク遷移等）だけ防ぐ
      e.preventDefault()
    },
    onDragEnd
  }
}
