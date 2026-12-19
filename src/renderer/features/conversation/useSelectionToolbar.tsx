import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { SessionMark, SessionMarkKind } from '@shared/session'
import type { ConversationLine } from '@shared/conversation'
import { markForLine } from '@shared/conversation'
import { EXPLAIN_SELECTION_MAX } from '@shared/prompts'
import SelectionToolbar from './SelectionToolbar'

/** ツールバー対象（選択テキスト or 印付き行クリック） */
interface PendingTarget {
  idxs: number[]
  text: string
  rect: { left: number; top: number; width: number }
}

const overlaps = (m: SessionMark, range: { start: number; end: number }): boolean =>
  range.start < m.end && m.start < range.end

interface UseSelectionToolbarOptions {
  lines: ConversationLine[]
  marks: SessionMark[]
  /** false なら印ボタンを出さない（旧形式＝閲覧専用） */
  canMark: boolean
  /** 「解説」押下（text は選択文字列） */
  onExplain: (text: string, idxs: number[]) => void
  /** 印の追加（重なった既存印の置換は呼び出し側で処理） */
  onAddMark: (mark: { kind: SessionMarkKind; start: number; end: number }) => void
  /** 範囲に重なる印の除去 */
  onRemoveMarks: (range: { start: number; end: number }) => void
  /** ラベルなし引用の追加（右ペインのノートへ。未指定ならボタンを出さない） */
  onQuote?: (range: { start: number; end: number }) => void
  /**
   * 印付き行クリック時の「▶ 再生」。指定秒からの再生を呼び出す
   * （再生可能な会話後ビューのみ指定。未指定ならボタンを出さない）
   */
  onPlayFrom?: (seconds: number) => void
}

/**
 * 本文の選択ツールバー（会話後・会話中の共通機構）
 *
 * - テキスト選択 → [解説] [● 重要] [● 決定]（＋対象に印があれば [外す]）
 * - 印付き行クリック → [● 重要] [● 決定] [外す]
 * - bodyRef を .body に付けて使う
 */
export function useSelectionToolbar({
  lines,
  marks,
  canMark,
  onExplain,
  onAddMark,
  onRemoveMarks,
  onQuote,
  onPlayFrom
}: UseSelectionToolbarOptions): {
  bodyRef: React.RefObject<HTMLDivElement>
  handleBodyMouseUp: (e: React.MouseEvent) => void
  toolbar: React.ReactNode
} {
  const bodyRef = useRef<HTMLDivElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  const [pending, setPending] = useState<PendingTarget | null>(null)
  const [barPos, setBarPos] = useState<{ left: number; top: number } | null>(null)

  const hideToolbar = useCallback(() => {
    setPending(null)
    setBarPos(null)
    window.getSelection()?.removeAllRanges()
  }, [])

  // バー位置: 対象 rect の中央上（.main 内座標・画面内にクランプ）
  useLayoutEffect(() => {
    if (!pending || !barRef.current || !bodyRef.current) return
    const hostEl = bodyRef.current.closest('.main')
    if (!hostEl) return
    const host = hostEl.getBoundingClientRect()
    const bar = barRef.current
    const w = bar.offsetWidth
    const left = Math.max(
      8,
      Math.min(pending.rect.left + pending.rect.width / 2 - host.left - w / 2, host.width - w - 8)
    )
    const top = Math.max(4, pending.rect.top - host.top - bar.offsetHeight - 8)
    setBarPos({ left, top })
  }, [pending])

  // バー以外のクリック・本文スクロールで閉じる
  useEffect(() => {
    const onDown = (e: MouseEvent): void => {
      if (!(e.target as HTMLElement).closest('.fbar')) setPending(null)
    }
    const onScroll = (): void => setPending(null)
    document.addEventListener('mousedown', onDown)
    const body = bodyRef.current
    body?.addEventListener('scroll', onScroll)
    return () => {
      document.removeEventListener('mousedown', onDown)
      body?.removeEventListener('scroll', onScroll)
    }
  }, [])

  const handleBodyMouseUp = useCallback(
    (e: React.MouseEvent): void => {
      setTimeout(() => {
        const sel = window.getSelection()
        if (sel && !sel.isCollapsed && sel.rangeCount > 0 && bodyRef.current) {
          const range = sel.getRangeAt(0)
          const lnEls = [...bodyRef.current.querySelectorAll<HTMLElement>('.ln')]
          const idxs = lnEls
            .filter((p) => range.intersectsNode(p))
            .map((p) => Number(p.dataset.i))
          const text = sel.toString().trim().slice(0, EXPLAIN_SELECTION_MAX)
          if (idxs.length > 0 && text) {
            const r = range.getBoundingClientRect()
            setBarPos(null)
            setPending({ idxs, text, rect: { left: r.left, top: r.top, width: r.width } })
            return
          }
        }
        // 選択なし: 印付き行のクリックは印ツールバー、それ以外は閉じる
        const lnEl = (e.target as HTMLElement).closest<HTMLElement>('.ln')
        if (lnEl && canMark) {
          const index = Number(lnEl.dataset.i)
          if (markForLine(lines[index], marks)) {
            const markEl = lnEl.querySelector('mark') ?? lnEl
            const r = markEl.getBoundingClientRect()
            setBarPos(null)
            setPending({
              idxs: [index],
              text: '',
              rect: { left: r.left, top: r.top, width: r.width }
            })
            return
          }
        }
        setPending(null)
      }, 0)
    },
    [lines, marks, canMark]
  )

  const markRange = useCallback(
    (idxs: number[]): { start: number; end: number } => ({
      start: Math.min(...idxs.map((i) => lines[i].start)),
      end: Math.max(...idxs.map((i) => lines[i].end))
    }),
    [lines]
  )

  const hasPendingMark =
    pending !== null && pending.idxs.some((i) => markForLine(lines[i], marks) !== undefined)

  const toolbar = pending ? (
    <SelectionToolbar
      refCb={barRef}
      left={barPos?.left ?? -9999}
      top={barPos?.top ?? -9999}
      showExplain={pending.text.length > 0}
      showUnmark={canMark && hasPendingMark}
      canMark={canMark}
      onPlayFrom={
        // 印付き行クリック（text 空）のときだけ「▶ 再生」を出す
        onPlayFrom && pending.text.length === 0
          ? () => {
              onPlayFrom(markRange(pending.idxs).start)
              hideToolbar()
            }
          : undefined
      }
      onExplain={() => {
        onExplain(pending.text, pending.idxs)
        hideToolbar()
      }}
      onMark={(kind) => {
        onAddMark({ kind, ...markRange(pending.idxs) })
        hideToolbar()
      }}
      onUnmark={() => {
        onRemoveMarks(markRange(pending.idxs))
        hideToolbar()
      }}
      onQuote={
        onQuote
          ? () => {
              onQuote(markRange(pending.idxs))
              hideToolbar()
            }
          : undefined
      }
    />
  ) : null

  return { bodyRef, handleBodyMouseUp, toolbar }
}
