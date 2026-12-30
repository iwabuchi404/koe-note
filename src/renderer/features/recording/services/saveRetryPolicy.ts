/**
 * 保存再試行の制御ポリシー（修正4）。
 * RecordingContext から独立した純粋関数として置き、単体で検証できるようにする。
 *
 * 採用した値と理由:
 * - バックオフ 2s → 5s → 10s(cap): 一時的な障害（ディスクビジー・OS の
 *   一時的なロック）は秒〜数十秒で回復するのが典型で、初期は速く・
 *   継続時はディスクへの負荷を抑える
 * - 自動再試行の上限 20 回（≒3分7秒）: 2+5+10×18 秒。これを超える障害は
 *   空き容量不足やアクセス権のような利用者の対応が必要な恒久障害である
 *   可能性が高く、自動再試行を続けても回復しない。上限後は利用者の
 *   回復操作（手動再試行・破棄）を待つ。保持データは失わない
 */

/** 自動再試行の最大回数（初回の失敗を除く再試行の回数） */
export const MAX_AUTO_RETRY_ATTEMPTS = 20

/** n 回目の再試行（1始まり）までの待ち時間 */
export const retryDelayMs = (attempt: number): number => {
  if (attempt <= 1) return 2000
  if (attempt === 2) return 5000
  return 10000
}

/** 自動再試行の総時間の目安（報告・テスト用） */
export const autoRetryTotalMs = (maxAttempts: number = MAX_AUTO_RETRY_ATTEMPTS): number => {
  let total = 0
  for (let i = 1; i <= maxAttempts; i++) {
    total += retryDelayMs(i)
  }
  return total
}

/** 保存健全性の状態。利用者が区別できる必要がある（A8） */
export type SaveHealth =
  /** 全て保存済み、または保存待ちなし */
  | 'ok'
  /** 一時的な保存失敗で自動再試行中（録音継続・データ保持） */
  | 'retrying'
  /** 利用者の操作による手動再試行の実行中 */
  | 'manualRetrying'
  /** 自動再試行が上限に達した・保持上限で安全停止した・恒久エラー。
   * 利用者の対応（保存先の確認・手動再試行・破棄）が必要 */
  | 'actionRequired'

/** 自動再試行を続けるかどうかの判定 */
export const shouldContinueAutoRetry = (attempt: number): boolean =>
  attempt < MAX_AUTO_RETRY_ATTEMPTS

/** 未保存量の表示用フォーマット（純粋関数） */
export const formatPendingSaveSize = (bytes: number): string => {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)}MB`
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024)}KB`
  }
  return `${bytes}B`
}
