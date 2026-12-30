/**
 * 現在使用中のセッションの保護レジストリ（1b-2）
 *
 * 録音中・停止中・保存確定中のセッションが削除されて原本音声が
 * 失われることを防ぐ。永続化された SessionState には依存しない
 * （読み時正規化やクラッシュで実態とずれるため）——現在のプロセスが
 * 使用しているセッションを main 側で一貫して管理する。
 *
 * 登録と解除は renderer の申告ではなく、既存の録音セッション操作の
 * 責務に沿って行う:
 * - 登録: sessions:create で録音系音源（microphone/desktop/mixed）の
 *   セッションが作られたとき。インポート（imported）は対象外
 * - 解除: sessions:update で state が completed / interrupted に
 *   確定したとき（finalize 完了・明示的な破棄の記録）
 *
 * プロセス内メモリだけで管理するため、異常終了した過去セッションを
 * 永久にロックすることはない（再起動後は空の状態から始まる）。
 */

const protectedSessionIds = new Set<string>()

/** 使用中として保護する */
export function protectSession(sessionId: string): void {
  protectedSessionIds.add(sessionId)
}

/** 使用完了として保護を解除する */
export function releaseSession(sessionId: string): void {
  protectedSessionIds.delete(sessionId)
}

/** 使用中か（削除を拒否すべきか） */
export function isSessionProtected(sessionId: string): boolean {
  return protectedSessionIds.has(sessionId)
}

/** 録音系音源を含むセッションか（インポート専用でないか） */
export function isRecordingSessionSources(
  sources: ReadonlyArray<{ kind: string }>
): boolean {
  return sources.some((s) => s.kind !== 'imported')
}

/** テスト用: レジストリを初期状態に戻す */
export function resetProtectedSessions(): void {
  protectedSessionIds.clear()
}
