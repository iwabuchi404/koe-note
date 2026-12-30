/**
 * 1b-3: アプリ終了処理の統一の回帰テスト
 *
 * 担保する不変条件:
 * - idle かつ未保存がなければ close を阻止しない（通常終了）
 * - 録音中・開始中の終了要求は「録音を保存して終了しますか？」を提示し、
 *   録音継続なら終了しない、保存して終了なら停止と保存を要求して完了を待つ
 * - stopping / finalizing / 再試行中は進行中の処理を共有し、
 *   保存完了後に終了する（追加のダイアログや二重停止を起こさない）
 * - 保存に利用者の対応が必要な場合は取消し・再試行・破棄終了を提示し、
 *   破棄は失われる範囲の再確認を必要とする
 * - 二重の終了要求でフローが多重実行されない
 * - renderer の応答が途絶えても正常保存完了とみなさない
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  QuitProtection,
  type QuitDialogOptions,
  type RecordingLifecycleSync,
  type QuitAction
} from '@main/services/quitProtection'

const idle = (overrides: Partial<RecordingLifecycleSync> = {}): RecordingLifecycleSync => ({
  phase: 'idle',
  pendingAudioCount: 0,
  saveHealth: 'ok',
  ...overrides
})

const setup = () => {
  const dialogs: QuitDialogOptions[] = []
  const actions: QuitAction[] = []
  // 既定は全てキャンセル（index 0）を返す
  const showMessageBox = vi.fn(async (_options: QuitDialogOptions): Promise<number> => 0)
  const protection = new QuitProtection({
    showMessageBox: async (options) => {
      dialogs.push(options)
      return showMessageBox(options)
    }
  })
  const sendAction = (action: QuitAction) => actions.push(action)
  return { protection, dialogs, showMessageBox, actions, sendAction }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('1b-3: 終了処理の統一', () => {
  it('idle かつ未保存がなければ close を阻止しない（通常終了）', () => {
    const { protection } = setup()
    expect(protection.shouldBlockClose()).toBe(false)
    protection.setLifecycleState(idle({ phase: 'recording' }))
    expect(protection.shouldBlockClose()).toBe(true)
    protection.setLifecycleState(idle())
    expect(protection.shouldBlockClose()).toBe(false)
  })

  it('録音中の終了要求で録音継続を選ぶと終了せず録音を維持する', async () => {
    const { protection, dialogs, actions, sendAction } = setup()
    protection.setLifecycleState(idle({ phase: 'recording' }))

    const forceClose = vi.fn()
    const result = await protection.confirmAndMaybeForceClose(forceClose, sendAction)
    expect(result).toBe(false)
    expect(forceClose).not.toHaveBeenCalled()
    // 録音中であることの明示と安全な既定（録音を続ける）
    expect(dialogs).toHaveLength(1)
    expect(dialogs[0].message).toContain('録音を保存して終了しますか')
    expect(dialogs[0].buttons).toEqual(['録音を続ける', '保存して終了'])
    expect(dialogs[0].defaultId).toBe(0)
    // 停止要求は送られない（録音状態と音源を維持する）
    expect(actions).toEqual([])
    expect(protection.shouldBlockClose()).toBe(true)
  })

  it('録音中に保存して終了を選ぶと停止と保存を要求し、完了を確認してから終了する', async () => {
    const { protection, showMessageBox, actions, sendAction } = setup()
    protection.setLifecycleState(idle({ phase: 'recording' }))
    // 保存して終了（index 1）
    showMessageBox.mockResolvedValue(1)

    const forceClose = vi.fn()
    const flow = protection.confirmAndMaybeForceClose(forceClose, sendAction)
    // ダイアログ処理のマイクロタスクを進める
    await vi.waitFor(() => expect(actions).toEqual(['stopAndSave']))
    // まだ保存中: 停止が進み stopping/finalizing を経る間は終了しない
    expect(forceClose).not.toHaveBeenCalled()
    protection.setLifecycleState(idle({ phase: 'stopping' }))
    protection.setLifecycleState(idle({ phase: 'finalizing', pendingAudioCount: 2, saveHealth: 'retrying' }))
    await new Promise((r) => setTimeout(r, 0))
    expect(forceClose).not.toHaveBeenCalled()
    // 保存完了（idle・未保存なし）で終了が進む
    protection.setLifecycleState(idle())
    expect(await flow).toBe(true)
    expect(forceClose).toHaveBeenCalledTimes(1)
  })

  it('開始中の終了要求も同じ選択肢を提示し、保存して終了で停止を要求できる', async () => {
    const { protection, dialogs, showMessageBox, actions, sendAction } = setup()
    protection.setLifecycleState(idle({ phase: 'starting' }))
    showMessageBox.mockResolvedValue(1)
    const forceClose = vi.fn()
    const flow = protection.confirmAndMaybeForceClose(forceClose, sendAction)
    await vi.waitFor(() => expect(actions).toEqual(['stopAndSave']))
    expect(dialogs[0].message).toContain('録音を保存して終了しますか')
    protection.setLifecycleState(idle())
    expect(await flow).toBe(true)
  })

  it('stopping / finalizing 中は進行中の処理を共有し、追加の要求なしに完了後終了する', async () => {
    const { protection, dialogs, actions, sendAction } = setup()
    protection.setLifecycleState(idle({ phase: 'stopping' }))
    const forceClose = vi.fn()
    const flow = protection.confirmAndMaybeForceClose(forceClose, sendAction)
    await new Promise((r) => setTimeout(r, 10))
    // 既に停止処理が進行中なのでダイアログも停止要求も出さない（二重停止防止）
    expect(dialogs).toHaveLength(0)
    expect(actions).toEqual([])
    expect(forceClose).not.toHaveBeenCalled()
    protection.setLifecycleState(idle({ phase: 'finalizing', pendingAudioCount: 1, saveHealth: 'ok' }))
    await new Promise((r) => setTimeout(r, 10))
    expect(forceClose).not.toHaveBeenCalled()
    protection.setLifecycleState(idle())
    expect(await flow).toBe(true)
    expect(forceClose).toHaveBeenCalledTimes(1)
  })

  it('保存に対応が必要な場合は取消し・再試行・破棄終了の選択肢を提示する', async () => {
    const { protection, dialogs, sendAction } = setup()
    protection.setLifecycleState(idle({ phase: 'finalizing', pendingAudioCount: 3, saveHealth: 'actionRequired' }))
    const forceClose = vi.fn()
    const result = await protection.confirmAndMaybeForceClose(forceClose, sendAction)
    expect(result).toBe(false)
    expect(dialogs).toHaveLength(1)
    expect(dialogs[0].buttons).toEqual(['終了しない', '保存を再試行する', '未保存データを破棄して終了'])
    expect(dialogs[0].detail).toContain('失われます')
    expect(forceClose).not.toHaveBeenCalled()
  })

  it('保存の再試行を選ぶと再試行を要求し、保存完了後に終了できる', async () => {
    const { protection, showMessageBox, actions, sendAction } = setup()
    protection.setLifecycleState(idle({ phase: 'finalizing', pendingAudioCount: 2, saveHealth: 'actionRequired' }))
    // 保存を再試行する（index 1）
    showMessageBox.mockResolvedValue(1)
    const forceClose = vi.fn()
    const flow = protection.confirmAndMaybeForceClose(forceClose, sendAction)
    await vi.waitFor(() => expect(actions).toEqual(['retrySave']))
    expect(forceClose).not.toHaveBeenCalled()
    // 再試行が成功して保存が完了すると終了が進む
    protection.setLifecycleState(idle())
    expect(await flow).toBe(true)
    expect(forceClose).toHaveBeenCalledTimes(1)
  })

  it('破棄して終了は失われる範囲の再確認を経て進行する', async () => {
    const { protection, dialogs, showMessageBox, sendAction } = setup()
    protection.setLifecycleState(idle({ phase: 'idle', pendingAudioCount: 2, saveHealth: 'actionRequired' }))
    // 1回目で破棄（index 2）、2回目の確認でも破棄（index 1）
    showMessageBox.mockResolvedValueOnce(2).mockResolvedValueOnce(1)
    const forceClose = vi.fn()
    const result = await protection.confirmAndMaybeForceClose(forceClose, sendAction)
    expect(result).toBe(true)
    expect(forceClose).toHaveBeenCalledTimes(1)
    expect(dialogs).toHaveLength(2)
    // 再確認では失われる範囲（保存できていないチャンクのみ）を明示する
    expect(dialogs[1].detail).toContain('保存できていない録音チャンクのみ')
    expect(dialogs[1].detail).toContain('取り消せません')
    // 破棄が確認されたので終了は通す
    expect(protection.shouldBlockClose()).toBe(false)
  })

  it('破棄の再確認をキャンセルすると終了しない', async () => {
    const { protection, showMessageBox, sendAction } = setup()
    protection.setLifecycleState(idle({ phase: 'idle', pendingAudioCount: 2, saveHealth: 'actionRequired' }))
    // 破棄を選ぶが再確認でキャンセル
    showMessageBox.mockResolvedValueOnce(2).mockResolvedValueOnce(0)
    const forceClose = vi.fn()
    const result = await protection.confirmAndMaybeForceClose(forceClose, sendAction)
    expect(result).toBe(false)
    expect(forceClose).not.toHaveBeenCalled()
    expect(protection.shouldBlockClose()).toBe(true)
  })

  it('終了確認中の再度の終了要求はフローを多重実行しない', async () => {
    const { protection, dialogs, showMessageBox, sendAction } = setup()
    protection.setLifecycleState(idle({ phase: 'recording' }))
    // ダイアログを保留にして確認中の状態を作る
    let resolveDialog: (choice: number) => void = () => undefined
    showMessageBox.mockImplementation(
      () => new Promise<number>((resolve) => { resolveDialog = resolve })
    )
    const forceClose = vi.fn()
    const flow1 = protection.confirmAndMaybeForceClose(forceClose, sendAction)
    const flow2 = protection.confirmAndMaybeForceClose(forceClose, sendAction)
    // 二度目は即座に中断される
    expect(await flow2).toBe(false)
    // ダイアログは1つだけ
    expect(dialogs).toHaveLength(1)
    // 録音継続で終了をキャンセル
    resolveDialog(0)
    expect(await flow1).toBe(false)
    expect(forceClose).not.toHaveBeenCalled()
    // キャンセル後は再度の終了要求を処理できる（永久待機にならない）
    const flow3 = protection.confirmAndMaybeForceClose(forceClose, sendAction)
    await new Promise((r) => setTimeout(r, 10))
    expect(dialogs).toHaveLength(2)
    resolveDialog(0)
    expect(await flow3).toBe(false)
  })

  it('renderer の応答が途絶えても正常保存完了とみなさず終了しない', async () => {
    vi.useFakeTimers()
    const { protection, showMessageBox, actions, sendAction } = setup()
    protection.setLifecycleState(idle({ phase: 'recording' }))
    showMessageBox.mockResolvedValue(1)
    const forceClose = vi.fn()
    const flow = protection.confirmAndMaybeForceClose(forceClose, sendAction)
    await vi.advanceTimersByTimeAsync(0)
    expect(actions).toEqual(['stopAndSave'])
    // renderer からの状態同期が一切来ないまま時間だけが経過する
    await vi.advanceTimersByTimeAsync(30_000)
    // 応答なしを保存完了とみなさず終了しない
    expect(forceClose).not.toHaveBeenCalled()
    expect(protection.shouldBlockClose()).toBe(true)
    // 同期が再開して保存完了が確認できれば終了できる
    protection.setLifecycleState(idle())
    await vi.advanceTimersByTimeAsync(0)
    expect(await flow).toBe(true)
    expect(forceClose).toHaveBeenCalledTimes(1)
  })

  it('停止中に保存が失敗すると対応待ちの選択肢に移行する', async () => {
    const { protection, dialogs, showMessageBox, sendAction } = setup()
    protection.setLifecycleState(idle({ phase: 'stopping' }))
    const forceClose = vi.fn()
    const flow = protection.confirmAndMaybeForceClose(forceClose, sendAction)
    await new Promise((r) => setTimeout(r, 10))
    expect(dialogs).toHaveLength(0)
    // 保存が失敗して利用者の対応が必要になると選択肢を提示する
    protection.setLifecycleState(idle({ phase: 'finalizing', pendingAudioCount: 1, saveHealth: 'actionRequired' }))
    showMessageBox.mockResolvedValue(0)
    await vi.waitFor(() => expect(dialogs.length).toBeGreaterThan(0))
    expect(dialogs[0].buttons).toContain('保存を再試行する')
    expect(await flow).toBe(false)
  })

  it('保存して終了を選んだあとは確認と要求を繰り返さない（指摘2）', async () => {
    vi.useFakeTimers()
    const { protection, dialogs, showMessageBox, actions, sendAction } = setup()
    protection.setLifecycleState(idle({ phase: 'starting' }))
    // 確認には毎回「保存して終了」と回答する状態で、状態が変わらないまま時間が進む
    showMessageBox.mockResolvedValue(1)
    const forceClose = vi.fn()
    const flow = protection.confirmAndMaybeForceClose(forceClose, sendAction)
    await vi.advanceTimersByTimeAsync(3500)
    // 利用者が選択した終了方針は保持され、確認も要求も1回だけ
    expect(dialogs).toHaveLength(1)
    expect(actions).toEqual(['stopAndSave'])
    expect(forceClose).not.toHaveBeenCalled()
    // 後から状態が進めば正常に終了できる
    protection.setLifecycleState(idle())
    await vi.advanceTimersByTimeAsync(0)
    expect(await flow).toBe(true)
    expect(forceClose).toHaveBeenCalledTimes(1)
  })

  it('音声保存済みで確定だけが失敗している場合も回復操作を提示する（指摘3）', async () => {
    const { protection, dialogs, showMessageBox, sendAction } = setup()
    // チャンクはすべて保存済み（pendingAudioCount=0）で session.json 確定だけ失敗
    protection.setLifecycleState(idle({ phase: 'finalizing', pendingAudioCount: 0, saveHealth: 'actionRequired' }))
    showMessageBox.mockResolvedValue(0)
    const forceClose = vi.fn()
    const result = await protection.confirmAndMaybeForceClose(forceClose, sendAction)
    expect(result).toBe(false)
    // 待ち続けるのではなく回復操作の選択肢が提示される
    expect(dialogs).toHaveLength(1)
    expect(dialogs[0].buttons).toEqual(['終了しない', '保存を再試行する', '未保存データを破棄して終了'])
    // 音声は保存済みであることが正確に伝わる
    expect(dialogs[0].detail).toContain('音声は保存済み')
    expect(dialogs[0].detail).toContain('確定処理が完了していません')
    expect(forceClose).not.toHaveBeenCalled()
  })

  it('確定失敗時に再試行を選ぶと再試行を要求し、確定完了後に終了できる', async () => {
    const { protection, showMessageBox, actions, sendAction } = setup()
    protection.setLifecycleState(idle({ phase: 'finalizing', pendingAudioCount: 0, saveHealth: 'actionRequired' }))
    showMessageBox.mockResolvedValue(1)
    const forceClose = vi.fn()
    const flow = protection.confirmAndMaybeForceClose(forceClose, sendAction)
    await vi.waitFor(() => expect(actions).toEqual(['retrySave']))
    protection.setLifecycleState(idle())
    expect(await flow).toBe(true)
    expect(forceClose).toHaveBeenCalledTimes(1)
  })

  it('長時間応答がない場合は強制終了の選択肢を提示し、永久待機にしない', async () => {
    vi.useFakeTimers()
    const { protection, dialogs, showMessageBox, actions, sendAction } = setup()
    protection.setLifecycleState(idle({ phase: 'recording' }))
    // 最初の録音中確認は「保存して終了」、その後の無応答確認は「強制終了」
    showMessageBox.mockResolvedValueOnce(1).mockResolvedValue(1)
    const forceClose = vi.fn()
    const flow = protection.confirmAndMaybeForceClose(forceClose, sendAction)
    await vi.advanceTimersByTimeAsync(0)
    expect(actions).toEqual(['stopAndSave'])
    // 応答なしのまま無応答判定時間を超える
    await vi.advanceTimersByTimeAsync(61_000)
    // 強制終了の選択肢が提示される（永久待機ではない）
    const unresponsiveDialog = dialogs.find((d) => d.message === '保存処理が完了していません')
    expect(unresponsiveDialog).toBeTruthy()
    expect(unresponsiveDialog!.buttons).toEqual(['保存の完了を待つ', '強制終了'])
    // 強制終了を選ぶと終了が進む
    expect(await flow).toBe(true)
    expect(forceClose).toHaveBeenCalledTimes(1)
  })

  it('無応答確認で待機を選ぶと終了せず、後から保存完了すれば終了できる', async () => {
    vi.useFakeTimers()
    const { protection, dialogs, showMessageBox, sendAction } = setup()
    protection.setLifecycleState(idle({ phase: 'stopping' }))
    // 無応答確認では「保存の完了を待つ」（index 0）
    showMessageBox.mockResolvedValue(0)
    const forceClose = vi.fn()
    const flow = protection.confirmAndMaybeForceClose(forceClose, sendAction)
    await vi.advanceTimersByTimeAsync(61_000)
    expect(dialogs.some((d) => d.message === '保存処理が完了していません')).toBe(true)
    expect(forceClose).not.toHaveBeenCalled()
    // 待機を選んだあと状態同期が再開して保存完了すれば終了できる
    protection.setLifecycleState(idle())
    await vi.advanceTimersByTimeAsync(0)
    expect(await flow).toBe(true)
    expect(forceClose).toHaveBeenCalledTimes(1)
  })
})
