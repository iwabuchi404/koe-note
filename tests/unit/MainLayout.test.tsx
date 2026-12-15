// @vitest-environment jsdom
/**
 * MainLayout - ペイン幅のドラッグリサイズ
 *
 * - 左右ハンドルのドラッグで grid の列幅が変わる
 * - 幅は最小・最大にクランプされる
 * - localStorage に保持される
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, render, screen, fireEvent } from '@testing-library/react'
import React from 'react'
import MainLayout from '@renderer/app/components/MainLayout/MainLayout'
import { SettingsProvider } from '@renderer/features/settings/SettingsContext'
import { WorkspaceProvider } from '@renderer/features/workspace/WorkspaceContext'
import { RecordingProvider } from '@renderer/features/recording/RecordingContext'
import { createMockElectronAPI } from '@renderer/shared/utils/MockElectronAPI'

const renderLayout = () =>
  render(
    <SettingsProvider>
      <RecordingProvider>
        <WorkspaceProvider>
          <MainLayout />
        </WorkspaceProvider>
      </RecordingProvider>
    </SettingsProvider>
  )

const cols = (): HTMLElement => screen.getByTestId('main-layout')

/** jsdom には PointerEvent が無いため MouseEvent で pointer* 型のイベントを作る */
const ptr = (type: 'pointerdown' | 'pointermove' | 'pointerup', clientX: number): MouseEvent =>
  new MouseEvent(type, { bubbles: true, cancelable: true, clientX, buttons: 1 })

const drag = async (handle: HTMLElement, fromX: number, toX: number): Promise<void> => {
  await act(async () => {
    fireEvent(handle, ptr('pointerdown', fromX))
    fireEvent(handle, ptr('pointermove', toX))
    fireEvent(handle, ptr('pointerup', toX))
  })
}

describe('MainLayout（ペインリサイズ）', () => {
  beforeEach(() => {
    window.electronAPI = createMockElectronAPI()
    localStorage.clear()
  })

  it('左ハンドルのドラッグで左ペイン幅が変わり localStorage に保存される', async () => {
    renderLayout()
    expect(cols().style.gridTemplateColumns).toContain('230px')

    await drag(screen.getByTestId('resize-left'), 230, 280)

    expect(cols().style.gridTemplateColumns).toContain('280px')
    expect(localStorage.getItem('koeNote_paneLeft')).toBe('280')
  })

  it('右ハンドルのドラッグは逆方向（左へ引くと広がる）', async () => {
    renderLayout()
    await drag(screen.getByTestId('resize-right'), 900, 850)
    // 270 + (900-850) = 320
    expect(cols().style.gridTemplateColumns).toContain('320px')
  })

  it('幅は最小・最大にクランプされる', async () => {
    renderLayout()
    const handle = screen.getByTestId('resize-left')
    await drag(handle, 230, 0)
    expect(cols().style.gridTemplateColumns).toContain('160px')

    await drag(handle, 160, 2000)
    expect(cols().style.gridTemplateColumns).toContain('480px')
  })

  it('保存済みの幅を初期値に使う', () => {
    localStorage.setItem('koeNote_paneLeft', '300')
    localStorage.setItem('koeNote_paneRight', '350')
    renderLayout()
    expect(cols().style.gridTemplateColumns).toBe('300px 6px 1fr 6px 350px')
  })
})
