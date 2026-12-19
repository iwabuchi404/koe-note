// @vitest-environment jsdom
/**
 * TitleBar - ▾ 音源選択メニュー（S10）
 *
 * 固定する挙動:
 *   - マイクデバイス未選択（micDeviceId=null）のとき
 *     「Default」項目が選択中（✓）として表示される
 *   - デバイスを選ぶと Default の選択は外れる
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, render, screen, waitFor, fireEvent } from '@testing-library/react'
import {
  RecordingProvider,
  useRecordingContext,
  type AdvancedRecordingConfig
} from '@renderer/features/recording/RecordingContext'
import { WorkspaceProvider, useWorkspace } from '@renderer/features/workspace/WorkspaceContext'
import { SettingsProvider } from '@renderer/features/settings/SettingsContext'
import { SettingsModalProvider } from '@renderer/features/settings/SettingsModalContext'
import { AudioImportProvider } from '@renderer/features/library/AudioImportContext'
import TitleBar from '@renderer/app/components/TitleBar/TitleBar'
import { createMockElectronAPI } from '../mocks/mockElectronAPI'
import {
  mockAudioWorklet,
  resetMockAudioWorklet,
  resolvePendingStarts
} from '../mocks/audioWorklet'
import React from 'react'

vi.mock('@renderer/features/recording/services/AudioWorkletRecordingService', async () => ({
  AudioWorkletRecordingService: (await import('../mocks/audioWorklet')).MockAudioWorkletRecordingService
}))

const micDevices = [
  { deviceId: 'mic-a', kind: 'audioinput', label: 'マイクA', groupId: 'g1', toJSON: () => ({}) },
  { deviceId: 'mic-b', kind: 'audioinput', label: 'マイクB', groupId: 'g1', toJSON: () => ({}) }
]

const probe: { ctx: ReturnType<typeof useRecordingContext> | null } = { ctx: null }
const wsProbe: { ws: ReturnType<typeof useWorkspace> | null } = { ws: null }
const Probe: React.FC = () => {
  probe.ctx = useRecordingContext()
  return null
}
const WsProbe: React.FC = () => {
  wsProbe.ws = useWorkspace()
  return null
}

const makeConfig = (): AdvancedRecordingConfig => ({
  recordingSettings: {
    source: 'microphone',
    chunkSize: 64,
    chunkDuration: 3.0,
    chunkSizeMode: 'duration',
    format: 'mp3'
  },
  transcriptionSettings: {
    enabled: false,
    serverUrl: 'ws://localhost:8770',
    language: 'ja',
    model: 'small'
  }
})

describe('TitleBar（S10: 音源メニュー）', () => {
  beforeEach(() => {
    window.electronAPI = createMockElectronAPI()
    window.localStorage.clear()
    resetMockAudioWorklet()
    probe.ctx = null
    // tests/setup.ts が用意する enumerateDevices モックを今回のデバイスに差し替える
    vi.mocked(navigator.mediaDevices.enumerateDevices).mockResolvedValue(
      micDevices as MediaDeviceInfo[]
    )
  })

  const renderBar = async () => {
    await act(async () => {
      render(
        <SettingsProvider>
          <WorkspaceProvider>
            <RecordingProvider>
              <SettingsModalProvider>
                <AudioImportProvider>
                  <Probe />
                  <WsProbe />
                  <TitleBar />
                </AudioImportProvider>
              </SettingsModalProvider>
            </RecordingProvider>
          </WorkspaceProvider>
        </SettingsProvider>
      )
    })
    // UP-3: 開始ボタンは会話選択中のみ表示されるため選択状態にする
    await act(async () => {
      wsProbe.ws!.select({ kind: 'session', sessionId: 'sess-1' })
    })
  }

  const openMenu = async () => {
    await act(async () => {
      fireEvent.click(screen.getByTestId('new-conversation-menu'))
    })
    await waitFor(() => {
      expect(screen.getByText('既定のマイク')).toBeTruthy()
    })
  }

  const defaultItem = (): HTMLElement =>
    screen.getByText('既定のマイク').closest('button') as HTMLElement

  it('デバイス未選択時は Default が選択中として表示される', async () => {
    await renderBar()
    await openMenu()
    // micDeviceId=null → Default に ✓
    expect(defaultItem().getAttribute('aria-checked')).toBe('true')
    // 列挙されたデバイスも並ぶ
    expect(screen.getByText('マイクA')).toBeTruthy()
  })

  it('デバイスを選ぶと Default の選択が外れる', async () => {
    await renderBar()
    await openMenu()
    await act(async () => {
      fireEvent.click(screen.getByText('マイクA'))
    })
    // メニューは閉じる → 開き直す
    await openMenu()
    expect(defaultItem().getAttribute('aria-checked')).toBe('false')
    expect(
      (screen.getByText('マイクA').closest('button') as HTMLElement).getAttribute('aria-checked')
    ).toBe('true')
  })

  it('開始処理中はボタンが「開始中…」+スピナーになり無効化される', async () => {
    mockAudioWorklet.mode = 'pending'
    await renderBar()

    await act(async () => {
      void probe.ctx!.startRecording(makeConfig())
    })

    const btn = screen.getByTestId('new-conversation') as HTMLButtonElement
    await waitFor(() => {
      expect(btn.textContent).toContain('開始中')
    })
    expect(btn.disabled).toBe(true)
    expect(btn.querySelector('.spin')).toBeTruthy()
    // ▾ も操作不可
    expect((screen.getByTestId('new-conversation-menu') as HTMLButtonElement).disabled).toBe(true)

    // 開始完了で元に戻る
    await act(async () => {
      resolvePendingStarts()
    })
    await waitFor(() => {
      expect(screen.queryByTestId('new-conversation')).toBeNull()
    })
  })

  it('開始ボタン押下で録音開始後に新セッションが自動選択される', async () => {
    await renderBar()
    // renderBar 内で sess-1 が選択済み。開始すると新セッションに切り替わるはず
    await act(async () => {
      fireEvent.click(screen.getByTestId('new-conversation'))
    })
    await waitFor(() => {
      expect(probe.ctx!.isRecording).toBe(true)
    })
    const sessionId = probe.ctx!.recordingFile?.sessionId
    expect(sessionId).toBeTruthy()
    expect(sessionId).not.toBe('sess-1')
    await waitFor(() => {
      expect(wsProbe.ws!.selection).toEqual({ kind: 'session', sessionId })
    })
    // 後始末: 停止
    await act(async () => {
      await probe.ctx!.stopRecording()
    })
  })

  it('ST-1: 開始ボタンに現在の音源ラベルが表示される', async () => {
    await renderBar()
    expect(screen.getByTestId('new-conversation').textContent).toBe('● 新しい会話 · マイク')

    // 「両方」を選ぶとラベルが変わり localStorage に残る
    await openMenu()
    await act(async () => {
      fireEvent.click(screen.getByText('両方'))
    })
    expect(screen.getByTestId('new-conversation').textContent).toBe('● 新しい会話 · 両方')
    expect(window.localStorage.getItem('koeNote_sourceChoice')).toBe('both')
  })

  it('ST-1: 保存済みの音源・マイク選択が起動時に復元される', async () => {
    window.localStorage.setItem('koeNote_sourceChoice', 'desktop')
    window.localStorage.setItem('koeNote_micDeviceId', 'mic-b')
    await renderBar()

    expect(screen.getByTestId('new-conversation').textContent).toBe('● 新しい会話 · PC 音声')
    await openMenu()
    expect(
      (screen.getByText('マイクB').closest('button') as HTMLElement).getAttribute('aria-checked')
    ).toBe('true')
    expect(defaultItem().getAttribute('aria-checked')).toBe('false')
  })

  it('ST-1: 不正な保存値はマイクにフォールバックする', async () => {
    window.localStorage.setItem('koeNote_sourceChoice', 'invalid')
    await renderBar()
    expect(screen.getByTestId('new-conversation').textContent).toBe('● 新しい会話 · マイク')
  })

  it('UP-3: 会話未選択のときは開始ボタンを表示しない', async () => {
    await act(async () => {
      render(
        <SettingsProvider>
          <WorkspaceProvider>
            <RecordingProvider>
              <SettingsModalProvider>
                <AudioImportProvider>
                  <Probe />
                  <TitleBar />
                </AudioImportProvider>
              </SettingsModalProvider>
            </RecordingProvider>
          </WorkspaceProvider>
        </SettingsProvider>
      )
    })
    expect(screen.queryByTestId('new-conversation')).toBeNull()
    expect(screen.queryByTestId('new-conversation-menu')).toBeNull()
  })


  it('アプリメニュー: ボタン押下でメニューが開き項目が表示される', async () => {
    await renderBar()
    expect(screen.queryByTestId('app-menu-popup')).toBeNull()
    await act(async () => {
      fireEvent.click(screen.getByTestId('app-menu'))
    })
    await waitFor(() => {
      expect(screen.getByTestId('app-menu-popup')).toBeTruthy()
    })
    expect(screen.getByTestId('app-menu-open-file').textContent).toContain('ファイルを開く')
    expect(screen.getByTestId('app-menu-open-settings').textContent).toContain('設定を開く')
    expect(screen.getByTestId('app-menu-quit').textContent).toContain('アプリを終了する')
  })

  it('アプリメニュー: 「ファイルを開く」で選択ファイルが取り込まれる', async () => {
    await renderBar()
    const wavBytes = new Uint8Array([82, 73, 70, 70])
    const selectMock = vi.fn().mockResolvedValue({ name: 'sample.wav', data: wavBytes })
    window.electronAPI.selectAudioFile = selectMock
    await act(async () => {
      fireEvent.click(screen.getByTestId('app-menu'))
    })
    await act(async () => {
      fireEvent.click(screen.getByTestId('app-menu-open-file'))
    })
    await waitFor(() => {
      expect(selectMock.mock.calls.length).toBe(1)
    })
    // メニューは閉じる
    await waitFor(() => {
      expect(screen.queryByTestId('app-menu-popup')).toBeNull()
    })
  })

  it('アプリメニュー: 「ファイルを開く」キャンセル時は何もしない', async () => {
    await renderBar()
    const selectMock = vi.fn().mockResolvedValue(null)
    window.electronAPI.selectAudioFile = selectMock
    await act(async () => {
      fireEvent.click(screen.getByTestId('app-menu'))
    })
    await act(async () => {
      fireEvent.click(screen.getByTestId('app-menu-open-file'))
    })
    // エラーなく終了する
    expect(selectMock.mock.calls.length).toBe(1)
  })

  it('アプリメニュー: 「アプリを終了する」で windowClose が呼ばれる', async () => {
    await renderBar()
    const closeSpy = vi.spyOn(window.electronAPI, 'windowClose')
    await act(async () => {
      fireEvent.click(screen.getByTestId('app-menu'))
    })
    await act(async () => {
      fireEvent.click(screen.getByTestId('app-menu-quit'))
    })
    await waitFor(() => {
      expect(closeSpy).toHaveBeenCalled()
    })
  })

  it('アプリメニュー: 「設定を開く」で設定モーダルが開く', async () => {
    await renderBar()
    await act(async () => {
      fireEvent.click(screen.getByTestId('app-menu'))
    })
    await act(async () => {
      fireEvent.click(screen.getByTestId('app-menu-open-settings'))
    })
    await waitFor(() => {
      expect(document.querySelector('.sm-overlay')).not.toBeNull()
    })
  })

})
