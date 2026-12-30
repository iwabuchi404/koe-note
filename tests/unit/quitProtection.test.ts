/**
 * 修正3: 未保存音声がある場合の終了保護の回帰テスト
 *
 * 担保する不変条件:
 * - 未保存音声がある間は close を阻止する判定になる
 * - 終了要求は利用者に明示され、キャンセルなら保存処理を継続できる
 *   （forceClose は呼ばれない）
 * - 破棄は通常の終了操作と分かれ、失われる範囲の再確認が必要
 * - 保存が完了していれば確認なしで正常に終了できる
 * - 二重の終了要求でダイアログが多重表示されない
 * - 未保存音声がなければ通常どおり終了できる
 */
import { describe, it, expect, vi } from 'vitest'
import { QuitProtection, type QuitDialogOptions } from '@main/services/quitProtection'

const setup = () => {
  const dialogs: QuitDialogOptions[] = []
  // 既定は全てキャンセル（index 0）を返す
  const showMessageBox = vi.fn(async (_options: QuitDialogOptions): Promise<number> => 0)
  const protection = new QuitProtection({
    showMessageBox: async (options) => {
      dialogs.push(options)
      return showMessageBox(options)
    }
  })
  return { protection, dialogs, showMessageBox }
}

describe('修正3: 終了保護', () => {
  it('未保存音声がなければ close を阻止しない（通常終了）', () => {
    const { protection } = setup()
    expect(protection.shouldBlockClose()).toBe(false)
    protection.setUnsavedAudioPresent(true)
    expect(protection.shouldBlockClose()).toBe(true)
    protection.setUnsavedAudioPresent(false)
    expect(protection.shouldBlockClose()).toBe(false)
  })

  it('保存待ち中の終了要求は利用者に明示され、キャンセルなら終了しない', async () => {
    const { protection, dialogs } = setup()
    protection.setUnsavedAudioPresent(true)
    expect(protection.shouldBlockClose()).toBe(true)

    const forceClose = vi.fn()
    // キャンセル（保存を待つ = index 0）
    const result = await protection.confirmAndMaybeForceClose(forceClose)
    expect(result).toBe(false)
    expect(forceClose).not.toHaveBeenCalled()
    // 利用者への明示: 未保存であることと終了すると失われることが表示される
    expect(dialogs).toHaveLength(1)
    expect(dialogs[0].message).toContain('保存されていない録音データ')
    expect(dialogs[0].detail).toContain('失われます')
    // 終了は阻止されたまま（保存処理は継続する）
    expect(protection.shouldBlockClose()).toBe(true)
  })

  it('破棄して終了は失われる範囲の再確認を経て進行する', async () => {
    const { protection, dialogs, showMessageBox } = setup()
    protection.setUnsavedAudioPresent(true)
    // 1回目で破棄（index 1）、2回目の確認でも破棄（index 1）
    showMessageBox.mockResolvedValueOnce(1).mockResolvedValueOnce(1)

    const forceClose = vi.fn()
    const result = await protection.confirmAndMaybeForceClose(forceClose)
    expect(result).toBe(true)
    expect(forceClose).toHaveBeenCalledTimes(1)
    expect(dialogs).toHaveLength(2)
    // 失われる範囲の明示: 未保存チャンクのみで保存済みは残ること
    expect(dialogs[1].detail).toContain('保存できていない録音チャンクのみ')
    expect(dialogs[1].detail).toContain('保存済みの部分')
    // 破棄確認後は close を阻止しない（二度目の close が通る）
    expect(protection.shouldBlockClose()).toBe(false)
  })

  it('破棄の再確認をキャンセルすれば終了しない', async () => {
    const { protection, showMessageBox } = setup()
    protection.setUnsavedAudioPresent(true)
    // 1回目で破棄を選ぶが、再確認でキャンセル
    showMessageBox.mockResolvedValueOnce(1).mockResolvedValueOnce(0)

    const forceClose = vi.fn()
    const result = await protection.confirmAndMaybeForceClose(forceClose)
    expect(result).toBe(false)
    expect(forceClose).not.toHaveBeenCalled()
    expect(protection.shouldBlockClose()).toBe(true)
  })

  it('回復後は確認なしで正常に終了できる', async () => {
    const { protection, dialogs } = setup()
    protection.setUnsavedAudioPresent(true)
    // 保存が完了した（バックグラウンド再試行の回復）
    protection.setUnsavedAudioPresent(false)

    const forceClose = vi.fn()
    const result = await protection.confirmAndMaybeForceClose(forceClose)
    expect(result).toBe(true)
    expect(forceClose).toHaveBeenCalledTimes(1)
    // ダイアログは表示されない
    expect(dialogs).toHaveLength(0)
  })

  it('二重終了要求でダイアログが多重表示されない', async () => {
    const { protection, dialogs, showMessageBox } = setup()
    protection.setUnsavedAudioPresent(true)
    // ダイアログが解決しない状態を作る
    let resolveFirst: ((value: number) => void) | null = null
    showMessageBox.mockImplementationOnce(
      () =>
        new Promise<number>((resolve) => {
          resolveFirst = resolve
        })
    )

    const forceClose = vi.fn()
    const first = protection.confirmAndMaybeForceClose(forceClose)
    // ダイアログ表示中に二度目の終了要求が来る
    const second = await protection.confirmAndMaybeForceClose(forceClose)
    expect(second).toBe(false)
    expect(dialogs).toHaveLength(1)

    // 一度目をキャンセルで解決する
    resolveFirst!(0)
    expect(await first).toBe(false)
    expect(forceClose).not.toHaveBeenCalled()
    // ダイアログは1回だけ
    expect(dialogs).toHaveLength(1)
  })

  it('破棄確認の途中で保存が完了すれば確認なしで終了する', async () => {
    const { protection, showMessageBox } = setup()
    protection.setUnsavedAudioPresent(true)
    // 1回目のダイアログで破棄を選ぶが、その間に保存が完了する
    showMessageBox.mockImplementationOnce(async () => {
      protection.setUnsavedAudioPresent(false)
      return 1
    })

    const forceClose = vi.fn()
    const result = await protection.confirmAndMaybeForceClose(forceClose)
    expect(result).toBe(true)
    expect(forceClose).toHaveBeenCalledTimes(1)
    // 再確認ダイアログは表示されない（保存済みなので破棄するものがない）
    expect(showMessageBox).toHaveBeenCalledTimes(1)
  })
})
