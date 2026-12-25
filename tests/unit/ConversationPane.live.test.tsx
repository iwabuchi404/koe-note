// @vitest-environment jsdom
/**
 * ConversationPane - 会話中→会話後の遷移（S5 完了条件）
 *
 * - 録音開始で会話中ビュー（経過時間・停止・音量メーター）
 * - 文字起こし結果がライブ本文に並ぶ
 * - 停止すると同じセッションが会話後ビューで開く
 */
import { describe, it, expect, vi } from 'vitest'
import { act, screen, waitFor, fireEvent } from '@testing-library/react'
import {
  SESSION_ID,
  api,
  probe,
  setFailStart,
  makeConfig,
  emitChunkAndTranscription,
  renderPane,
  lastService
} from '../helpers/conversationPaneHarness'

describe('ConversationPane（S5: 会話中→会話後）', () => {
  it('録音開始→ライブ表示→停止で同じ会話が会話後で開く', async () => {
    await renderPane()

    // 空状態
    expect(screen.getByTestId('new-conversation-empty')).toBeTruthy()

    // 録音開始 → 会話中ビュー
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    expect(screen.getByTestId('rec-badge')).toBeTruthy()
    expect(screen.getByTestId('stop-recording')).toBeTruthy()
    expect(screen.getByTestId('volume-meter')).toBeTruthy()
    expect(screen.queryByTestId('ideas-button')).toBeNull()

    // 文字起こし結果がライブ本文に出る
    await emitChunkAndTranscription('ライブの発言です')
    await waitFor(() => {
      expect(screen.getByText('ライブの発言です')).toBeTruthy()
    })

    // 停止 → 会話後ビューで同じセッションが開く
    await act(async () => {
      screen.getByTestId('stop-recording').click()
    })
    await waitFor(() => {
      expect(screen.getByTestId('conversation-title')).toBeTruthy()
    })
    expect(api.sessionLoad).toHaveBeenCalledWith(SESSION_ID)
    // 会話中 UI は消える
    expect(screen.queryByTestId('rec-badge')).toBeNull()
  })


  it('録音中に過去の会話を選択すると会話後ビューに切り替わり、録音セッションに戻すとライブに戻る', async () => {
    await renderPane()

    // 録音開始 → ライブ表示
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    expect(screen.getByTestId('rec-badge')).toBeTruthy()
    const recordingSessionId = probe.ctx!.recordingFile?.sessionId
    expect(recordingSessionId).toBeTruthy()

    // 過去の会話を選択 → ライブ UI が消えて会話後ビューが開く（録音は継続）
    await act(async () => {
      probe.ws!.select({ kind: 'session', sessionId: SESSION_ID + '_past' })
    })
    await waitFor(() => {
      expect(screen.getByTestId('conversation-title')).toBeTruthy()
    })
    expect(screen.queryByTestId('rec-badge')).toBeNull()
    expect(screen.queryByTestId('stop-recording')).toBeNull()
    // 録音自体は継続している
    expect(probe.ctx!.isRecording).toBe(true)

    // 録音中セッションに選択を戻す → ライブビューに復帰
    await act(async () => {
      probe.ws!.select({ kind: 'session', sessionId: recordingSessionId! })
    })
    await waitFor(() => {
      expect(screen.getByTestId('rec-badge')).toBeTruthy()
    })
    expect(screen.getByTestId('stop-recording')).toBeTruthy()

    // 停止して後始末
    await act(async () => {
      screen.getByTestId('stop-recording').click()
    })
  })

  it('ST-1: 空状態は音源ラジオに保存済み選択が反映される（UP-3）', async () => {
    window.localStorage.setItem('koeNote_sourceChoice', 'both')
    await renderPane()
    expect(screen.getByTestId('new-conversation-empty').textContent).toContain('新しい会話を開始')
    expect(screen.getByTestId('empty-source-both').getAttribute('aria-checked')).toBe('true')
    expect(screen.getByTestId('empty-source-microphone').getAttribute('aria-checked')).toBe('false')
  })

  it('UP-3: 空状態で音源を選ぶと選択が切り替わり保存される', async () => {
    await renderPane()
    fireEvent.click(screen.getByTestId('empty-source-desktop'))
    expect(screen.getByTestId('empty-source-desktop').getAttribute('aria-checked')).toBe('true')
    expect(window.localStorage.getItem('koeNote_sourceChoice')).toBe('desktop')
  })

  it('UP-3: デスクトップ音のみのときマイク選択は無効化される', async () => {
    await renderPane()
    // 既定はマイク → 有効
    expect((screen.getByTestId('empty-mic-select') as HTMLSelectElement).disabled).toBe(false)
    fireEvent.click(screen.getByTestId('empty-source-desktop'))
    expect((screen.getByTestId('empty-mic-select') as HTMLSelectElement).disabled).toBe(true)
    // both に戻すと有効
    fireEvent.click(screen.getByTestId('empty-source-both'))
    expect((screen.getByTestId('empty-mic-select') as HTMLSelectElement).disabled).toBe(false)
  })

  it('UP-3: 空状態のマイク選択肢に既定のマイクと列挙デバイスが並ぶ', async () => {
    // default/communications 仮想デバイスは除外され、実デバイスのみ並ぶ
    vi.mocked(navigator.mediaDevices.enumerateDevices).mockResolvedValue([
      { deviceId: 'default', kind: 'audioinput', label: '既定 - マイクA', groupId: 'g', toJSON: () => ({}) },
      { deviceId: 'mic-a', kind: 'audioinput', label: 'マイクA', groupId: 'g', toJSON: () => ({}) }
    ] as MediaDeviceInfo[])
    await renderPane()
    const select = screen.getByTestId('empty-mic-select') as HTMLSelectElement
    await waitFor(() => {
      const labels = Array.from(select.options).map((o) => o.textContent)
      expect(labels[0]).toBe('既定のマイク')
      expect(labels).toContain('マイクA')
      // 'default' 仮想デバイス（既定 - マイクA）は二重表示されない
      expect(labels).not.toContain('既定 - マイクA')
    })
  })

  it('UP-3: 空状態に D&D 案内が出る', async () => {
    await renderPane()
    expect(screen.getByText('音声ファイルを左の一覧へドロップして取り込むこともできます')).toBeTruthy()
  })

  it('ST-1: 開始失敗でエラーバナーが出て × で閉じられる', async () => {
    setFailStart(true)
    await renderPane()

    await act(async () => {
      await expect(probe.ctx!.startRecording(makeConfig())).rejects.toThrow()
    })

    // ライブビューは開かず、代わりにエラーバナーが出る
    expect(screen.queryByTestId('rec-badge')).toBeNull()
    const banner = screen.getByTestId('start-error')
    expect(banner.textContent).toContain('[microphone] 録音開始失敗')

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '閉じる' }))
    })
    expect(screen.queryByTestId('start-error')).toBeNull()
  })

  it('マイク未許可のバナーから OS のマイク設定を開ける', async () => {
    window.electronAPI.getMicrophoneAccess = vi.fn().mockResolvedValue('denied')
    window.electronAPI.openMicrophoneSettings = vi.fn().mockResolvedValue(undefined)
    await renderPane()

    await act(async () => {
      await expect(probe.ctx!.startRecording(makeConfig())).rejects.toThrow()
    })

    expect(screen.getByTestId('start-error').textContent).toContain('マイクの使用が許可されていません')
    fireEvent.click(screen.getByRole('button', { name: 'マイクの設定を開く' }))
    expect(window.electronAPI.openMicrophoneSettings).toHaveBeenCalledTimes(1)
  })

  it('マイク以外の開始失敗では設定ボタンを出さない', async () => {
    setFailStart(true)
    await renderPane()
    await act(async () => {
      await expect(probe.ctx!.startRecording(makeConfig())).rejects.toThrow()
    })
    expect(screen.queryByRole('button', { name: 'マイクの設定を開く' })).toBeNull()
  })

  it('ST-4: 上スクロール中は自動追従せず「↓ 最新へ」で復帰できる', async () => {
    await renderPane()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    await emitChunkAndTranscription('1行目です', 1)
    await emitChunkAndTranscription('2行目です', 2)

    const body = screen.getByTestId('conversation-body')
    // jsdom はレイアウトを持たないためスクロール寸法を差し込む
    Object.defineProperty(body, 'scrollHeight', { value: 1000, configurable: true })
    Object.defineProperty(body, 'clientHeight', { value: 200, configurable: true })

    // 下端に追従中は「最新へ」は出ない
    expect(screen.queryByTestId('jump-latest')).toBeNull()

    // 上へ読み返す（下端から 800px 離れる）→ 追従解除
    body.scrollTop = 0
    fireEvent.scroll(body)
    await waitFor(() => {
      expect(screen.getByTestId('jump-latest')).toBeTruthy()
    })

    // 新しい行が来ても追従しない（読み返し位置を維持）
    await emitChunkAndTranscription('3行目です', 3)
    expect(body.scrollTop).toBe(0)

    // 「↓ 最新へ」で最下部へ戻り追従再開
    await act(async () => {
      fireEvent.click(screen.getByTestId('jump-latest'))
    })
    expect(body.scrollTop).toBe(1000)
    await waitFor(() => {
      expect(screen.queryByTestId('jump-latest')).toBeNull()
    })

    // 追従復帰後は新しい行でまた最下部へ進む
    body.scrollTop = 500
    Object.defineProperty(body, 'scrollHeight', { value: 1200, configurable: true })
    await emitChunkAndTranscription('4行目です', 4)
    expect(body.scrollTop).toBe(1200)
  })

  it('ST-4: 会話中にタイトルと複数行メモを保存できる', async () => {
    await renderPane()
    await act(async () => {
      await probe.ctx!.startRecording(makeConfig())
    })
    expect(screen.getByTestId('rec-badge')).toBeTruthy()

    // タイトルその場編集: クリック→入力→Enter で sessionUpdate
    await act(async () => {
      fireEvent.click(screen.getByTestId('conversation-title'))
    })
    const titleInput = screen.getByTestId('title-input')
    fireEvent.change(titleInput, { target: { value: 'ライブ中に決めたタイトル' } })
    await act(async () => {
      fireEvent.keyDown(titleInput, { key: 'Enter' })
    })
    await waitFor(() => {
      expect(api.sessionUpdate).toHaveBeenCalledWith(SESSION_ID, {
        meta: { title: 'ライブ中に決めたタイトル' }
      })
    })

    // メモ: 右ペイン「＋ メモ」→ textarea に複数行入力 → blur でメモブロックとして保存
    await act(async () => {
      fireEvent.click(screen.getByTestId('add-memo-block'))
    })
    const memoTextarea = document.querySelector<HTMLTextAreaElement>('[data-testid^="memo-text-"]')!
    expect(memoTextarea).toBeTruthy()
    fireEvent.change(memoTextarea, { target: { value: '1行目のメモ\n2行目のメモ' } })
    await act(async () => {
      fireEvent.blur(memoTextarea)
    })
    await waitFor(() => {
      const calls = vi.mocked(api.sessionUpdate).mock.calls
      const withPacks = calls
        .map(([, patch]) => patch)
        .filter((pp) => pp?.meta?.contextPacks)
        .at(-1)
      expect(withPacks).toBeTruthy()
      const packs = withPacks!.meta!.contextPacks!
      const memoBlocks = packs[0].blocks.filter((b) => b.type === 'memo')
      expect(memoBlocks.some((b) => b.type === 'memo' && b.text === '1行目のメモ\n2行目のメモ')).toBe(true)
    })
  })
})

