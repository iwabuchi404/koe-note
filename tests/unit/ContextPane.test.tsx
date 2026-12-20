// @vitest-environment jsdom
/**
 * ContextPane - 右ペイン「コンテキストノート」（CB-3/CB-5）
 *
 * 固定する挙動:
 *   - ベース用途切替がコピー内容に反映される
 *   - ＋メモで空メモブロック追加・blur で本文保存・空のままなら自動削除
 *   - メモ種別ピル/引用タグの循環、↑↓並べ替え、複製、削除
 *   - プレビュー展開にコピー本文が出る
 *   - 空状態ガイドと「会話全体を対象」注記
 *   - 旧形式（readOnly）では編集系を出さないがコピーはできる
 */
import { describe, it, expect, vi } from 'vitest'
import { act, screen, waitFor, fireEvent } from '@testing-library/react'
import type { ContextPack } from '@shared/contextBlocks'
import type { Session } from '@shared/session'
import { mergeSessionMeta } from '@shared/session'
import {
  SESSION_ID,
  api,
  probe,
  markedSession,
  markedTranscript,
  renderPane
} from '../helpers/conversationPaneHarness'

/**
 * sessionUpdate の書き込みを sessionLoad に反映するミラーモック。
 * 静的モックのままだと楽観反映後の読み直しでブロックが消えてしまうため。
 */
const mirrorSession = (initial: Session): void => {
  let current = initial
  api.sessionLoad = vi.fn().mockImplementation(() => Promise.resolve(current))
  api.sessionUpdate = vi.fn().mockImplementation((_id: string, patch: { meta?: Parameters<typeof mergeSessionMeta>[1] }) => {
    if (patch?.meta) current = mergeSessionMeta(current, patch.meta)
    return Promise.resolve(undefined)
  })
}

const selectSession = async (): Promise<void> => {
  await act(async () => {
    probe.ws!.select({ kind: 'session', sessionId: SESSION_ID })
  })
  await waitFor(() => {
    expect(screen.getByTestId('conversation-title')).toBeTruthy()
  })
}

const setupClipboard = (): ReturnType<typeof vi.fn> => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.assign(navigator, { clipboard: { writeText } })
  return writeText
}

/** 最後に永続化された contextPacks を取り出す */
const lastPacks = (): ContextPack[] => {
  const patches = vi
    .mocked(api.sessionUpdate)
    .mock.calls.map(([, patch]) => patch)
    .filter((p) => p?.meta?.contextPacks)
  return patches.at(-1)!.meta!.contextPacks!
}

/** 表示中のブロックカード数（見出しカウントは廃止したため DOM を数える） */
const blockCount = (): number => document.querySelectorAll('.cblock').length

const memoTextarea = (): HTMLTextAreaElement =>
  document.querySelector<HTMLTextAreaElement>('[data-testid^="memo-text-"]')!

describe('ContextPane', () => {
  it('空状態では muted ガイドが出て、全文チェックは ▾ メニュー内で固定される', async () => {
    mirrorSession(markedSession)
    api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)
    // markedSession は marks を持つためブロック 0 件にしたセッションを使う
    api.sessionLoad = vi.fn().mockResolvedValue({ ...markedSession, meta: {} })
    await renderPane()
    await selectSession()

    expect(screen.getByTestId('note-empty-guide').textContent).toContain('まだ引用やメモはありません')
    // ステータス行は用途＋全文含有を示す
    expect(screen.getByTestId('copy-status').textContent).toContain('まとめる')
    expect(screen.getByTestId('copy-status').textContent).toContain('会話全体を含む')
    // ▾ メニュー内の全文チェックはブロック未追加時に固定される
    await act(async () => {
      screen.getByTestId('copy-options-toggle').click()
    })
    const checkbox = screen.getByTestId('include-full-transcript') as HTMLInputElement
    expect(checkbox.checked).toBe(true)
    expect(checkbox.disabled).toBe(true)
  })

  it('＋メモで空メモブロックが追加され、入力して blur すると永続化される', async () => {
    mirrorSession({ ...markedSession, meta: {} })
    api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)
    await renderPane()
    await selectSession()

    await act(async () => {
      screen.getByTestId('add-memo-block').click()
    })
    expect(blockCount()).toBe(1)

    fireEvent.change(memoTextarea(), { target: { value: '訂正: コエノトは KoeNote' } })
    await act(async () => {
      fireEvent.blur(memoTextarea())
    })
    await waitFor(() => {
      const blocks = lastPacks()[0].blocks
      expect(blocks.some((b) => b.type === 'memo' && b.text === '訂正: コエノトは KoeNote')).toBe(true)
    })
  })

  it('空のまま blur した新規メモは自動削除される', async () => {
    mirrorSession({ ...markedSession, meta: {} })
    api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)
    await renderPane()
    await selectSession()

    await act(async () => {
      screen.getByTestId('add-memo-block').click()
    })
    expect(blockCount()).toBe(1)
    // 未入力のまま blur
    await act(async () => {
      fireEvent.blur(memoTextarea())
    })
    await waitFor(() => {
      expect(blockCount()).toBe(0)
    })
  })

  it('メモ種別ピルで メモ→訂正→背景 と循環する', async () => {
    mirrorSession({ ...markedSession, meta: {} })
    api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)
    await renderPane()
    await selectSession()

    await act(async () => {
      screen.getByTestId('add-memo-block').click()
    })
    fireEvent.change(memoTextarea(), { target: { value: 'メモ本文' } })
    await act(async () => {
      fireEvent.blur(memoTextarea())
    })
    await waitFor(() => {
      expect(lastPacks()[0].blocks.length).toBe(1)
    })
    const blockId = lastPacks()[0].blocks[0].id

    const pill = screen.getByTestId(`memo-label-${blockId}`)
    expect(pill.textContent).toBe('メモ')
    await act(async () => {
      pill.click()
    })
    await waitFor(() => {
      const block = lastPacks()[0].blocks[0]
      expect(block.type === 'memo' && block.label).toBe('correction')
    })
    expect(screen.getByTestId(`memo-label-${blockId}`).textContent).toBe('訂正')
  })

  it('↑↓ボタンでブロックを並べ替えできる', async () => {
    mirrorSession(markedSession)
    api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)
    await renderPane()
    await selectSession()
    // 旧 marks 由来の 2 引用ブロックがある
    await waitFor(() => {
      expect(blockCount()).toBe(2)
    })

    await act(async () => {
      screen.getByTestId('quote-legacy-mark-m2-up').click()
    })
    await waitFor(() => {
      const ids = lastPacks()[0].blocks.map((b) => b.id)
      expect(ids).toEqual(['legacy-mark-m2', 'legacy-mark-m1'])
    })
  })

  it('ドラッグ＆ドロップでブロックを並べ替えできる', async () => {
    mirrorSession(markedSession)
    api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)
    await renderPane()
    await selectSession()
    await waitFor(() => {
      expect(blockCount()).toBe(2)
    })

    const upper = screen.getByTestId('quote-block-legacy-mark-m1')
    const lower = screen.getByTestId('quote-block-legacy-mark-m2')
    const dataTransfer = { effectAllowed: '' }
    // m1（上）を m2（下）の下半分へドロップ → [m2, m1] になる
    // dragover 中にリアルタイムで移動する（clientY が大きい = 下半分 = m2 の後ろへ）
    fireEvent.dragStart(upper, { dataTransfer })
    fireEvent.dragOver(lower, { dataTransfer, clientY: 9999 })
    fireEvent.dragEnd(upper, { dataTransfer })

    await waitFor(() => {
      const ids = lastPacks()[0].blocks.map((b) => b.id)
      expect(ids).toEqual(['legacy-mark-m2', 'legacy-mark-m1'])
    })
  })

  it('複製で直後にコピーが挿入され、削除で消える', async () => {
    mirrorSession(markedSession)
    api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)
    await renderPane()
    await selectSession()
    await waitFor(() => {
      expect(blockCount()).toBe(2)
    })

    await act(async () => {
      screen.getByTestId('quote-legacy-mark-m1-duplicate').click()
    })
    await waitFor(() => {
      const blocks = lastPacks()[0].blocks
      expect(blocks.length).toBe(3)
      // 複製は m1 の直後に入り、範囲は同じで id は新規
      expect(blocks[1].type === 'quote' && blocks[1].start).toBe(4)
      expect(blocks[1].id).not.toBe('legacy-mark-m1')
    })

    await act(async () => {
      screen.getByTestId('quote-legacy-mark-m1-remove').click()
    })
    await waitFor(() => {
      const ids = lastPacks()[0].blocks.map((b) => b.id)
      expect(ids).not.toContain('legacy-mark-m1')
    })
  })

  it('ベース用途の切替がコピー内容とボタンラベルに反映される', async () => {
    mirrorSession(markedSession)
    api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)
    const writeText = setupClipboard()
    await renderPane()
    await selectSession()
    await waitFor(() => {
      expect(blockCount()).toBe(2)
    })

    // コピーボタンは常に「AI 用にコピー」、用途はステータス行に出る
    expect(screen.getByTestId('copy-for-ai').textContent).toContain('AI 用にコピー')
    expect(screen.getByTestId('copy-status').textContent).toContain('まとめる')
    // ▾ メニューのラジオで用途を切り替える
    await act(async () => {
      screen.getByTestId('copy-options-toggle').click()
    })
    await act(async () => {
      screen.getByTestId('copy-preset-decisions').click()
    })
    await waitFor(() => {
      expect(screen.getByTestId('copy-status').textContent).toContain('決定・TODO 抽出')
    })
    await act(async () => {
      screen.getByTestId('copy-for-ai').click()
    })
    await waitFor(() => {
      expect(writeText).toHaveBeenCalled()
    })
    const copied = writeText.mock.calls[0][0] as string
    expect(copied).toContain('決定事項とTODO')
    expect(copied).not.toContain('要点・決定事項・TODO（担当と期限があれば併記）を整理してください')
  })

  it('プレビュー展開でコピーされる本文が見える', async () => {
    mirrorSession(markedSession)
    api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)
    await renderPane()
    await selectSession()
    await waitFor(() => {
      expect(blockCount()).toBe(2)
    })

    expect(screen.queryByTestId('copy-preview')).toBeNull()
    // ▾ メニューからプレビューシートを開く
    await act(async () => {
      screen.getByTestId('copy-options-toggle').click()
    })
    await act(async () => {
      screen.getByTestId('open-preview-sheet').click()
    })
    const preview = screen.getByTestId('copy-preview')
    expect(preview.textContent).toContain('## 注目箇所・メモ')
    expect(preview.textContent).toContain('これが決定事項です')
    expect(preview.textContent).toContain('## 会話全体')
  })

  it('includeFullTranscript を外すと会話全体がコピーに含まれない', async () => {
    mirrorSession(markedSession)
    api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)
    const writeText = setupClipboard()
    await renderPane()
    await selectSession()
    await waitFor(() => {
      expect(blockCount()).toBe(2)
    })

    // ▾ メニュー内のチェックを外す
    await act(async () => {
      screen.getByTestId('copy-options-toggle').click()
    })
    fireEvent.click(screen.getByTestId('include-full-transcript'))
    await act(async () => {
      screen.getByTestId('copy-for-ai').click()
    })
    await waitFor(() => {
      expect(writeText).toHaveBeenCalled()
    })
    const copied = writeText.mock.calls[0][0] as string
    expect(copied).toContain('## 注目箇所・メモ')
    expect(copied).not.toContain('## 会話全体')
    // 印の無い発言（最初の発言です）は引用にも含まれない
    expect(copied).not.toContain('最初の発言です')
  })

  it('引用タグの循環で 重要→決定→疑問→引用 と変わり、疑問は紫の印になる', async () => {
    mirrorSession(markedSession)
    api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)
    await renderPane()
    await selectSession()
    await waitFor(() => {
      expect(blockCount()).toBe(2)
    })

    // m1 は decision。1 回押すと question になる
    await act(async () => {
      screen.getByTestId('quote-tag-legacy-mark-m1').click()
    })
    await waitFor(() => {
      const block = lastPacks()[0].blocks.find((b) => b.id === 'legacy-mark-m1')
      expect(block?.type === 'quote' && block.tag).toBe('question')
    })
    expect(screen.getByTestId('quote-tag-legacy-mark-m1').textContent).toBe('疑問')
    // 本文側のハイライトも question（紫）クラスに変わる
    await waitFor(() => {
      expect(document.querySelector('.ln mark.mkq')).toBeTruthy()
    })
  })

  it('旧形式（readOnly）では編集系を出さず、コピーとプレビューは使える', async () => {
    setupClipboard()
    await renderPane()
    await act(async () => {
      probe.ws!.select({
        kind: 'legacy',
        filename: 'sample.trans.txt',
        filePath: 'sample.webm',
        transcriptionPath: 'sample.trans.txt'
      })
    })
    await waitFor(() => {
      expect(screen.getByTestId('conversation-title')).toBeTruthy()
    })

    expect(screen.queryByTestId('add-memo-block')).toBeNull()
    // ベース切替・プレビュー・コピーは ▾ メニュー経由で利用できる
    expect(screen.getByTestId('copy-for-ai')).toBeTruthy()
    await act(async () => {
      screen.getByTestId('copy-options-toggle').click()
    })
    expect(screen.getByTestId('copy-preset-summary')).toBeTruthy()
    await act(async () => {
      screen.getByTestId('open-preview-sheet').click()
    })
    expect(screen.getByTestId('copy-preview').textContent).toContain('こんにちは')
  })

  it('none（タグなし）引用も本文が mkqt クラスでハイライトされる', async () => {
    mirrorSession(markedSession)
    api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)
    await renderPane()
    await selectSession()
    await waitFor(() => {
      expect(blockCount()).toBe(2)
    })

    // legacy-mark-m1 は decision。none へは 2 回（decision→question→none）で到達
    const tag = screen.getByTestId('quote-tag-legacy-mark-m1')
    await act(async () => {
      tag.click()
    })
    await act(async () => {
      screen.getByTestId('quote-tag-legacy-mark-m1').click()
    })
    await waitFor(() => {
      const block = lastPacks()[0].blocks.find((b) => b.id === 'legacy-mark-m1')
      expect(block?.type === 'quote' && block.tag).toBe('none')
    })
    // タグなしチップは「—」表示で、本文ハイライトは mkqt（薄いアクセント）になる
    expect(screen.getByTestId('quote-tag-legacy-mark-m1').textContent).toBe('—')
    await waitFor(() => {
      expect(document.querySelector('.ln mark.mkqt')).toBeTruthy()
    })
  })

  it('シートの開閉でブロック一覧の位置が変わらない（オーバーレイ）', async () => {
    mirrorSession(markedSession)
    api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)
    await renderPane()
    await selectSession()
    await waitFor(() => {
      expect(blockCount()).toBe(2)
    })

    // シートは .rbody の外・オーバーレイ（.xsheet）として描画される
    await act(async () => {
      screen.getByTestId('copy-options-toggle').click()
    })
    await act(async () => {
      screen.getByTestId('open-prompt-sheet').click()
    })
    const sheet = screen.getByTestId('note-sheet')
    expect(sheet.className).toContain('xsheet')
    // 一覧側の DOM はシート開閉で増減しない（インライン展開ではない）
    expect(blockCount()).toBe(2)
    expect(document.querySelector('.rbody .xsection')).toBeNull()

    await act(async () => {
      screen.getByTestId('custom-prompt-close').click()
    })
    expect(screen.queryByTestId('note-sheet')).toBeNull()
    expect(blockCount()).toBe(2)
  })

  // シートを開いて指示入力欄を返す
  const openPromptSheet = async (): Promise<HTMLTextAreaElement> => {
    await act(async () => {
      screen.getByTestId('copy-options-toggle').click()
    })
    await act(async () => {
      screen.getByTestId('open-prompt-sheet').click()
    })
    return screen.getByTestId('custom-prompt-input') as HTMLTextAreaElement
  }

  it('指示を開いて未編集のまま外しても「調整済み」にならない', async () => {
    mirrorSession(markedSession)
    api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)
    await renderPane()
    await selectSession()
    await waitFor(() => {
      expect(blockCount()).toBe(2)
    })

    const input = await openPromptSheet()
    await act(async () => {
      fireEvent.focus(input)
      fireEvent.blur(input)
    })
    expect(screen.getByTestId('copy-status').textContent).not.toContain('調整済み')
  })

  it('指示を調整したあと用途を切り替えると調整はクリアされる', async () => {
    mirrorSession(markedSession)
    api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)
    await renderPane()
    await selectSession()
    await waitFor(() => {
      expect(blockCount()).toBe(2)
    })

    const input = await openPromptSheet()
    await act(async () => {
      fireEvent.change(input, { target: { value: '箇条書き3行で' } })
      fireEvent.blur(input)
    })
    await waitFor(() => {
      expect(screen.getByTestId('copy-status').textContent).toContain('調整済み')
    })

    await act(async () => {
      screen.getByTestId('copy-options-toggle').click()
    })
    await act(async () => {
      screen.getByTestId('copy-preset-decisions').click()
    })
    await waitFor(() => {
      expect(screen.getByTestId('copy-status').textContent).toContain('決定・TODO 抽出')
    })
    expect(screen.getByTestId('copy-status').textContent).not.toContain('調整済み')
  })
})
