// @vitest-environment jsdom
/**
 * startupGuard のテスト（SH-4）
 *
 * - hasElectronAPI の真偽判定
 * - ElectronApiMissingView がエラー表示＋再読み込みボタンを持つこと
 * - レンダリングしても window.electronAPI にモックを勝手に生やさないこと
 *   （SH-1 で廃止した自動フォールバックの回帰防止）
 */
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { hasElectronAPI, ElectronApiMissingView } from '@renderer/app/startupGuard'

describe('hasElectronAPI', () => {
  it('electronAPI があれば true を返す', () => {
    expect(hasElectronAPI({ electronAPI: {} })).toBe(true)
  })

  it('electronAPI が未定義なら false を返す', () => {
    expect(hasElectronAPI({})).toBe(false)
  })

  it('electronAPI が null なら false を返す', () => {
    expect(hasElectronAPI({ electronAPI: null })).toBe(false)
  })
})

describe('ElectronApiMissingView', () => {
  it('エラーメッセージと再読み込みボタンを表示する', () => {
    render(<ElectronApiMissingView />)

    expect(screen.getByTestId('electron-api-missing')).toBeTruthy()
    expect(screen.getByText('Electron との接続初期化に失敗しました')).toBeTruthy()
    expect(screen.getByText(/preload スクリプトの読み込みに失敗したか/)).toBeTruthy()
    expect(screen.getByText('再読み込み')).toBeTruthy()
  })

  it('レンダリングしても window.electronAPI にモックを生やさない', () => {
    // tests/setup.ts がグローバルにモックを注入しているため一旦削除し、
    // コンポーネント自身が再代入しないことを確認してから復元する
    const win = window as { electronAPI?: unknown }
    const original = win.electronAPI
    delete win.electronAPI
    try {
      expect(win.electronAPI).toBeUndefined()
      render(<ElectronApiMissingView />)
      expect(win.electronAPI).toBeUndefined()
    } finally {
      win.electronAPI = original
    }
  })
})
