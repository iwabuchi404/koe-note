// @vitest-environment jsdom
/**
 * 作業フォルダ変更の案内と保存動作（reliability-plan 0.5b / A8）
 *
 * 固定する挙動:
 *   - 今後の保存先が変わることと、既存データが自動移動しないことが表示されている
 *   - フォルダ選択で保存先表示が更新され「保存しました」が出る
 *   - 選択キャンセルでは設定値が変わらない
 *   - 保存失敗を成功と表示しない
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import React from 'react'
import { SettingsProvider } from '@renderer/features/settings/SettingsContext'
import SettingsModal from '@renderer/features/settings/SettingsModal'
import { createMockElectronAPI } from '../mocks/mockElectronAPI'
import type { ElectronAPI } from '@shared/types'

let api: ElectronAPI

const renderModal = async (): Promise<void> => {
  await act(async () => {
    render(
      <SettingsProvider>
        <SettingsModal isOpen onClose={() => {}} />
      </SettingsProvider>
    )
  })
  // 初期の loadSettings 反映を待つ
  await waitFor(() => {
    expect((screen.getByLabelText('作業フォルダ') as HTMLInputElement).value).not.toBe('')
  })
}

const folderInput = (): HTMLInputElement =>
  screen.getByLabelText('作業フォルダ') as HTMLInputElement

describe('workspaceFolderGuide', () => {
  beforeEach(() => {
    localStorage.clear()
    api = createMockElectronAPI()
    // モックは素の async 関数なので呼び出し検証用に vi.fn で包む
    api.saveSettings = vi.fn(api.saveSettings)
    window.electronAPI = api
  })

  it('今後の保存先と既存データが移動しないことが案内されている', async () => {
    await renderModal()
    const note = screen.getByTestId('workspace-folder-move-note').textContent!
    // 今後の保存先が変わること
    expect(note).toContain('今後の保存')
    // 既存データが移動・複製されないこと（移動するかのような表現をしない）
    expect(note).toContain('移動・複製されず')
  })

  it('フォルダを選ぶと保存され、表示が更新されて成功が出る', async () => {
    api.selectFolder = vi.fn().mockResolvedValue('D:\\new\\workspace')
    await renderModal()

    await act(async () => {
      screen.getByRole('button', { name: '参照…' }).click()
    })
    await waitFor(() => {
      expect(folderInput().value).toBe('D:\\new\\workspace')
    })
    expect(vi.mocked(api.saveSettings).mock.calls.some(
      ([s]) => (s as { saveFolder?: string }).saveFolder === 'D:\\new\\workspace'
    )).toBe(true)
    // 成功時はインジケータが出る（失敗テストの否定 assertion の対照）
    expect(document.querySelector('.sm-save-success')).not.toBeNull()
  })

  it('選択キャンセルでは設定値も表示も変わらない', async () => {
    api.selectFolder = vi.fn().mockResolvedValue(null)
    await renderModal()
    const before = folderInput().value
    const saveCallsBefore = vi.mocked(api.saveSettings).mock.calls.length

    await act(async () => {
      screen.getByRole('button', { name: '参照…' }).click()
    })
    await act(async () => {})

    expect(folderInput().value).toBe(before)
    expect(vi.mocked(api.saveSettings).mock.calls.length).toBe(saveCallsBefore)
  })

  it('保存失敗は成功と表示せずエラーを出す', async () => {
    api.selectFolder = vi.fn().mockResolvedValue('D:\\new\\workspace')
    api.saveSettings = vi.fn().mockRejectedValue(new Error('disk full'))
    await renderModal()
    const before = folderInput().value

    await act(async () => {
      screen.getByRole('button', { name: '参照…' }).click()
    })
    await waitFor(() => {
      expect(document.querySelector('.sm-error')?.textContent).toContain('disk full')
    })
    // 表示は新しいフォルダに変わらず、成功インジケータも出ない
    expect(folderInput().value).toBe(before)
    expect(document.querySelector('.sm-save-success')).toBeNull()
  })
})
