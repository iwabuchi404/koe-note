/**
 * WhisperServerService.ensureRunning（faster-whisper の遅延起動）のテスト
 *
 * - 既起動時は何もしない
 * - 外部サーバー検出時は start せず external 通知
 * - 未起動時は start を1回呼ぶ
 * - 並行呼び出しは同じ Promise に合流して二重起動しない
 */
import { describe, it, expect, vi } from 'vitest'
import { WhisperServerService } from '@main/services/whisperServer'

const makeService = () => {
  const onStatus = vi.fn()
  const service = new WhisperServerService({
    log: vi.fn(),
    onStatus,
    resolveModelsRoot: () => 'D:/work/KoeNote/models',
    isPortInUse: async () => false,
    resolvePython: async () => null,
    paths: {
      appPath: 'D:/work/KoeNote',
      resourcesPath: 'D:/work/KoeNote/resources',
      bundleDir: 'D:/work/KoeNote/dist'
    }
  })
  return { service, onStatus }
}

describe('WhisperServerService.ensureRunning', () => {
  it('既に起動中なら即 true（外部確認・起動しない）', async () => {
    const { service } = makeService()
    ;(service as unknown as { isRunning: boolean }).isRunning = true
    const reachableSpy = vi.spyOn(service, 'isServerReachable')
    const startSpy = vi.spyOn(service, 'start')

    await expect(service.ensureRunning()).resolves.toBe(true)
    expect(reachableSpy).not.toHaveBeenCalled()
    expect(startSpy).not.toHaveBeenCalled()
  })

  it('外部サーバーが応答するなら start せず external を通知する', async () => {
    const { service, onStatus } = makeService()
    vi.spyOn(service, 'isServerReachable').mockResolvedValue(true)
    const startSpy = vi.spyOn(service, 'start')

    await expect(service.ensureRunning()).resolves.toBe(true)
    expect(startSpy).not.toHaveBeenCalled()
    expect(onStatus).toHaveBeenCalledWith('external', undefined)
    expect(service.getStatus().isRunning).toBe(false)
  })

  it('未起動なら start を呼び結果を返す', async () => {
    const { service } = makeService()
    vi.spyOn(service, 'isServerReachable').mockResolvedValue(false)
    const startSpy = vi.spyOn(service, 'start').mockResolvedValue(true)

    await expect(service.ensureRunning()).resolves.toBe(true)
    expect(startSpy).toHaveBeenCalledTimes(1)
  })

  it('並行呼び出しは合流し、完了後は次の起動を許可する', async () => {
    const { service } = makeService()
    vi.spyOn(service, 'isServerReachable').mockResolvedValue(false)
    let resolveStart!: (value: boolean) => void
    const pending = new Promise<boolean>((resolve) => {
      resolveStart = resolve
    })
    const startSpy = vi.spyOn(service, 'start').mockReturnValue(pending)

    const first = service.ensureRunning()
    const second = service.ensureRunning()
    await Promise.resolve()
    expect(startSpy).toHaveBeenCalledTimes(1)

    resolveStart(true)
    await expect(Promise.all([first, second])).resolves.toEqual([true, true])

    startSpy.mockResolvedValue(false)
    await expect(service.ensureRunning()).resolves.toBe(false)
    expect(startSpy).toHaveBeenCalledTimes(2)
  })
})
