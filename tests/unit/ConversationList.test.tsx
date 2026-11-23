/**
 * ConversationList - 左ペイン一覧の検索プレースホルダーとインラインリネーム
 *
 * - 検索はタイトル一致のみを明示（placeholder「タイトルで検索」）
 * - セッション行のタイトルはダブルクリックでインライン編集できる
 *   （Enter/blur で確定 → sessionUpdate ＋一覧再読込、Escape で取消）
 * - 旧形式行はリネーム不可
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { installElectronAPI, type ElectronAPIMock } from '../mocks/electronAPI'
import { WorkspaceProvider } from '@renderer/features/workspace/WorkspaceContext'
import ConversationList from '@renderer/features/library/ConversationList'
import { createSession, type Session } from '@shared/session'
import { DEFAULT_ENCODING } from '@shared/audioFormat'
import type { AudioFile } from '@shared/types'

const SESSION_ID = '20261123-140000-ab12'

const buildSession = (title?: string): Session => ({
  ...createSession({
    id: SESSION_ID,
    createdAt: new Date(2026, 10, 23, 14, 0).toISOString(),
    sources: [
      { id: 'microphone', kind: 'microphone', format: 'wav', encoding: DEFAULT_ENCODING }
    ]
  }),
  state: 'completed',
  recording: {
    startedAt: new Date(2026, 10, 23, 14, 0).toISOString(),
    endedAt: new Date(2026, 10, 23, 14, 30).toISOString(),
    durationSeconds: 1800
  },
  meta: title ? { title } : {}
})

const LEGACY_FILE: AudioFile = {
  id: 'recording_20261122.mp3',
  filename: 'recording_20261122.mp3',
  filepath: 'recording_20261122.mp3',
  format: 'mp3',
  size: 1000,
  createdAt: new Date('2026-11-22T16:00:00'),
  duration: 2702,
  isAudioFile: true,
  isPairedFile: true,
  hasTranscriptionFile: true,
  transcriptionPath: 'recording_20261122.trans.txt'
}

let api: ElectronAPIMock

const renderList = (sessions: Session[] = [buildSession('朝会メモ')], files: AudioFile[] = []) => {
  api = installElectronAPI({
    sessionList: vi.fn().mockResolvedValue(sessions),
    getFileList: vi.fn().mockResolvedValue(files)
  })
  render(
    <WorkspaceProvider>
      <ConversationList />
    </WorkspaceProvider>
  )
  return api
}

beforeEach(() => {
  localStorage.clear()
})

describe('検索ボックス', () => {
  it('プレースホルダーが「タイトルで検索」', async () => {
    renderList()
    expect(screen.getByPlaceholderText('タイトルで検索')).toBeTruthy()
    await screen.findByText('朝会メモ')
  })
})

describe('タイトルのインラインリネーム', () => {
  it('ダブルクリックで入力欄になり Enter で sessionUpdate → 一覧再読込', async () => {
    renderList()
    const title = await screen.findByText('朝会メモ')
    fireEvent.doubleClick(title)

    const input = screen.getByTestId('rename-input') as HTMLInputElement
    fireEvent.change(input, { target: { value: '午後の打ち合わせ' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() =>
      expect(api.sessionUpdate).toHaveBeenCalledWith(SESSION_ID, {
        meta: { title: '午後の打ち合わせ' }
      })
    )
    // refreshConversations で一覧が再読込される
    await waitFor(() => expect(vi.mocked(api.sessionList).mock.calls.length).toBeGreaterThan(1))
  })

  it('Escape で取消（sessionUpdate しない）', async () => {
    renderList()
    const title = await screen.findByText('朝会メモ')
    fireEvent.doubleClick(title)

    const input = screen.getByTestId('rename-input')
    fireEvent.keyDown(input, { key: 'Escape' })

    await waitFor(() => expect(screen.queryByTestId('rename-input')).toBeNull())
    expect(api.sessionUpdate).not.toHaveBeenCalled()
  })

  it('空入力・変更なしの確定は sessionUpdate しない', async () => {
    renderList()
    const title = await screen.findByText('朝会メモ')
    fireEvent.doubleClick(title)

    const input = screen.getByTestId('rename-input')
    fireEvent.change(input, { target: { value: '   ' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() => expect(screen.queryByTestId('rename-input')).toBeNull())
    expect(api.sessionUpdate).not.toHaveBeenCalled()
  })

  it('旧形式行はダブルクリックしても入力欄にならない', async () => {
    renderList([], [LEGACY_FILE])
    const title = await screen.findByText('recording_20261122')
    fireEvent.doubleClick(title)

    expect(screen.queryByTestId('rename-input')).toBeNull()
  })

  it('行メニューの「編集」でも入力欄に切り替わる', async () => {
    renderList()
    await screen.findByText('朝会メモ')
    fireEvent.click(screen.getByTestId('item-menu-btn'))

    fireEvent.click(screen.getByTestId('item-rename'))
    expect(screen.getByTestId('rename-input')).toBeTruthy()
    expect(screen.queryByTestId('item-menu')).toBeNull()
  })
})

describe('行メニューの操作', () => {
  it('セッション行の「ファイルの場所を開く」で sessions/<id> を開く', async () => {
    renderList()
    await screen.findByText('朝会メモ')
    fireEvent.click(screen.getByTestId('item-menu-btn'))
    fireEvent.click(screen.getByTestId('item-reveal'))

    await waitFor(() =>
      expect(api.revealPath).toHaveBeenCalledWith(`sessions/${SESSION_ID}`)
    )
  })

  it('旧形式行の「ファイルの場所を開く」で音声ファイルを開く', async () => {
    renderList([], [LEGACY_FILE])
    await screen.findByText('recording_20261122')
    fireEvent.click(screen.getByTestId('item-menu-btn'))
    fireEvent.click(screen.getByTestId('item-reveal'))

    await waitFor(() =>
      expect(api.revealPath).toHaveBeenCalledWith('recording_20261122.mp3')
    )
    // 旧形式は「編集」が出ない
    expect(screen.queryByTestId('item-rename')).toBeNull()
  })

  it('セッション行の削除は確認後に sessionDelete → 一覧再読込', async () => {
    renderList()
    await screen.findByText('朝会メモ')
    fireEvent.click(screen.getByTestId('item-menu-btn'))

    fireEvent.click(screen.getByTestId('item-delete'))
    expect(screen.getByText('削除しますか？')).toBeTruthy()
    expect(api.sessionDelete).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('item-delete-go'))
    await waitFor(() => expect(api.sessionDelete).toHaveBeenCalledWith(SESSION_ID))
    await waitFor(() => expect(vi.mocked(api.sessionList).mock.calls.length).toBeGreaterThan(1))
  })

  it('削除のキャンセルは sessionDelete しない', async () => {
    renderList()
    await screen.findByText('朝会メモ')
    fireEvent.click(screen.getByTestId('item-menu-btn'))
    fireEvent.click(screen.getByTestId('item-delete'))

    fireEvent.click(screen.getByText('キャンセル'))
    expect(screen.queryByText('削除しますか？')).toBeNull()
    expect(api.sessionDelete).not.toHaveBeenCalled()
  })

  it('旧形式行の削除は音声＋文字起こしの両方を消す', async () => {
    renderList([], [LEGACY_FILE])
    await screen.findByText('recording_20261122')
    fireEvent.click(screen.getByTestId('item-menu-btn'))
    fireEvent.click(screen.getByTestId('item-delete'))
    fireEvent.click(screen.getByTestId('item-delete-go'))

    await waitFor(() =>
      expect(api.deleteFile).toHaveBeenCalledWith('recording_20261122.mp3')
    )
    expect(api.deleteFile).toHaveBeenCalledWith('recording_20261122.trans.txt')
  })
})
