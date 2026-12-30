/**
 * 実行中セッションの削除保護（1b-2）IPC レベルの回帰テスト
 *
 * 実ファイルを一時ディレクトリに作成して検証する:
 * - 録音系セッションは作成直後から削除を拒否される
 * - completed / interrupted への確定で解除され削除できる
 * - インポートセッションは保護されず削除できる
 * - 無関係なセッションは削除できる
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

// electron の ipcMain.handle を差し替えてハンドラを捕獲する
const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => {
      handlers.set(channel, fn)
    }
  },
  app: {
    getPath: () => os.tmpdir()
  }
}))

const workspace = vi.hoisted(() => ({ root: '' }))
vi.mock('@main/services/workspace', () => ({
  workspaceRoot: () => workspace.root
}))
vi.mock('@main/services/appLog', () => ({
  writeLog: () => undefined
}))
// 検索系など関係ないハンドラの依存を最小化する
vi.mock('@main/services/sessionSearch', () => ({
  searchWorkspace: () => []
}))

import { registerSessionsIpc } from '@main/ipc/sessions'
import { resetProtectedSessions } from '@main/services/activeSessions'
import { SESSIONS_DIR } from '@shared/session'

const invoke = async (channel: string, ...args: unknown[]): Promise<unknown> => {
  const fn = handlers.get(channel)
  if (!fn) throw new Error(`handler not registered: ${channel}`)
  return fn({}, ...args)
}

const recordingMeta = {
  sources: [
    {
      id: 'microphone',
      kind: 'microphone' as const,
      format: 'wav' as const,
      encoding: { sampleRate: 48000, channels: 1, bitDepth: 16 as const, mp3BitrateKbps: 128 }
    }
  ]
}

describe('実行中セッションの削除保護（1b-2）', () => {
  beforeEach(() => {
    workspace.root = fs.mkdtempSync(path.join(os.tmpdir(), 'koenote-delprot-'))
    fs.mkdirSync(path.join(workspace.root, SESSIONS_DIR), { recursive: true })
    handlers.clear()
    resetProtectedSessions()
    registerSessionsIpc()
  })

  afterEach(() => {
    fs.rmSync(workspace.root, { recursive: true, force: true })
  })

  it('録音系セッションは作成直後に削除を拒否され、completed 確定で削除できる', async () => {
    const { id } = (await invoke('sessions:create', recordingMeta)) as { id: string }

    // 録音中・停止中・保存中に相当する保護状態: 直接 IPC でも拒否される
    await expect(invoke('sessions:delete', id)).rejects.toThrow('録音または保存の処理中')
    // 実ファイルも残っている
    expect(fs.existsSync(path.join(workspace.root, SESSIONS_DIR, id))).toBe(true)

    // 確定（finalize による completed の書き込み）で解除される
    await invoke('sessions:update', id, { state: 'completed' })
    await invoke('sessions:delete', id)
    expect(fs.existsSync(path.join(workspace.root, SESSIONS_DIR, id))).toBe(false)
  })

  it('interrupted の書き込み（明示的な破棄）でも解除され削除できる', async () => {
    const { id } = (await invoke('sessions:create', recordingMeta)) as { id: string }
    await expect(invoke('sessions:delete', id)).rejects.toThrow('録音または保存の処理中')

    await invoke('sessions:update', id, { state: 'interrupted' })
    await invoke('sessions:delete', id)
    expect(fs.existsSync(path.join(workspace.root, SESSIONS_DIR, id))).toBe(false)
  })

  it('保存障害で停止している間（確定前）は削除できない', async () => {
    const { id } = (await invoke('sessions:create', recordingMeta)) as { id: string }
    // state が recording のまま＝保存障害で確定していない状態
    await expect(invoke('sessions:delete', id)).rejects.toThrow('録音または保存の処理中')
    // メタデータ更新（state 確定を伴わない）では解除されない
    await invoke('sessions:update', id, { meta: { title: 'x' } })
    await expect(invoke('sessions:delete', id)).rejects.toThrow('録音または保存の処理中')
  })

  it('インポートセッションは保護されず削除でき、無関係なセッションも削除できる', async () => {
    const importedMeta = {
      sources: [
        {
          id: 'imported',
          kind: 'imported' as const,
          format: 'wav' as const,
          encoding: { sampleRate: 16000, channels: 1, bitDepth: 16 as const, mp3BitrateKbps: 128 }
        }
      ]
    }
    const { id: importedId } = (await invoke('sessions:create', importedMeta)) as { id: string }
    // インポートは即時削除できる
    await invoke('sessions:delete', importedId)

    // 録音系セッションを保護した状態でも、無関係な過去セッションは削除できる
    const { id: recordingId } = (await invoke('sessions:create', recordingMeta)) as { id: string }
    const { id: otherId } = (await invoke('sessions:create', importedMeta)) as { id: string }
    await expect(invoke('sessions:delete', recordingId)).rejects.toThrow('録音または保存の処理中')
    await invoke('sessions:delete', otherId)
    expect(fs.existsSync(path.join(workspace.root, SESSIONS_DIR, otherId))).toBe(false)
  })
})
