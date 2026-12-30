/**
 * アプリ終了処理の統一（1b-3。修正3の終了保護を拡張）
 *
 * renderer が同期する録音ライフサイクル状態をもとに、通常の終了操作
 * （Xボタン・Alt+F4・アプリメニュー終了・BrowserWindow.close）で
 * 録音データを黙って破棄しないよう close を一度阻止し、
 * 状態に応じた選択肢を提示する（A1/A2）。
 *
 * 状態ごとの挙動:
 * - idle かつ未保存なし: 通常終了
 * - starting / recording: 「録音を保存して終了しますか？」を提示。
 *   保存して終了なら renderer に停止と保存を要求し、完了を確認して終了
 * - stopping / finalizing / 保存再試行中: 進行中の処理を共有し、
 *   保存完了後に終了する（二重停止・二重 finalize を起こさない）
 * - 保存に利用者の対応が必要: 終了の取消し・保存の再試行・
 *   失われる範囲を明示した破棄終了の選択肢を提示
 *
 * renderer の応答が途絶えても正常保存完了とはみなさない。
 * 状態同期が進まない限り終了は進まず、利用者はキャンセルか破棄を
 * 選べる状態が維持される。
 *
 * ダイアログ表示と renderer への動作要求は依存注入にし、
 * Electron なしで判定ロジックを検証できるようにする。
 */

/** renderer から同期される録音ライフサイクルの状態 */
export interface RecordingLifecycleSync {
  /** idle / starting / recording / stopping / finalizing */
  phase: string
  /** 未保存の音声チャンク数（保持キューに残っている分） */
  pendingAudioCount: number
  /** ok / retrying / manualRetrying / actionRequired */
  saveHealth: string
}

/** renderer への終了時の動作要求 */
export type QuitAction = 'stopAndSave' | 'retrySave'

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
  /** renderer から同期される最新のライフサイクル状態 */
  private lifecycle: RecordingLifecycleSync = {
    phase: 'idle',
    pendingAudioCount: 0,
    saveHealth: 'ok'
  }
  /** 利用者が破棄を明示的に確認したあと true になり、終了を通す */
  private forceQuitting = false
  /** 終了フローの実行中フラグ（二重終了要求で多重実行しない） */
  private promptActive = false
  /** 状態同期を待つための再開フック */
  private stateWaiter: (() => void) | null = null
  /** 利用者が「保存して終了」を選択済みか。
   *  一度選択した終了方針は完了まで保持し、確認を繰り返さない */
  private saveAndQuitChosen = false
  /** 無応答とみなすまでの状態無変化時間（ms）。
   *  保存のバックオフ再試行（最大10秒間隔）より十分長く取る */
  private static readonly UNRESPONSIVE_TIMEOUT_MS = 60_000

  constructor(private readonly deps: QuitProtectionDeps) {}

  /** renderer のライフサイクル状態を同期する */
  setLifecycleState(next: RecordingLifecycleSync): void {
    this.lifecycle = next
    // 終了フローが状態変化を待っている場合は再開させる
    this.stateWaiter?.()
    this.deps.log?.(
      `終了保護の状態同期: phase=${next.phase} 未保存=${next.pendingAudioCount} saveHealth=${next.saveHealth}`
    )
  }

  /** テスト・状態表示用 */
  getLifecycleState(): RecordingLifecycleSync {
    return this.lifecycle
  }

  /** 保存済みで通常終了できる状態か */
  private isSafeToClose(): boolean {
    return this.lifecycle.phase === 'idle' && this.lifecycle.pendingAudioCount === 0
  }

  /**
   * close イベントを阻止すべきかどうか。
   * close ハンドラから同期的に呼ぶこと（非同期にすると阻止できない）
   */
  shouldBlockClose(): boolean {
    return !this.isSafeToClose() && !this.forceQuitting
  }

  /** 状態変化を待つ。タイマーで定期的にも再評価する（応答途絶を完了と誤認しない） */
  private waitForStateChange(timeoutMs: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.stateWaiter = null
        resolve()
      }, timeoutMs)
      this.stateWaiter = () => {
        clearTimeout(timer)
        this.stateWaiter = null
        resolve()
      }
    })
  }

  /**
   * 終了フローを実行する。close イベントを preventDefault したあとに非同期で呼ぶ。
   *
   * @param sendAction renderer への動作要求（停止と保存・保存の再試行）
   * @param forceClose 終了を進めるコールバック（二度目の close は阻止されない）
   * @returns true なら forceClose が呼ばれた（終了が進行する）
   */
  async confirmAndMaybeForceClose(
    forceClose: () => void,
    sendAction: (action: QuitAction) => void = () => undefined
  ): Promise<boolean> {
    // 二重終了要求: フロー実行中は何もしない
    // （preventDefault は呼び出し側で済んでいるので終了は進まない）
    if (this.promptActive) {
      return false
    }
    if (this.isSafeToClose()) {
      forceClose()
      return true
    }
    this.promptActive = true
    // 前回の終了フローで選択した方針は持ち越さない
    this.saveAndQuitChosen = false
    // 無応答検出用: 状態変化があった時刻を追跡する
    let lastProgressAt = Date.now()
    try {
      for (;;) {
        // 状態はループごとに再評価する（待っている間に保存が進むため）
        if (this.isSafeToClose()) {
          forceClose()
          return true
        }
        const { phase, pendingAudioCount, saveHealth } = this.lifecycle

        if ((phase === 'starting' || phase === 'recording') && !this.saveAndQuitChosen) {
          // 録音中・開始中: 保存して終了か続行かを選ばせる。
          // 安全な選択肢（録音を続ける）を既定にする
          const choice = await this.deps.showMessageBox({
            type: 'question',
            title: 'KoeNote の終了',
            message: '録音中です。録音を保存して終了しますか？',
            detail: '「保存して終了」を選ぶと、録音を停止して音声の保存が完了してから終了します。',
            buttons: ['録音を続ける', '保存して終了'],
            cancelId: 0,
            defaultId: 0
          })
          if (choice !== 1) {
            // 録音継続: 録音状態と音源を維持する（終了キャンセル）
            return false
          }
          // 通常の停止処理と同じ経路で停止・保存するよう renderer に要求。
          // 開始中なら 1b-1 の仕組みで開始完了を待ってから停止に進む。
          // 選択した終了方針は完了まで保持し、確認と要求を繰り返さない
          this.saveAndQuitChosen = true
          sendAction('stopAndSave')
          await this.waitForStateChange(1000)
          continue
        }

        // 保存に利用者の対応が必要（自動再試行の上限到達・恒久エラー）。
        // チャンク未保存だけでなく、音声が保存済みで確定（session.json 更新）
        // だけが失敗している場合もここで回復操作を提示する。
        // transcript の保存失敗だけではここに来ない（音声原本は保存済み）
        if (saveHealth === 'actionRequired') {
          const choice = await this.deps.showMessageBox({
            type: 'warning',
            title: 'KoeNote の終了',
            message: '保存されていない録音データがあります',
            detail:
              pendingAudioCount > 0
                ? '保存が完了する前に終了すると録音の一部が失われます。' +
                  '保存先の空き容量とアクセス可否を確認してください。'
                : '音声は保存済みですが、セッションの確定処理が完了していません。' +
                  '確定しないまま終了すると、次回起動時に中断された録音として扱われます。',
            buttons: ['終了しない', '保存を再試行する', '未保存データを破棄して終了'],
            cancelId: 0,
            defaultId: 0
          })
          if (choice === 0) {
            return false
          }
          if (choice === 1) {
            // 保存を再試行: renderer に再試行を要求して待ちに戻る
            sendAction('retrySave')
            lastProgressAt = Date.now()
            await this.waitForStateChange(1000)
            continue
          }
          // 破棄は通常の終了操作と分け、失われる範囲を明示して再確認する
          const confirm = await this.deps.showMessageBox({
            type: 'warning',
            title: '未保存データの破棄',
            message: '未保存の録音データを破棄して終了しますか？',
            detail:
              pendingAudioCount > 0
                ? '失われるのは保存できていない録音チャンクのみです。' +
                  '保存済みの部分はセッションとして残ります。この操作は取り消せません。'
                : '確定処理は行われません。音声データ自体は保存済みですが、' +
                  'セッションは中断された録音として残ります。',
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
        }

        // stopping / finalizing / 保存再試行中: 進行中の停止・確定処理を共有し、
        // 保存の完了を待つ。二重停止・二重 finalize は起こさない
        const before = this.lifecycle
        await this.waitForStateChange(1000)
        if (this.lifecycle !== before) {
          lastProgressAt = Date.now()
          continue
        }
        // 状態が長時間変化しない場合、renderer の応答が途絶えた可能性がある。
        // 正常保存完了とはみなさず、利用者が状況を判断して待機か強制終了かを
        // 選べるようにする（永久待機にしない）
        if (Date.now() - lastProgressAt >= QuitProtection.UNRESPONSIVE_TIMEOUT_MS) {
          const choice = await this.deps.showMessageBox({
            type: 'warning',
            title: 'KoeNote の終了',
            message: '保存処理が完了していません',
            detail:
              '録音の保存処理から応答がない状態が続いています。' +
              '「強制終了」を選ぶと保存が完了していないデータは失われます。',
            buttons: ['保存の完了を待つ', '強制終了'],
            cancelId: 0,
            defaultId: 0
          })
          if (choice === 1) {
            this.forceQuitting = true
            forceClose()
            return true
          }
          // 待機を選んだ場合は計測をリセットして待ち続ける
          lastProgressAt = Date.now()
        }
      }
    } finally {
      this.promptActive = false
    }
  }
}
