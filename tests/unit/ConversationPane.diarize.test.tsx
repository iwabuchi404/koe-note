// @vitest-environment jsdom
/**
 * ConversationPane - 「話者を分ける」メニュー（DZ-4）
 *
 * 固定する挙動:
 *   - 対象ソースがなければ項目を出さない
 *   - モデル未取得ならダウンロードパネルに切り替わる
 *   - 取得済みなら対象ソース分の diarize ジョブが投入される
 *   - 実行済みなら「話者を分け直す」、実行中は「話者を分けています…」で無効
 *   - 録音中セッションでは無効
 */
import { describe, it, expect, vi } from 'vitest'
import { act, screen, waitFor } from '@testing-library/react'
import type { Session } from '@shared/session'
import type { TranscriptionJob } from '@shared/transcriptionJob'
import {
  SESSION_ID,
  api,
  probe,
  markedSession,
  markedTranscript,
  separateSession,
  separateTranscripts,
  renderPane
} from '../helpers/conversationPaneHarness'

const diarizeModelInfo = (fetched: boolean) => ({
  name: 'nemotron-3-diarization',
  label: 'Nemotron Diarization',
  task: 'diarization',
  languages: [],
  type: 'q8_0',
  sizeBytes: 115343360,
  fetched,
  partialBytes: 0,
  variants: [{ type: 'q8_0', sizeBytes: 115343360, fetched, partialBytes: 0 }]
})

/** transcriptionEnqueueJob を呼出検証できる spy に差し替える（既定モックは素の async 関数） */
const spyEnqueueJob = (): void => {
  api.transcriptionEnqueueJob = vi.fn().mockImplementation((req: { target: TranscriptionJob['target']; model?: string }) =>
    Promise.resolve({
      id: 'job-dia-test',
      target: req.target,
      engine: 'speech.cpp',
      model: req.model ?? 'nemotron-3-diarization',
      language: 'ja',
      status: 'queued' as const,
      createdAt: new Date().toISOString()
    })
  )
}

/** desktop+mic のセッションを読み込んでメニューが出る状態にする */
const setupSeparate = async (session: Session = separateSession): Promise<void> => {
  api.sessionLoad = vi.fn().mockResolvedValue(session)
  api.sessionLoadTranscript = vi.fn().mockImplementation((_sid: string, tid: string) =>
    Promise.resolve(separateTranscripts[tid])
  )
  await renderPane()
  await act(async () => {
    probe.ws!.select({ kind: 'session', sessionId: SESSION_ID })
  })
  await waitFor(() => {
    expect(screen.getByTestId('conversation-title')).toBeTruthy()
  })
}

const openMenu = async (): Promise<void> => {
  await act(async () => {
    screen.getByTestId('conversation-menu').click()
  })
}

describe('「話者を分ける」メニュー（DZ-4）', () => {
  it('対象ソース（音声チャンク）がなければ項目を出さない', async () => {
    // markedSession は microphone の chunks が空
    api.sessionLoad = vi.fn().mockResolvedValue(markedSession)
    api.sessionLoadTranscript = vi.fn().mockResolvedValue(markedTranscript)
    await renderPane()
    await act(async () => {
      probe.ws!.select({ kind: 'session', sessionId: SESSION_ID })
    })
    await waitFor(() => {
      expect(screen.getByTestId('conversation-title')).toBeTruthy()
    })
    await openMenu()
    expect(screen.queryByTestId('menu-diarize')).toBeNull()
  })

  it('対象ソースがあれば項目が出る（初回は「話者を分ける」）', async () => {
    await setupSeparate()
    await openMenu()
    const item = await screen.findByTestId('menu-diarize')
    expect(item.textContent).toBe('話者を分ける')
    expect((item as HTMLButtonElement).disabled).toBe(false)
  })

  it('モデル未取得ならダウンロードパネルに切り替わり、開始で pull が呼ばれる', async () => {
    api.speechCppListModels = vi.fn().mockResolvedValue([diarizeModelInfo(false)])
    api.speechCppPullModel = vi.fn().mockResolvedValue(undefined)
    spyEnqueueJob()
    await setupSeparate()
    await openMenu()
    await act(async () => {
      ;(await screen.findByTestId('menu-diarize')).click()
    })
    // diarization タスク指定でモデル一覧を問い合わせている
    expect(api.speechCppListModels).toHaveBeenCalledWith(['diarization'])
    expect(await screen.findByTestId('diarize-download-panel')).toBeTruthy()
    expect(screen.getByTestId('diarize-download-go').textContent).toContain('モデルをダウンロードして実行')

    // ダウンロード開始（pull は完了しないままにして進行表示を見る）
    let resolvePull: (() => void) | null = null
    api.speechCppPullModel = vi.fn().mockImplementation(
      () => new Promise<void>((resolve) => { resolvePull = resolve })
    )
    await act(async () => {
      screen.getByTestId('diarize-download-go').click()
    })
    expect(api.speechCppPullModel).toHaveBeenCalledWith('nemotron-3-diarization')

    // pull 完了 → 話者分離ジョブが投入される
    await act(async () => {
      resolvePull!()
    })
    await waitFor(() => {
      expect(api.transcriptionEnqueueJob).toHaveBeenCalled()
    })
  })

  it('モデル取得済みなら対象ソース分の diarize ジョブが投入される', async () => {
    api.speechCppListModels = vi.fn().mockResolvedValue([diarizeModelInfo(true)])
    spyEnqueueJob()
    await setupSeparate()
    await openMenu()
    await act(async () => {
      ;(await screen.findByTestId('menu-diarize')).click()
    })
    await waitFor(() => {
      expect(api.transcriptionEnqueueJob).toHaveBeenCalledWith({
        target: { type: 'diarize', sessionId: SESSION_ID, sourceId: 'desktop' },
        language: 'ja',
        model: 'nemotron-3-diarization'
      })
    })
    // desktop ソースのみが対象（マイクは「両方」構成では対象外）
    expect(vi.mocked(api.transcriptionEnqueueJob).mock.calls).toHaveLength(1)
    // ダウンロードパネルは出ない
    expect(screen.queryByTestId('diarize-download-panel')).toBeNull()
  })

  it('全対象ソースに completed の diarization があると「話者を分け直す」になる', async () => {
    const done: Session = {
      ...separateSession,
      diarizations: [
        {
          id: 'dia-001',
          file: 'diarization/dia-001.json',
          sourceId: 'desktop',
          model: 'nemotron-3-diarization',
          status: 'completed',
          createdAt: new Date().toISOString(),
          speakerCount: 2
        }
      ]
    }
    api.sessionLoadDiarization = vi.fn().mockResolvedValue({
      version: 1,
      id: 'dia-001',
      sessionId: SESSION_ID,
      sourceId: 'desktop',
      model: 'nemotron-3-diarization',
      createdAt: new Date().toISOString(),
      durationSeconds: 10,
      speakerCount: 2,
      segments: []
    })
    await setupSeparate(done)
    await openMenu()
    const item = await screen.findByTestId('menu-diarize')
    expect(item.textContent).toBe('話者を分け直す')
  })

  it('録音中のセッションでは無効', async () => {
    const recording: Session = { ...separateSession, state: 'recording' }
    await setupSeparate(recording)
    await openMenu()
    const item = (await screen.findByTestId('menu-diarize')) as HTMLButtonElement
    expect(item.disabled).toBe(true)
  })

  it('ジョブ実行中は「話者を分けています…」で無効', async () => {
    const activeJob: TranscriptionJob = {
      id: 'job-dia',
      target: { type: 'diarize', sessionId: SESSION_ID, sourceId: 'desktop' },
      engine: 'speech.cpp',
      model: 'nemotron-3-diarization',
      language: 'ja',
      status: 'running',
      createdAt: new Date().toISOString()
    }
    api.transcriptionListJobs = vi.fn().mockResolvedValue([activeJob])
    await setupSeparate()
    await openMenu()
    const item = (await screen.findByTestId('menu-diarize')) as HTMLButtonElement
    await waitFor(() => {
      expect(item.textContent).toBe('話者を分けています…')
    })
    expect(item.disabled).toBe(true)
  })

  it('他セッションのジョブでは無効にならない', async () => {
    const otherJob: TranscriptionJob = {
      id: 'job-other',
      target: { type: 'diarize', sessionId: 'other_session', sourceId: 'desktop' },
      engine: 'speech.cpp',
      model: 'nemotron-3-diarization',
      language: 'ja',
      status: 'running',
      createdAt: new Date().toISOString()
    }
    api.transcriptionListJobs = vi.fn().mockResolvedValue([otherJob])
    await setupSeparate()
    await openMenu()
    const item = (await screen.findByTestId('menu-diarize')) as HTMLButtonElement
    expect(item.disabled).toBe(false)
  })
})
