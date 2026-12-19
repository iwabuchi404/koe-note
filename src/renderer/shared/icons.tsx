import React from 'react'

/**
 * 共有 SVG アイコン集
 *
 * 文字グリフ（⋯/▶ 等）の代わりに使い、フォント依存のサイズ・位置ズレを防ぐ。
 * すべて currentColor で描画し、親要素の color / font-size に追従する。
 */

interface IconProps {
  /** 幅・高さ（px）。省略時 16 */
  size?: number
}

/** ハンバーガー（アプリケーションメニュー用） */
export const IconMenu: React.FC<IconProps> = ({ size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
    <rect x="2" y="3.5" width="12" height="1.8" rx="0.9" fill="currentColor" />
    <rect x="2" y="7.1" width="12" height="1.8" rx="0.9" fill="currentColor" />
    <rect x="2" y="10.7" width="12" height="1.8" rx="0.9" fill="currentColor" />
  </svg>
)

/** 横三点リーダ（メニュー開閉用） */
export const IconEllipsis: React.FC<IconProps> = ({ size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
    <circle cx="3.2" cy="8" r="1.6" fill="currentColor" />
    <circle cx="8" cy="8" r="1.6" fill="currentColor" />
    <circle cx="12.8" cy="8" r="1.6" fill="currentColor" />
  </svg>
)

/** 再生（三角は視覚重心が円の中心へ来るよう幾何中心より僅かに右寄せ） */
export const IconPlay: React.FC<IconProps> = ({ size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
    <path d="M6 4l7 4-7 4z" fill="currentColor" />
  </svg>
)

/** 一時停止 */
export const IconPause: React.FC<IconProps> = ({ size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
    <path d="M4.5 4h2.2v8H4.5zM9.3 4h2.2v8H9.3z" fill="currentColor" />
  </svg>
)

/** 停止（録音停止用の四角） */
export const IconStop: React.FC<IconProps> = ({ size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
    <rect x="4" y="4" width="8" height="8" rx="1.2" fill="currentColor" />
  </svg>
)

/** 鉛筆（編集） */
export const IconPencil: React.FC<IconProps> = ({ size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
    <path
      d="M11.8 1.9l2.3 2.3-8.3 8.3-3 .8.8-3 8.2-8.4zM10.6 3.1l2.3 2.3"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)
