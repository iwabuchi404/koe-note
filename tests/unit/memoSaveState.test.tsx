// @vitest-environment jsdom
/**
 * メモ保存の結果表示と保存順序（reliability-plan 0.5a / A1・A8）
 *
 * 固定する挙動:
 *   - 保存成功でブロックに「保存しました」が出る
 *   - 保存失敗で失敗表示が残り、入力は消えず、再試行で救済される
 *   - 保存中の連続編集は直列化され、両方の内容が残る
 *   - 会話切り替え後に完了した保存は切り替え先の表示に反映されない
 *   - 空の新規メモは追加時の保存が終わってから自動削除される
 */
import { describe, it, expect, vi } from 'vitest'
import { act, screen, waitFor, fireEvent } from '@testing-library/react'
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

type MetaPatch = { meta?: Parameters<typeof mergeSessionMeta>[1] }

interface PendingSave {
  patch: MetaPatch
  resolve: () => void
  reject: (e: Error) => void
}

/**
 * sessionUpdate を手動解決にし、書き込みは解決時にミラーへ反映する。
 * 返り値で保留中の保存と現在のディスク内容を読めるようにする。
 */
const controlledMirror = (initialById: Record<string, Session>) => {
  const current: Record<string, Session> = { ...initialById }
  const pending: PendingSave[] = []
  api.sessionLoad = vi.fn().mockImplementation((id: string) => Promise.resolve(current[id]))
  api.sessionUpdate = vi.fn().mockImplementation((id: string, patch: MetaPatch) => {
    return new Promise<void>((resolve, reject) => {
      pending.push({
        patch,
        resolve: () => {
          if (patch?.meta) current[id] = mergeSessionMeta(current[id], patch.meta)
          resolve()
        },
        reject
      })
    })
  })
  return { pending, current }
}

const mirrorSession = (initial: Session): void => {
  let current = initial
  api.sessionLoad = vi.fn().mockImplementation(() => Promise.resolve(current))
  api.sessionUpdate = vi.fn().mockImplementation((_id: string, patch: MetaPatch) => {
    if (patch?.meta) current = mergeSessionMeta(current, patch.meta)
    return Promise.resolve(undefined)
  })
}

const selectSession = async (sessionId: string = SESSION_ID): Promise<void> => {
  await act(async () => {
    probe.ws!.select({ kind: 'session', sessionId })
  })
  await waitFor(() => {
    expect(screen.getByTestId('conversation-title')).toBeTruthy()
  })
}

const memoTextarea = (): HTMLTextAreaElement =>
  document.querySelector<HTMLTextAreaElement>('[data-testid^="memo-text-"]')!

const blockCount = (): number => document.querySelectorAll('.cblock').length

const addMemoAndCommit = async (text: string): Promise<string> => {
  await act(async () => {
    screen.getByTestId('add-memo-block').click()
  })
  const el = memoTextarea()
  const id = el.getAttribute('data-testid')!.replace('memo-text-', '')
  fireEvent.change(el, { target: { value: text } })
  await act(async () => {
    fireEvent.blur(el)
  })
  return id
}

/** 保留中の保存を1件だけ成功させる */
const resolveOne = async (pending: PendingSave[]): Promise<void> => {
  const save = pending.shift()
  if (!save) throw new Error('no pending save')
  await act(async () => {
    save.resolve()
  })
}

describe('memoSaveState', () => {
  it('保存成功でブロックに「保存しました」が表示される', async () => {
    mirrorSession({ ...markedSession, meta: {} })
    api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)
    await renderPane()
    await selectSession()

    const id = await addMemoAndCommit('手帳に残すメモ')
    await waitFor(() => {
      expect(screen.getByTestId(`memo-savestate-${id}`).textContent).toContain('保存しました')
    })
    // 永続化された内容にもテキストがある
    const patches = vi.mocked(api.sessionUpdate).mock.calls.map(([, p]) => p).filter((p) => p?.meta?.contextPacks)
    const blocks = patches.at(-1)!.meta!.contextPacks![0].blocks
    expect(blocks.some((b) => b.type === 'memo' && b.text === '手帳に残すメモ')).toBe(true)
  })

  it('保存失敗で失敗表示が残り、入力は消えず、再試行で保存される', async () => {
    const { pending } = controlledMirror({ [SESSION_ID]: { ...markedSession, meta: {} } })
    api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)
    await renderPane()
    await selectSession()

    // 追加時の保存は成功させる
    await act(async () => {
      screen.getByTestId('add-memo-block').click()
    })
    const el = memoTextarea()
    const id = el.getAttribute('data-testid')!.replace('memo-text-', '')
    await resolveOne(pending)

    // テキストを確定させ、その保存を失敗させる
    fireEvent.change(el, { target: { value: '失敗するはずのメモ' } })
    await act(async () => {
      fireEvent.blur(el)
    })
    await waitFor(() => {
      expect(pending.length).toBe(1)
    })
    await act(async () => {
      pending.shift()!.reject(new Error('write failed'))
    })

    // 失敗表示が出て、入力は残っている
    await waitFor(() => {
      expect(screen.getByTestId(`memo-savestate-${id}`).textContent).toContain('保存できませんでした')
    })
    expect(memoTextarea().value).toBe('失敗するはずのメモ')

    // 再試行で保存される
    await act(async () => {
      screen.getByTestId(`memo-saveretry-${id}`).click()
    })
    await waitFor(() => {
      expect(pending.length).toBe(1)
    })
    await resolveOne(pending)
    await waitFor(() => {
      expect(screen.getByTestId(`memo-savestate-${id}`).textContent).toContain('保存しました')
    })
  })

  it('保存中の連続編集は直列化され、両方の内容が残る', async () => {
    const { pending, current } = controlledMirror({ [SESSION_ID]: { ...markedSession, meta: {} } })
    api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)
    await renderPane()
    await selectSession()

    // 追加（保存1: 保留のまま）
    await act(async () => {
      screen.getByTestId('add-memo-block').click()
    })
    const el = memoTextarea()
    // テキスト確定（保存2）と種別ピル切替（保存3）を保存1の完了前に叩く
    fireEvent.change(el, { target: { value: '連続編集の本文' } })
    await act(async () => {
      fireEvent.blur(el)
    })
    const callsBeforeResolve = vi.mocked(api.sessionUpdate).mock.calls.length
    // 直列化されているので保存1しか発行されていない
    expect(callsBeforeResolve).toBe(1)

    // 保存1を終わらせると保存2が発行される
    await resolveOne(pending)
    await waitFor(() => {
      expect(vi.mocked(api.sessionUpdate).mock.calls.length).toBe(2)
    })
    // 保存2を終わらせると、残りがあれば続く。すべて解決する
    while (pending.length > 0) {
      await resolveOne(pending)
      await act(async () => {})
    }

    // 最終的なディスク内容にテキストが残っている
    const packs = current[SESSION_ID].meta?.contextPacks ?? []
    const blocks = packs[0]?.blocks ?? []
    expect(blocks.some((b) => b.type === 'memo' && b.text === '連続編集の本文')).toBe(true)
  })

  it('会話切り替え後に完了した保存は切り替え先の表示に反映されない', async () => {
    const OTHER_ID = '20261116_100000_b9c1'
    const otherSession: Session = {
      ...markedSession,
      id: OTHER_ID,
      meta: { title: '切り替え先の会話' }
    }
    const { pending } = controlledMirror({
      [SESSION_ID]: { ...markedSession, meta: {} },
      [OTHER_ID]: otherSession
    })
    api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)
    await renderPane()
    await selectSession()

    // 会話Aでメモを確定（保存は保留のまま）
    const id = await addMemoAndCommit('切替中に完了するメモ')
    await waitFor(() => {
      expect(pending.length).toBeGreaterThan(0)
    })

    // 会話Bへ切り替えてから、Aの保存を全部完了させる
    await selectSession(OTHER_ID)
    while (pending.length > 0) {
      await resolveOne(pending)
      await act(async () => {})
    }

    // 切り替え先にはAのメモブロックが出ない
    await act(async () => {})
    expect(document.querySelector('[data-testid^="memo-text-"]')).toBeNull()
    // ブロック id ベースの表示も残っていない
    expect(screen.queryByTestId(`memo-savestate-${id}`)).toBeNull()
  })

  it('空の新規メモは追加時の保存が終わってから自動削除される', async () => {
    const { pending } = controlledMirror({ [SESSION_ID]: { ...markedSession, meta: {} } })
    api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)
    await renderPane()
    await selectSession()

    // 追加（保存は保留のまま）して、入力せずすぐ blur する
    await act(async () => {
      screen.getByTestId('add-memo-block').click()
    })
    expect(blockCount()).toBe(1)
    await act(async () => {
      fireEvent.blur(memoTextarea())
    })
    // 保存中は削除されずに残る
    expect(blockCount()).toBe(1)

    // 追加時の保存が終わると削除される
    await resolveOne(pending)
    // 削除の保存も処理する
    while (pending.length > 0) {
      await resolveOne(pending)
      await act(async () => {})
    }
    await waitFor(() => {
      expect(blockCount()).toBe(0)
    })
  })

  it('書き込み成功後に再読込だけ失敗しても保存失敗にしない', async () => {
    // sessionUpdate は成功するが、その後の sessionLoad を1回だけ失敗させる
    let current: Session = { ...markedSession, meta: {} }
    let failNextLoad = false
    api.sessionLoad = vi.fn().mockImplementation(() => {
      if (failNextLoad) {
        failNextLoad = false
        return Promise.reject(new Error('read failed'))
      }
      return Promise.resolve(current)
    })
    api.sessionUpdate = vi.fn().mockImplementation((_id: string, patch: MetaPatch) => {
      if (patch?.meta) current = mergeSessionMeta(current, patch.meta)
      failNextLoad = true
      return Promise.resolve(undefined)
    })
    api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)
    await renderPane()
    await selectSession()

    const id = await addMemoAndCommit('書き込みは成功するメモ')
    // 再読込が失敗しても書き込みは成功しているので成功表示になる
    await waitFor(() => {
      expect(screen.getByTestId(`memo-savestate-${id}`).textContent).toContain('保存しました')
    })
    expect(screen.getByTestId(`memo-savestate-${id}`).textContent).not.toContain('保存できませんでした')
  })

  it('失敗後に別の編集の保存が成功すると失敗表示は消える', async () => {
    const { pending } = controlledMirror({ [SESSION_ID]: { ...markedSession, meta: {} } })
    api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)
    await renderPane()
    await selectSession()

    await act(async () => {
      screen.getByTestId('add-memo-block').click()
    })
    const el = memoTextarea()
    const id = el.getAttribute('data-testid')!.replace('memo-text-', '')
    await resolveOne(pending)

    // テキストの保存を失敗させる
    fireEvent.change(el, { target: { value: 'いったん失敗するメモ' } })
    await act(async () => {
      fireEvent.blur(el)
    })
    await waitFor(() => {
      expect(pending.length).toBe(1)
    })
    await act(async () => {
      pending.shift()!.reject(new Error('write failed'))
    })
    await waitFor(() => {
      expect(screen.getByTestId(`memo-savestate-${id}`).textContent).toContain('保存できませんでした')
    })

    // 種別ピル切替の保存が成功すれば、直列化でテキストも乗っているため失敗表示は消える
    await act(async () => {
      screen.getByTestId(`memo-label-${id}`).click()
    })
    await waitFor(() => {
      expect(pending.length).toBe(1)
    })
    await resolveOne(pending)
    // 失敗表示は消える（新しい保存の成功表示に変わる）
    await waitFor(() => {
      expect(screen.getByTestId(`memo-savestate-${id}`).textContent).not.toContain('保存できませんでした')
    })
  })

  it('保存失敗後に会話を切り替えても未保存の編集が復帰し再保存される', async () => {
    const OTHER_ID = '20261116_100000_b9c1'
    const otherSession: Session = {
      ...markedSession,
      id: OTHER_ID,
      meta: { title: '切り替え先の会話' }
    }
    const { pending, current } = controlledMirror({
      [SESSION_ID]: { ...markedSession, meta: {} },
      [OTHER_ID]: otherSession
    })
    api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)
    await renderPane()
    await selectSession()

    // メモを追加してテキストの保存を失敗させる
    await act(async () => {
      screen.getByTestId('add-memo-block').click()
    })
    const el = memoTextarea()
    const id = el.getAttribute('data-testid')!.replace('memo-text-', '')
    await resolveOne(pending)
    fireEvent.change(el, { target: { value: '持ち越す未保存メモ' } })
    await act(async () => {
      fireEvent.blur(el)
    })
    await waitFor(() => {
      expect(pending.length).toBe(1)
    })
    await act(async () => {
      pending.shift()!.reject(new Error('write failed'))
    })
    await waitFor(() => {
      expect(screen.getByTestId(`memo-savestate-${id}`).textContent).toContain('保存できませんでした')
    })

    // 別の会話へ切り替えてから戻る
    await selectSession(OTHER_ID)
    await selectSession()

    // 未保存の内容が復帰し、自動で再保存が発行される
    await waitFor(() => {
      expect(memoTextarea().value).toBe('持ち越す未保存メモ')
    })
    await waitFor(() => {
      expect(pending.length).toBe(1)
    })
    await resolveOne(pending)

    // 再保存が成功すれば失敗表示は消え、ディスクにも残る
    await waitFor(() => {
      const state = screen.queryByTestId(`memo-savestate-${id}`)
      expect(state === null || !state.textContent!.includes('保存できませんでした')).toBe(true)
    })
    const packs = current[SESSION_ID].meta?.contextPacks ?? []
    const blocks = packs[0]?.blocks ?? []
    expect(blocks.some((b) => b.type === 'memo' && b.text === '持ち越す未保存メモ')).toBe(true)
  })

  it('失敗確定が切り替えより遅れても、復帰時に正しい内容で再保存される', async () => {
    // レビュー検証シナリオ:
    // 会話Aで入力 → 保存完了前にBへ移動 → Aに戻る → 失敗確定 → 再試行
    // で内容が失われないこと
    const OTHER_ID = '20261116_100000_b9c1'
    const otherSession: Session = {
      ...markedSession,
      id: OTHER_ID,
      meta: { title: '切り替え先の会話' }
    }
    const { pending, current } = controlledMirror({
      [SESSION_ID]: { ...markedSession, meta: {} },
      [OTHER_ID]: otherSession
    })
    api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)
    await renderPane()
    await selectSession()

    // メモを追加し、テキストを確定（保存は保留のまま）
    await act(async () => {
      screen.getByTestId('add-memo-block').click()
    })
    const el = memoTextarea()
    const id = el.getAttribute('data-testid')!.replace('memo-text-', '')
    await resolveOne(pending)
    fireEvent.change(el, { target: { value: '遅延失敗から守るメモ' } })
    await act(async () => {
      fireEvent.blur(el)
    })
    await waitFor(() => {
      expect(pending.length).toBe(1)
    })

    // 保存が完了する前に会話Bへ移動し、Aへ戻る
    await selectSession(OTHER_ID)
    await selectSession()

    // 復帰時点で入力内容が戻っている（ディスクの空文字に戻らない）
    await waitFor(() => {
      expect(memoTextarea().value).toBe('遅延失敗から守るメモ')
    })

    // ここで元の保存を失敗させる（遅延確定）。
    // 直列化で復帰時の再保存が後続に乗っているので、それが発行されるまで待つ
    await act(async () => {
      pending.shift()!.reject(new Error('write failed'))
    })
    await waitFor(() => {
      expect(pending.length).toBe(1)
    })
    // 後続の再保存も失敗させ、手動再試行の経路を検証する
    await act(async () => {
      pending.shift()!.reject(new Error('write failed again'))
    })
    await waitFor(() => {
      expect(screen.getByTestId(`memo-savestate-${id}`).textContent).toContain('保存できませんでした')
    })
    // 失敗確定後も入力内容は残っている
    expect(memoTextarea().value).toBe('遅延失敗から守るメモ')

    // 手動で再試行: 退避した内容で保存され、空文字で上書きされない
    await act(async () => {
      screen.getByTestId(`memo-saveretry-${id}`).click()
    })
    await waitFor(() => {
      expect(pending.length).toBe(1)
    })
    await resolveOne(pending)
    await waitFor(() => {
      expect(screen.getByTestId(`memo-savestate-${id}`).textContent).toContain('保存しました')
    })
    const packs = current[SESSION_ID].meta?.contextPacks ?? []
    const blocks = packs[0]?.blocks ?? []
    expect(blocks.some((b) => b.type === 'memo' && b.text === '遅延失敗から守るメモ')).toBe(true)
  })

  it('別セッションの保存成功では失敗表示が消えない', async () => {
    // 会話Aを表示したまま、完了待ちだった会話Bの保存が成功しても
    // Aの失敗表示は残っていなければならない（直列化はセッション単位）
    const OTHER_ID = '20261116_100000_b9c1'
    const otherSession: Session = {
      ...markedSession,
      id: OTHER_ID,
      meta: { title: '会話B' }
    }
    const { pending } = controlledMirror({
      [SESSION_ID]: { ...markedSession, meta: {} },
      [OTHER_ID]: otherSession
    })
    api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)
    await renderPane()

    // 会話Bでメモを追加しテキストを確定。テキストの保存は保留のままにする
    await selectSession(OTHER_ID)
    await act(async () => {
      screen.getByTestId('add-memo-block').click()
    })
    const elB = memoTextarea()
    await act(async () => {})
    // B の追加保存だけ先に解決する
    const saveAddB = pending.shift()!
    await act(async () => {
      saveAddB.resolve()
    })
    fireEvent.change(elB, { target: { value: 'Bのメモ' } })
    await act(async () => {
      fireEvent.blur(elB)
    })
    await waitFor(() => {
      expect(pending.length).toBe(1)
    })
    const saveTextB = pending.shift()!

    // 会話Aへ移り、メモを追加してテキストの保存を失敗させる
    await selectSession()
    await act(async () => {
      screen.getByTestId('add-memo-block').click()
    })
    const elA = memoTextarea()
    const idA = elA.getAttribute('data-testid')!.replace('memo-text-', '')
    await waitFor(() => {
      expect(pending.length).toBe(1)
    })
    await resolveOne(pending)
    fireEvent.change(elA, { target: { value: 'Aの失敗するメモ' } })
    await act(async () => {
      fireEvent.blur(elA)
    })
    await waitFor(() => {
      expect(pending.length).toBe(1)
    })
    await act(async () => {
      pending.shift()!.reject(new Error('write failed'))
    })
    await waitFor(() => {
      expect(screen.getByTestId(`memo-savestate-${idA}`).textContent).toContain('保存できませんでした')
    })

    // Aを表示したままBの保存を成功させる。Aの失敗表示は残るべき
    await act(async () => {
      saveTextB.resolve()
    })
    await act(async () => {})
    expect(screen.getByTestId(`memo-savestate-${idA}`).textContent).toContain('保存できませんでした')
  })

  it('自動再保存が成功した場合、失敗表示は残らない', async () => {
    // レビュー検証シナリオ:
    // 会話Aで入力 → 保存完了前にBへ移動 → Aに戻る → 最初の保存が失敗
    // → 自動再保存が成功、で失敗表示が残ってはならない
    const OTHER_ID = '20261116_100000_b9c1'
    const otherSession: Session = {
      ...markedSession,
      id: OTHER_ID,
      meta: { title: '切り替え先の会話' }
    }
    const { pending, current } = controlledMirror({
      [SESSION_ID]: { ...markedSession, meta: {} },
      [OTHER_ID]: otherSession
    })
    api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)
    await renderPane()
    await selectSession()

    await act(async () => {
      screen.getByTestId('add-memo-block').click()
    })
    const el = memoTextarea()
    const id = el.getAttribute('data-testid')!.replace('memo-text-', '')
    await resolveOne(pending)
    fireEvent.change(el, { target: { value: '自動救済されるメモ' } })
    await act(async () => {
      fireEvent.blur(el)
    })
    await waitFor(() => {
      expect(pending.length).toBe(1)
    })

    // 保存完了前にBへ移動してAに戻る（復帰時の再保存が直列化で後続に乗る）
    await selectSession(OTHER_ID)
    await selectSession()

    // 最初の保存を失敗させると、後続の自動再保存が発行される
    await act(async () => {
      pending.shift()!.reject(new Error('write failed'))
    })
    await waitFor(() => {
      expect(pending.length).toBe(1)
    })

    // 自動再保存を成功させる。失敗表示は残らず成功表示になる
    await resolveOne(pending)
    await waitFor(() => {
      expect(screen.getByTestId(`memo-savestate-${id}`).textContent).toContain('保存しました')
    })
    expect(screen.getByTestId(`memo-savestate-${id}`).textContent).not.toContain('保存できませんでした')
    const packs = current[SESSION_ID].meta?.contextPacks ?? []
    const blocks = packs[0]?.blocks ?? []
    expect(blocks.some((b) => b.type === 'memo' && b.text === '自動救済されるメモ')).toBe(true)
  })
})
