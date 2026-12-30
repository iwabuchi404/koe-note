// @vitest-environment jsdom
/**
 * ConversationList - 左ペイン一覧の検索・インラインリネーム・行メニュー
 *
 * - 検索はタイトル一致＋全文検索（本文・メモ）を併用（MT-2）
 * - 本文ヒットはスニペット行を出し、クリックで会話選択＋行ジャンプ先をセット
 * - セッション行のタイトルはダブルクリックでインライン編集できる
 *   （Enter/blur で確定 → sessionUpdate ＋一覧再読込、Escape で取消）
 * - 旧形式行はリネーム不可
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { installElectronAPI, type ElectronAPIMock } from '../mocks/electronAPI'
import { WorkspaceProvider, useWorkspace } from '@renderer/features/workspace/WorkspaceContext'
import { SettingsProvider } from '@renderer/features/settings/SettingsContext'
import { AudioImportProvider } from '@renderer/features/library/AudioImportContext'
import { RecordingProvider, useRecordingContext } from '@renderer/features/recording/RecordingContext'
import ConversationList from '@renderer/features/library/ConversationList'
import { createSession, type Session } from '@shared/session'
import { DEFAULT_ENCODING } from '@shared/audioFormat'
import type { AudioFile } from '@shared/types'
vi.mock('@renderer/features/recording/services/AudioWorkletRecordingService', async () => ({
  AudioWorkletRecordingService: (await import('../mocks/audioWorklet')).MockAudioWorkletRecordingService
}))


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
// WorkspaceContext の状態を観測するプローブ
let ctxRef: ReturnType<typeof useWorkspace> | null = null
const Probe = (): null => {
  ctxRef = useWorkspace()
  return null
}

const renderList = (sessions: Session[] = [buildSession('朝会メモ')], files: AudioFile[] = []) => {
  api = installElectronAPI({
    sessionList: vi.fn().mockResolvedValue(sessions),
    getFileList: vi.fn().mockResolvedValue(files)
  })
  render(
    <SettingsProvider>
      <RecordingProvider>
        <WorkspaceProvider>
          <AudioImportProvider>
            <Probe />
            <ConversationList />
          </AudioImportProvider>
        </WorkspaceProvider>
      </RecordingProvider>
    </SettingsProvider>
  )
  return api
}

beforeEach(() => {
  localStorage.clear()
  ctxRef = null
})

describe('検索ボックス', () => {
  it('プレースホルダーが検索対象を明示する', async () => {
    renderList()
    expect(screen.getByPlaceholderText('タイトル・本文・メモで検索')).toBeTruthy()
    await screen.findByText('朝会メモ')
  })
})

describe('全文検索（MT-2）', () => {
  it('タイトル不一致でも本文ヒットで行が残りスニペットが出る', async () => {
    renderList()
    api.searchConversations = vi.fn().mockResolvedValue([
      {
        kind: 'session',
        key: SESSION_ID,
        hits: [
          {
            where: 'body',
            transcriptId: 'live-001',
            segmentIndex: 0,
            start: 12.5,
            sourceId: 'microphone',
            snippet: '…テスト本文の一部…'
          }
        ]
      }
    ])

    fireEvent.change(screen.getByPlaceholderText('タイトル・本文・メモで検索'), {
      target: { value: 'テスト本文' }
    })
    // タイトルにマッチしないが本文ヒットで表示される
    expect(await screen.findByText('朝会メモ')).toBeTruthy()
    expect(await screen.findByTestId('search-snippet')).toHaveTextContent('…テスト本文の一部…')
  })

  it('スニペットクリックで会話を選択し行ジャンプ先をセットする', async () => {
    renderList()
    api.searchConversations = vi.fn().mockResolvedValue([
      {
        kind: 'session',
        key: SESSION_ID,
        hits: [
          { where: 'body', transcriptId: 'live-001', segmentIndex: 0, start: 12.5, snippet: '…本文…' }
        ]
      }
    ])

    fireEvent.change(screen.getByPlaceholderText('タイトル・本文・メモで検索'), {
      target: { value: '本文' }
    })
    fireEvent.click(await screen.findByTestId('search-snippet'))

    await waitFor(() =>
      expect(ctxRef?.selection).toMatchObject({ kind: 'session', sessionId: SESSION_ID })
    )
    expect(ctxRef?.pendingFocus).toEqual({
      kind: 'session',
      key: SESSION_ID,
      transcriptId: 'live-001',
      start: 12.5
    })
  })

  it('メモヒットは「メモ: 」接頭辞・クリックは選択のみでジャンプしない', async () => {
    renderList()
    api.searchConversations = vi.fn().mockResolvedValue([
      { kind: 'session', key: SESSION_ID, hits: [{ where: 'memo', snippet: '…予算メモ…' }] }
    ])

    fireEvent.change(screen.getByPlaceholderText('タイトル・本文・メモで検索'), {
      target: { value: '予算' }
    })
    const snippet = await screen.findByTestId('search-snippet')
    expect(snippet).toHaveTextContent('メモ: …予算メモ…')

    fireEvent.click(snippet)
    await waitFor(() =>
      expect(ctxRef?.selection).toMatchObject({ kind: 'session', sessionId: SESSION_ID })
    )
    expect(ctxRef?.pendingFocus).toBeNull()
  })

  it('タイトルヒットのみではスニペット行を出さない', async () => {
    renderList()
    api.searchConversations = vi.fn().mockResolvedValue([
      { kind: 'session', key: SESSION_ID, hits: [{ where: 'title', snippet: '…予算…' }] }
    ])

    fireEvent.change(screen.getByPlaceholderText('タイトル・本文・メモで検索'), {
      target: { value: '予算' }
    })
    expect(await screen.findByText('朝会メモ')).toBeTruthy()
    // hitMap 適用まで待ってから確認
    await waitFor(() => expect(api.searchConversations).toHaveBeenCalled())
    await waitFor(() => expect(screen.queryByTestId('search-snippet')).toBeNull())
  })
})

describe('音声ファイルの D&D 取り込み（MT-4）', () => {
  const fakeAudioBuffer = {
    length: 44100,
    duration: 1.0,
    sampleRate: 44100,
    numberOfChannels: 2,
    getChannelData: () => new Float32Array(44100).fill(0.1)
  }

  const installFakeAudioContext = (): void => {
    class FakeAudioContext {
      decodeAudioData = vi.fn().mockResolvedValue(fakeAudioBuffer)
      close = vi.fn().mockResolvedValue(undefined)
    }
    Object.assign(window, { AudioContext: FakeAudioContext })
  }

  it('音声ファイルをドロップするとセッション化して清書ジョブを投入する', async () => {
    installFakeAudioContext()
    renderList()
    await screen.findByText('朝会メモ')

    const file = new File([new Uint8Array(64)], 'memo_2026.mp3', {
      type: 'audio/mpeg',
      lastModified: new Date('2026-11-20T10:00:00').getTime()
    })
    fireEvent.drop(screen.getByTestId('conversation-list'), {
      dataTransfer: { files: [file], types: ['Files'] }
    })

    await waitFor(() =>
      expect(api.sessionCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          sources: [
            expect.objectContaining({ id: 'imported', kind: 'imported', format: 'wav' })
          ],
          meta: { title: 'memo_2026' }
        })
      )
    )
    const sessionId = '20261115_134200_x4f2' // electronAPI モックの sessionCreate 戻り値
    await waitFor(() =>
      expect(api.sessionAppendChunk).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId,
          sourceId: 'imported',
          durationSeconds: 1.0,
          chunkNumber: 1
        })
      )
    )
    await waitFor(() =>
      expect(api.sessionUpdate).toHaveBeenCalledWith(
        sessionId,
        expect.objectContaining({ state: 'completed', durationSeconds: 1.0 })
      )
    )
    await waitFor(() =>
      expect(api.transcriptionEnqueueJob).toHaveBeenCalledWith(
        expect.objectContaining({
          target: { type: 'session', sessionId, sourceId: 'imported' }
        })
      )
    )
    // 一覧が再読込される
    await waitFor(() => expect(vi.mocked(api.sessionList).mock.calls.length).toBeGreaterThan(1))
  })

  it('対応拡張子でないファイルはエラーメッセージを出す', async () => {
    renderList()
    await screen.findByText('朝会メモ')

    const file = new File([new Uint8Array(64)], 'document.pdf', { type: 'application/pdf' })
    fireEvent.drop(screen.getByTestId('conversation-list'), {
      dataTransfer: { files: [file], types: ['Files'] }
    })

    expect(await screen.findByTestId('import-status')).toHaveTextContent(
      '対応する音声ファイルがありません'
    )
    expect(api.sessionCreate).not.toHaveBeenCalled()
  })

  it('ドラッグ中はドロップヒントを表示する', async () => {
    renderList()
    await screen.findByText('朝会メモ')

    fireEvent.dragOver(screen.getByTestId('conversation-list'), {
      dataTransfer: { types: ['Files'] }
    })
    expect(screen.getByText('音声ファイルをドロップで取り込み')).toBeTruthy()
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

  it('IME 変換中の Enter では確定しない（UP-2）', async () => {
    renderList()
    const title = await screen.findByText('朝会メモ')
    fireEvent.doubleClick(title)

    const input = screen.getByTestId('rename-input')
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })

    // 入力欄は開いたままで sessionUpdate も呼ばれない
    expect(screen.getByTestId('rename-input')).toBeTruthy()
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

describe('1b-2: 録音中セッションの削除保護（UI）', () => {
  // 録音コンテキストを操作するプローブ
  let recordingCtx: ReturnType<typeof useRecordingContext> | null = null
  const RecordingProbe = (): null => {
    recordingCtx = useRecordingContext()
    return null
  }

  const renderListWithRecording = (sessions: Session[]) => {
    api = installElectronAPI({
      sessionList: vi.fn().mockResolvedValue(sessions),
      getFileList: vi.fn().mockResolvedValue([]),
      sessionCreate: vi.fn().mockResolvedValue({ id: SESSION_ID }),
      getMicrophoneAccess: vi.fn().mockResolvedValue('granted')
    })
    render(
      <SettingsProvider>
        <RecordingProvider>
          <WorkspaceProvider>
            <AudioImportProvider>
              <RecordingProbe />
              <ConversationList />
            </AudioImportProvider>
          </WorkspaceProvider>
        </RecordingProvider>
      </SettingsProvider>
    )
  }

  const startRecording = async () => {
    const { act } = await import('@testing-library/react')
    await act(async () => {
      await recordingCtx!.startRecording({
        recordingSettings: {
          source: 'microphone',
          deviceId: undefined,
          chunkSize: 64,
          chunkDuration: 3.0,
          chunkSizeMode: 'duration',
          format: 'wav'
        },
        transcriptionSettings: { enabled: false, serverUrl: '', language: 'ja', model: 'small' }
      })
    })
  }

  it('録音中のセッションは削除ボタンが無効化され削除されない', async () => {
    const other = { ...buildSession('別の会話'), id: '20261123-150000-cd34' }
    renderListWithRecording([buildSession('朝会メモ'), other])
    await screen.findByText('朝会メモ')
    await startRecording()
    // 録音中のセッションが保護対象になっている
    expect(recordingCtx!.protectedSessionId).toBe(SESSION_ID)

    // 保護対象の行メニューでは削除が無効化される
    const menuButtons = screen.getAllByTestId('item-menu-btn')
    fireEvent.click(menuButtons[0])
    const deleteButton = screen.getByTestId('item-delete') as HTMLButtonElement
    expect(deleteButton.disabled).toBe(true)
    expect(deleteButton.title).toContain('削除できません')

    // 無関係な過去セッションは削除できる
    fireEvent.keyDown(document.body, { key: 'Escape' })
    await screen.findByText('別の会話')
  }, 15000)

  it('録音していないときは同じセッションを削除できる', async () => {
    renderListWithRecording([buildSession('朝会メモ')])
    await screen.findByText('朝会メモ')
    expect(recordingCtx!.protectedSessionId).toBeNull()

    fireEvent.click(screen.getByTestId('item-menu-btn'))
    const deleteButton = screen.getByTestId('item-delete') as HTMLButtonElement
    expect(deleteButton.disabled).toBe(false)
    fireEvent.click(deleteButton)
    fireEvent.click(screen.getByTestId('item-delete-go'))
    await waitFor(() => expect(api.sessionDelete).toHaveBeenCalledWith(SESSION_ID))
  })
})
