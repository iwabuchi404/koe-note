// @vitest-environment jsdom
/**
 * ST-6: 設定・モデル管理 UI の日本語化と window.confirm 廃止
 *
 * - ModelStatus / SpeechCppModelManager: 日本語ラベルと削除のインライン確認
 * - SettingsModal: 日本語見出しと「デフォルトに戻す」「ダウンロード中の閉じる」の
 *   フッター内インライン確認
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { installElectronAPI } from '../mocks/electronAPI'
import type { ModelInfo } from '@shared/types'
import type { SpeechCppModelInfo } from '@shared/speechCpp'
import { TRANSCRIPTION_LANGUAGES } from '@shared/languages'

// modelDownloadService は内部状態を持つシングルトンのためモジュールごと差し替え
const service = vi.hoisted(() => ({
  getInstalledModels: vi.fn().mockResolvedValue([]),
  getAvailableModels: vi.fn().mockResolvedValue([]),
  removeModel: vi.fn().mockResolvedValue(undefined),
  downloadModel: vi.fn().mockResolvedValue(undefined),
  cancelDownload: vi.fn().mockResolvedValue(undefined),
  hasActiveDownloads: vi.fn().mockReturnValue(false),
  getActiveDownloads: vi.fn().mockReturnValue([] as string[])
}))
vi.mock('@renderer/features/models/ModelDownloadService', () => ({
  modelDownloadService: service
}))

import { SpeechCppModelManager } from '@renderer/features/models/SpeechCppModelManager'
import SettingsModal from '@renderer/features/settings/SettingsModal'
import { SettingsProvider } from '@renderer/features/settings/SettingsContext'

const makeModel = (overrides: Partial<ModelInfo> = {}): ModelInfo => ({
  id: 'small',
  name: 'faster-whisper-small',
  description: 'small model',
  size: '460 MB',
  sizeBytes: 460 * 1024 * 1024,
  version: '1.0',
  license: 'MIT',
  downloadUrl: 'https://example.com/model',
  checksum: 'abc',
  isInstalled: true,
  isDownloading: false,
  downloadProgress: 0,
  ...overrides
})

const makeSpeechModel = (overrides: Partial<SpeechCppModelInfo> = {}): SpeechCppModelInfo => ({
  name: 'ggml-small',
  label: 'small',
  task: 'recognition',
  languages: ['ja'],
  type: 'q8_0',
  sizeBytes: 100 * 1024 * 1024,
  fetched: true,
  partialBytes: 0,
  variants: [
    {
      type: 'q8_0',
      sizeBytes: 100 * 1024 * 1024,
      fetched: overrides.fetched ?? true,
      partialBytes: 0
    }
  ],
  ...overrides
})

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  service.hasActiveDownloads.mockReturnValue(false)
  service.getActiveDownloads.mockReturnValue([])
})

describe('SpeechCppModelManager（日本語化＋削除のインライン確認）', () => {
  const installApi = (models: SpeechCppModelInfo[]) =>
    installElectronAPI({
      speechCppListModels: vi.fn().mockResolvedValue(models)
    })

  it('導入済みは「使用する」・未導入は「ダウンロード」ボタンを表示する', async () => {
    installApi([
      makeSpeechModel(),
      makeSpeechModel({
        name: 'ggml-base',
        label: 'base',
        fetched: false,
        variants: [{ type: 'q8_0', sizeBytes: 100 * 1024 * 1024, fetched: false, partialBytes: 0 }]
      })
    ])
    render(<SpeechCppModelManager />)

    expect(await screen.findByText('使用する')).toBeTruthy()
    expect(screen.getByText('ダウンロード')).toBeTruthy()
  })

  it('見出し・言語バッジ・非商用バッジを表示する', async () => {
    installApi([
      makeSpeechModel({ name: 'kanaria-v1.0', label: 'Kanaria', languages: ['ja'] }),
      makeSpeechModel({ name: 'multi', label: 'Multi', languages: ['ja', 'en'] }),
      makeSpeechModel({
        name: 'klab-asr-v1.0',
        label: 'KLab',
        languages: ['ja'],
        nonCommercial: true
      })
    ])
    render(<SpeechCppModelManager />)

    // フィルタピルにも「日本語」があるためモデル行内のバッジだけ数える
    const rows = await screen.findAllByText('Kanaria')
    expect(rows.length).toBe(1)
    const badges = document.querySelectorAll('.mm-model-sub span')
    const jaBadges = Array.from(badges).filter((el) => el.textContent === '日本語')
    expect(jaBadges.length).toBe(2)
    expect(screen.getByText('多言語（2言語）')).toBeTruthy()
    expect(screen.getByText('非商用のみ')).toBeTruthy()
  })

  it('削除は確認後にのみ speechCppRemoveModel を呼ぶ', async () => {
    const api = installApi([makeSpeechModel()])
    const confirmSpy = vi.fn()
    window.confirm = confirmSpy
    render(<SpeechCppModelManager />)

    fireEvent.click(await screen.findByText('削除'))
    expect(screen.getByText('削除しますか？')).toBeTruthy()
    expect(api.speechCppRemoveModel).not.toHaveBeenCalled()

    fireEvent.click(screen.getByText('キャンセル'))
    await waitFor(() => expect(screen.queryByText('削除しますか？')).toBeNull())
    expect(api.speechCppRemoveModel).not.toHaveBeenCalled()

    // 再度開いて確定
    fireEvent.click(screen.getByText('削除'))
    fireEvent.click(screen.getByText('削除しますか？').parentElement!.querySelector('.mm-btn-danger')!)
    await waitFor(() => expect(api.speechCppRemoveModel).toHaveBeenCalledWith('ggml-small'))
    expect(confirmSpy).not.toHaveBeenCalled()
  })
})

describe('SettingsModal（日本語化＋インライン確認）', () => {
  const renderModal = (onClose = vi.fn()) => {
    installElectronAPI()
    render(
      <SettingsProvider>
        <SettingsModal isOpen onClose={onClose} />
      </SettingsProvider>
    )
    return onClose
  }

  it('見出しが日本語・絵文字なしで表示される', async () => {
    renderModal()
    expect(await screen.findByText('KoeNote 設定')).toBeTruthy()
    expect(screen.getByText('録音設定')).toBeTruthy()
    expect(screen.getByText('文字起こし設定')).toBeTruthy()
    expect(screen.getByText('保存設定')).toBeTruthy()
    expect(screen.getByText('既定のマイク')).toBeTruthy()
  })

  it('「デフォルトに戻す」はインライン確認後にのみ実行される', async () => {
    const confirmSpy = vi.fn()
    window.confirm = confirmSpy
    renderModal()

    // 言語を既定値（ja）から変えておく
    const langSelect = (await screen.findByLabelText('言語')) as HTMLSelectElement
    expect(langSelect.value).toBe('ja')
    fireEvent.change(langSelect, { target: { value: 'en' } })
    expect(langSelect.value).toBe('en')

    // 1回目は確認表示に切り替わるだけ
    fireEvent.click(screen.getByText('デフォルトに戻す'))
    expect(screen.getByTestId('settings-confirm')).toBeTruthy()
    expect(langSelect.value).toBe('en')

    // キャンセルで閉じる
    fireEvent.click(screen.getByTestId('settings-confirm').querySelector('.sm-btn')!)
    await waitFor(() => expect(screen.queryByTestId('settings-confirm')).toBeNull())
    expect(langSelect.value).toBe('en')

    // 再度開いて「戻す」を確定 → 既定値に戻る
    fireEvent.click(screen.getByText('デフォルトに戻す'))
    fireEvent.click(screen.getByTestId('settings-confirm-go'))
    await waitFor(() => expect(langSelect.value).toBe('ja'))
    expect(confirmSpy).not.toHaveBeenCalled()
  })

  it('言語選択肢が TRANSCRIPTION_LANGUAGES から生成される', async () => {
    renderModal()
    const langSelect = (await screen.findByLabelText('言語')) as HTMLSelectElement
    expect(Array.from(langSelect.options).map((option) => option.value)).toEqual(
      TRANSCRIPTION_LANGUAGES.map((language) => language.code)
    )
  })

  it('ダウンロード中の閉じる操作はインライン確認を経て onClose する', async () => {
    service.hasActiveDownloads.mockReturnValue(true)
    service.getActiveDownloads.mockReturnValue(['faster-whisper-small'])
    const onClose = renderModal()

    fireEvent.click(await screen.findByText('キャンセル', { selector: '.sm-actions-right .sm-btn' }))
    expect(screen.getByTestId('settings-confirm')).toBeTruthy()
    expect(screen.getByText(/ダウンロードが進行中です/)).toBeTruthy()
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('settings-confirm-go'))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })
})
