// @vitest-environment jsdom
/**
 * 実行中のUIツリー（App から到達可能なもの）のスモークテスト
 *
 * 目的: デッドコード削除・リファクタリング中に、
 * 「到達可能なliveツリーが壊れていない」ことを最速で検知する。
 * 振る舞いの詳細ではなく、マウントが通ることと
 * 3ペインシェルが描画されることを担保する。
 *
 * 注意: この環境では Testing Library の findBy* が別 document を掴む事例が
 * 確認できているため、render が返した container を within() で直接検索し、
 * 待機は waitFor で行う。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { render, within, waitFor } from '@testing-library/react'
import App from '@renderer/app/App'
import { installElectronAPI } from '../mocks/electronAPI'

describe('App スモークテスト', () => {
  beforeEach(() => {
    installElectronAPI()
  })

  it('App がクラッシュせずにマウントされる', () => {
    const { container } = render(<App />)
    expect(within(container).getByTestId('main-layout')).toBeInTheDocument()
  })

  it('3ペイン（会話一覧・会話・記録）とステータスバーが描画される', async () => {
    const { container } = render(<App />)
    await waitFor(() => {
      expect(within(container).getByTestId('main-layout')).toBeInTheDocument()
    })
    expect(within(container).getByTestId('conversation-list')).toBeInTheDocument()
    expect(within(container).getByTestId('statusbar')).toBeInTheDocument()
    // 空状態の中央は「新しい会話」ボタンのみ
    expect(within(container).getAllByTestId('new-conversation-empty').length).toBeGreaterThan(0)
    expect(within(container).queryByText(/エラーが発生/)).not.toBeInTheDocument()
  })

  it('旧タブ UI が描画されない', () => {
    const { container } = render(<App />)
    expect(within(container).queryByText('Welcome')).not.toBeInTheDocument()
    expect(within(container).queryByText(/音声録音・文字起こしアプリ/)).not.toBeInTheDocument()
  })
})
