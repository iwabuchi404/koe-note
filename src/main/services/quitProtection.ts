/**
 * 未保存音声がある場合の終了保護（修正3）
 *
 * renderer が保持する未保存の原本音声はアプリ終了で失われる。
 * 通常の終了操作（Xボタン・Alt+F4・アプリメニュー終了）で黙って
 * 破棄しないよう、未保存の間は close を一度阻止し、利用者に明示して
 * 選択してもらう（A1/A2）。
 *
 * main.ts のウィンドウ close ハンドラから次のように使う:
 *   - close イベントで shouldBlockClose() が true なら preventDefault し、
 *     confirmAndMaybeForceClose を非同期で呼ぶ
 *   - 利用者が破棄を選んだ場合だけ forceClose コールバックが呼ばれ、
 *     forceQuitting が立つため二度目の close は阻止されない
 *
 * ダイアログ表示は依存注入にし、Electron なしで判定ロジックを検証できる
 * ようにする。Phase 1B で終了処理を再設計する際もこのモジュールを
 * そのまま再利用できるよう、状態はここに集約する。
 */

export interface QuitDialogOptions {
  type: 'warning' | 'question'
  title: string
  message: string
  detail?: string
  buttons: string[]
  cancelId: number
  defaultId: number
}

export interface QuitProtectionDeps {
  /** 確認ダイアログを表示し、押されたボタンの index を返す */
  showMessageBox: (options: QuitDialogOptions) => Promise<number>
  log?: (message: string) => void
}

export class QuitProtection {
  /** renderer から同期される「未保存音声が存在するか」 */
  private unsavedAudioPresent = false
  /** 利用者が破棄を明示的に確認したあと true になり、終了を通す */
  private forceQuitting = false
  /** 確認ダイアログの表示中フラグ（二重終了要求で多重表示しない） */
  private promptActive = false

  constructor(private readonly deps: QuitProtectionDeps) {}

  /** renderer の未保存状態を同期する（録音中または未保存チャンクありで true） */
  setUnsavedAudioPresent(present: boolean): void {
    this.unsavedAudioPresent = present
    this.deps.log?.(`未保存音声の終了保護状態: ${present ? 'あり' : 'なし'}`)
  }

  /** テスト・状態表示用 */
  hasUnsavedAudio(): boolean {
    return this.unsavedAudioPresent
  }

  /**
   * close イベントを阻止すべきかどうか。
   * close ハンドラから同期的に呼ぶこと（非同期にすると阻止できない）
   */
  shouldBlockClose(): boolean {
    return this.unsavedAudioPresent && !this.forceQuitting
  }

  /**
   * 終了確認ダイアログを表示し、利用者の選択に応じて強制終了する。
   * close イベントを preventDefault したあとに非同期で呼ぶ。
   *
   * - キャンセル（保存を待つ）: 何もしない。保存処理は継続する
   * - 破棄して終了: 失われる範囲を明示して再確認し、承認なら forceClose を呼ぶ
   * - ダイアログを出す前に保存が完了していた場合は確認なしでそのまま閉じる
   *
   * @returns true なら forceClose が呼ばれた（終了が進行する）
   */
  async confirmAndMaybeForceClose(forceClose: () => void): Promise<boolean> {
    // 二重終了要求: ダイアログ表示中は何もしない
    // （preventDefault は呼び出し側で済んでいるので終了は進まない）
    if (this.promptActive) {
      return false
    }
    // ダイアログを出すまでの間に保存が完了していれば、確認なしで閉じてよい
    if (!this.shouldBlockClose()) {
      forceClose()
      return true
    }
    this.promptActive = true
    try {
      const choice = await this.deps.showMessageBox({
        type: 'warning',
        title: 'KoeNote の終了',
        message: '保存されていない録音データがあります',
        detail:
          '保存が完了する前に終了すると録音の一部が失われます。' +
          '「終了しない」を選ぶと保存処理を継続できます。',
        buttons: ['終了しない（保存を待つ）', '未保存データを破棄して終了'],
        cancelId: 0,
        defaultId: 0
      })
      if (choice !== 1) {
        return false
      }
      // 破棄は通常の終了操作と分け、失われる範囲を明示して再確認する
      // （確認のたびに保存が完了している可能性を再評価する）
      if (!this.shouldBlockClose()) {
        forceClose()
        return true
      }
      const confirm = await this.deps.showMessageBox({
        type: 'warning',
        title: '未保存データの破棄',
        message: '未保存の録音データを破棄して終了しますか？',
        detail:
          '失われるのは保存できていない録音チャンクのみです。' +
          '保存済みの部分はセッションとして残ります。この操作は取り消せません。',
        buttons: ['キャンセル', '破棄して終了'],
        cancelId: 0,
        defaultId: 0
      })
      if (confirm !== 1) {
        return false
      }
      this.forceQuitting = true
      forceClose()
      return true
    } finally {
      this.promptActive = false
    }
  }
}
