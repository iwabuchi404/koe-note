// @vitest-environment jsdom
/**
 * 設定・モデル管理 UI テスト（UI-5）
 *
 * - SpeechCppModelManager: 日本語ラベル・削除のインライン確認・フィルタ・量子化 select
 * - EasyModelSelector: 3 プリセット表示・即時選択・pullAndSelect 自動適用
 * - ModelsSettingsTab: カスタムモデル使用中バナー
 * - KotobaModelsList: 1 リスト統合・使用する/削除インライン確認
 * - SettingsModal: 2 ペイン・日本語見出し・インライン確認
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
import EasyModelSelector from '@renderer/features/models/EasyModelSelector'
import KotobaModelsList from '@renderer/features/models/KotobaModelsList'
import ModelsSettingsTab from '@renderer/features/settings/ModelsSettingsTab'
import type { UseSpeechCppModelsResult } from '@renderer/features/models/useSpeechCppModels'
import { EASY_MODEL_PRESETS } from '@shared/speechCpp'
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

/** 注入用の偽 useSpeechCppModels 状態を組み立てる */
const makeFakeSpeechCpp = (
  models: SpeechCppModelInfo[],
  overrides: Partial<UseSpeechCppModelsResult> = {}
): UseSpeechCppModelsResult => ({
  models,
  status: 'ready',
  error: null,
  pulling: new Map(),
  hasActivePulls: false,
  reload: vi.fn().mockResolvedValue(undefined),
  pull: vi.fn().mockResolvedValue(undefined),
  cancelPull: vi.fn().mockResolvedValue(undefined),
  remove: vi.fn().mockResolvedValue(undefined),
  pullAndSelect: vi.fn().mockResolvedValue(undefined),
  clearError: vi.fn(),
  ...overrides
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

    fireEvent.click(await screen.findByText('閉じる', { selector: '.sm-actions-right .sm-btn' }))
    expect(screen.getByTestId('settings-confirm')).toBeTruthy()
    expect(screen.getByText(/ダウンロードが進行中です/)).toBeTruthy()
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('settings-confirm-go'))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })
})

describe('EasyModelSelector（かんたん設定）', () => {
  it('3 プリセットがタイトル・spec・言語ラベル付きで表示される', () => {
    const fake = makeFakeSpeechCpp([])
    render(
      <EasyModelSelector
        speechCpp={fake}
        currentSpec={null}
        onSelectModel={vi.fn()}
        onGoAdvanced={vi.fn()}
      />
    )
    for (const preset of EASY_MODEL_PRESETS) {
      expect(screen.getByTestId(`preset-${preset.id}`)).toBeTruthy()
      expect(screen.getByText(preset.title)).toBeTruthy()
      expect(screen.getByText(preset.modelSpec)).toBeTruthy()
    }
  })

  it('導入済みプリセットのクリックで即時 onSelectModel が呼ばれる', () => {
    const kanaria = makeSpeechModel({
      name: 'kanaria-v1.0',
      label: 'Kanaria',
      fetched: true,
      variants: [{ type: 'q8_0', sizeBytes: 270 * 1024 * 1024, fetched: true, partialBytes: 0 }]
    })
    const onSelect = vi.fn()
    render(
      <EasyModelSelector
        speechCpp={makeFakeSpeechCpp([kanaria])}
        currentSpec={null}
        onSelectModel={onSelect}
        onGoAdvanced={vi.fn()}
      />
    )
    const card = screen.getByTestId('preset-light')
    expect(card.textContent).toContain('導入済み')
    fireEvent.click(screen.getByText('使用する'))
    expect(onSelect).toHaveBeenCalledWith('kanaria-v1.0')
  })

  it('未導入プリセットは「ダウンロードして使う」→ pullAndSelect に委譲される', () => {
    const pullAndSelect = vi.fn().mockResolvedValue(undefined)
    render(
      <EasyModelSelector
        speechCpp={makeFakeSpeechCpp([], { pullAndSelect })}
        currentSpec={null}
        onSelectModel={vi.fn()}
        onGoAdvanced={vi.fn()}
      />
    )
    const buttons = screen.getAllByText('ダウンロードして使う')
    expect(buttons.length).toBe(3)
    fireEvent.click(buttons[0])
    expect(pullAndSelect).toHaveBeenCalledWith('kanaria-v1.0', expect.any(Function))
  })

  it('使用中プリセットには「使用中」バッジが付き選択ボタンが出ない', () => {
    const kanaria = makeSpeechModel({
      name: 'kanaria-v1.0',
      label: 'Kanaria',
      fetched: true,
      variants: [{ type: 'q8_0', sizeBytes: 270 * 1024 * 1024, fetched: true, partialBytes: 0 }]
    })
    render(
      <EasyModelSelector
        speechCpp={makeFakeSpeechCpp([kanaria])}
        currentSpec="kanaria-v1.0"
        onSelectModel={vi.fn()}
        onGoAdvanced={vi.fn()}
      />
    )
    const card = screen.getByTestId('preset-light')
    expect(card.textContent).toContain('使用中')
    expect(card.querySelector('.mm-btn')).toBeNull()
  })
})

describe('ModelsSettingsTab（カスタムモデル使用中バナー）', () => {
  const renderTab = () => {
    installElectronAPI()
    const fake = makeFakeSpeechCpp([])
    render(
      <SettingsProvider>
        <ModelsSettingsTab speechCpp={fake} />
      </SettingsProvider>
    )
  }

  it('プリセットと一致するモデル使用中はバナーが出ない', async () => {
    localStorage.setItem('koeNote_transcriptionSettings', JSON.stringify({ engine: 'speech.cpp', speechCppModel: 'kanaria-v1.0' }))
    renderTab()
    await waitFor(() => expect(screen.getByTestId('models-mode-easy')).toBeTruthy())
    expect(screen.queryByTestId('custom-model-banner')).toBeNull()
  })

  it('プリセット外モデル使用中はバナーが表示される', async () => {
    localStorage.setItem('koeNote_transcriptionSettings', JSON.stringify({ engine: 'speech.cpp', speechCppModel: 'ggml-large-v3:q5_0' }))
    renderTab()
    expect(await screen.findByTestId('custom-model-banner')).toBeTruthy()
    expect(screen.getByText(/詳細設定のモデル/)).toBeTruthy()
  })
})

describe('SpeechCppModelManager（フィルタ・量子化 select）', () => {
  const multiVariantModel = () =>
    makeSpeechModel({
      name: 'ggml-large-v3',
      label: 'large-v3',
      languages: ['ja', 'en'],
      type: 'q8_0',
      fetched: false,
      variants: [
        { type: 'q5_0', sizeBytes: 500 * 1024 * 1024, fetched: false, partialBytes: 0 },
        { type: 'q8_0', sizeBytes: 800 * 1024 * 1024, fetched: false, partialBytes: 0 }
      ]
    })

  it('フィルタピル切替で日本語/多言語/導入済みに絞り込める', async () => {
    const fake = makeFakeSpeechCpp([
      makeSpeechModel({ name: 'kanaria-v1.0', label: 'Kanaria', languages: ['ja'] }),
      makeSpeechModel({
        name: 'ggml-large-v3',
        label: 'large-v3',
        languages: ['ja', 'en']
      })
    ])
    render(<SpeechCppModelManager speechCpp={fake} />)

    // すべて: 2件
    expect(await screen.findByText('Kanaria')).toBeTruthy()
    expect(screen.getByText('large-v3')).toBeTruthy()

    // 多言語: large-v3 のみ
    fireEvent.click(screen.getByTestId('filter-multi'))
    expect(screen.queryByText('Kanaria')).toBeNull()
    expect(screen.getByText('large-v3')).toBeTruthy()

    // 日本語: kanaria のみ（ja のみのモデル）
    fireEvent.click(screen.getByTestId('filter-ja'))
    expect(screen.getByText('Kanaria')).toBeTruthy()
    expect(screen.queryByText('large-v3')).toBeNull()
  })

  it('量子化 select の変更で NAME:TYPE 付き pull が呼ばれる', async () => {
    const pull = vi.fn().mockResolvedValue(undefined)
    const fake = makeFakeSpeechCpp([multiVariantModel()], { pull })
    render(<SpeechCppModelManager speechCpp={fake} />)

    const select = (await screen.findByTestId('variant-select-ggml-large-v3')) as HTMLSelectElement
    fireEvent.change(select, { target: { value: 'q5_0' } })
    fireEvent.click(screen.getByText('ダウンロード'))
    expect(pull).toHaveBeenCalledWith('ggml-large-v3:q5_0')
  })

  it('既定タイプと同じ variant では :TYPE を付けず NAME のみで pull する', async () => {
    const pull = vi.fn().mockResolvedValue(undefined)
    const fake = makeFakeSpeechCpp([multiVariantModel()], { pull })
    render(<SpeechCppModelManager speechCpp={fake} />)

    const select = (await screen.findByTestId('variant-select-ggml-large-v3')) as HTMLSelectElement
    fireEvent.change(select, { target: { value: 'q8_0' } })
    fireEvent.click(screen.getByText('ダウンロード'))
    expect(pull).toHaveBeenCalledWith('ggml-large-v3')
  })

  it('speechCpp props 注入時は自前で speechCppListModels / onSpeechCppPullProgress を呼ばない', () => {
    const api = installElectronAPI()
    const fake = makeFakeSpeechCpp([makeSpeechModel()])
    render(<SpeechCppModelManager speechCpp={fake} />)

    expect(api.speechCppListModels).not.toHaveBeenCalled()
    expect(api.onSpeechCppPullProgress).not.toHaveBeenCalled()
  })
})

describe('KotobaModelsList（1 リスト統合）', () => {
  it('入手可能+導入済みが 1 リストに統合表示される', async () => {
    service.getAvailableModels.mockResolvedValue([
      makeModel({ id: 'small', isInstalled: false }),
      makeModel({ id: 'medium', name: 'faster-whisper-medium', isInstalled: false })
    ])
    service.getInstalledModels.mockResolvedValue([makeModel({ id: 'small' })])
    render(<KotobaModelsList />)

    expect(await screen.findByText('faster-whisper-small')).toBeTruthy()
    expect(screen.getByText('faster-whisper-medium')).toBeTruthy()
    // 導入済み small には「使用する」、未導入 medium には「ダウンロード」
    expect(screen.getByText('使用する')).toBeTruthy()
    expect(screen.getByText('ダウンロード')).toBeTruthy()
  })

  it('「使用する」で onSelectModel がモデル id 付きで呼ばれる', async () => {
    service.getAvailableModels.mockResolvedValue([makeModel({ id: 'small' })])
    service.getInstalledModels.mockResolvedValue([makeModel({ id: 'small' })])
    const onSelect = vi.fn()
    render(<KotobaModelsList onSelectModel={onSelect} />)

    fireEvent.click(await screen.findByText('使用する'))
    expect(onSelect).toHaveBeenCalledWith('small')
  })

  it('削除はインライン確認後にのみ removeModel を呼ぶ（window.confirm 未使用）', async () => {
    service.getAvailableModels.mockResolvedValue([makeModel({ id: 'small' })])
    service.getInstalledModels.mockResolvedValue([makeModel({ id: 'small' })])
    const confirmSpy = vi.fn()
    window.confirm = confirmSpy
    render(<KotobaModelsList />)

    fireEvent.click(await screen.findByText('削除'))
    expect(screen.getByText('削除しますか？')).toBeTruthy()
    expect(service.removeModel).not.toHaveBeenCalled()

    fireEvent.click(screen.getByText('キャンセル'))
    await waitFor(() => expect(screen.queryByText('削除しますか？')).toBeNull())

    fireEvent.click(screen.getByText('削除'))
    fireEvent.click(screen.getByText('削除しますか？').parentElement!.querySelector('.mm-btn-danger')!)
    await waitFor(() => expect(service.removeModel).toHaveBeenCalledWith('small'))
    expect(confirmSpy).not.toHaveBeenCalled()
  })
})

describe('SettingsModal（UP-1: 即時反映一本化）', () => {
  const renderModal = (onClose = vi.fn()) => {
    installElectronAPI()
    render(
      <SettingsProvider>
        <SettingsModal isOpen onClose={onClose} />
      </SettingsProvider>
    )
    return onClose
  }

  it('言語変更は即時反映され、モデルタブ切替→閉じる後も localStorage に残る', async () => {
    const onClose = renderModal()

    // 言語を en に変更（即時反映: OK ボタンは存在しない）
    const langSelect = (await screen.findByLabelText('言語')) as HTMLSelectElement
    fireEvent.change(langSelect, { target: { value: 'en' } })
    expect(langSelect.value).toBe('en')
    // OK / キャンセル ボタンは廃止されている
    expect(screen.queryByText('OK')).toBeNull()

    // モデルタブへ切替
    fireEvent.click(screen.getByTestId('settings-nav-models'))
    // 「閉じる」で閉じる
    fireEvent.click(screen.getByText('閉じる', { selector: '.sm-actions-right .sm-btn' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())

    // localStorage に即時反映が残っている
    const saved = localStorage.getItem('koeNote_transcriptionSettings')
    expect(saved).toBeTruthy()
    expect(JSON.parse(saved!).language).toBe('en')
  })

  it('オーバーレイクリックで閉じる（DL 中でなければ確認なし）', async () => {
    const onClose = renderModal()
    await screen.findByText('KoeNote 設定')

    const overlay = document.querySelector('.sm-overlay')!
    fireEvent.click(overlay)
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })

  it('オーバーレイクリックでも DL 中はインライン確認が出る', async () => {
    service.hasActiveDownloads.mockReturnValue(true)
    service.getActiveDownloads.mockReturnValue(['faster-whisper-small'])
    const onClose = renderModal()
    await screen.findByText('KoeNote 設定')

    fireEvent.click(document.querySelector('.sm-overlay')!)
    expect(await screen.findByTestId('settings-confirm')).toBeTruthy()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('マイク変更は即時 localStorage に反映される', async () => {
    renderModal()
    const micSelect = (await screen.findByLabelText('デフォルトのマイク')) as HTMLSelectElement
    fireEvent.change(micSelect, { target: { value: 'default' } })
    const saved = localStorage.getItem('koeNote_recordingSettings')
    expect(saved).toBeTruthy()
    expect(JSON.parse(saved!).microphone.deviceId).toBe('default')
  })
})

describe('UP-5: 詳細設定の階層・ドロワー・使用中モデル保護', () => {
  it('SpeechCppModelManager: 使用中モデルの削除ボタンは disabled、非使用中は有効', async () => {
    const fake = makeFakeSpeechCpp([
      makeSpeechModel({ name: 'kanaria-v1.0', label: 'Kanaria' }),
      makeSpeechModel({ name: 'haas-ja-v1.0', label: 'Haas' })
    ])
    render(<SpeechCppModelManager speechCpp={fake} currentModel="kanaria-v1.0" />)

    const deleteButtons = await screen.findAllByRole('button', { name: '削除' })
    expect(deleteButtons).toHaveLength(2)
    expect((deleteButtons[0] as HTMLButtonElement).disabled).toBe(true)
    expect((deleteButtons[0] as HTMLButtonElement).title).toContain('使用中')
    expect((deleteButtons[1] as HTMLButtonElement).disabled).toBe(false)
  })

  it('SpeechCppModelManager: ダウンロード中 UI は下段ドロワー（mm-model-drawer）へ描画される', async () => {
    const pulling = new Map([['kanaria-v1.0', { percent: 42, speed: 2 * 1024 * 1024 }]])
    const fake = makeFakeSpeechCpp(
      [makeSpeechModel({ name: 'kanaria-v1.0', label: 'Kanaria', fetched: false })],
      { pulling, hasActivePulls: true }
    )
    render(<SpeechCppModelManager speechCpp={fake} />)

    const drawer = await screen.findByTestId('pull-drawer-kanaria-v1.0')
    expect(drawer.classList.contains('mm-model-drawer')).toBe(true)
    expect(drawer.textContent).toContain('42%')
  })

  it('KotobaModelsList: 使用中モデルの削除ボタンは disabled になる', async () => {
    service.getAvailableModels.mockResolvedValue([makeModel({ id: 'small' })])
    service.getInstalledModels.mockResolvedValue([makeModel({ id: 'small' })])
    render(<KotobaModelsList currentModel="small" />)

    const del = (await screen.findByRole('button', { name: '削除' })) as HTMLButtonElement
    expect(del.disabled).toBe(true)
    expect(del.title).toContain('使用中')
  })

  it('ModelsSettingsTab: 詳細設定のエンジン切替は mm-subtabs（サブタブ）で描画される', async () => {
    const fake = makeFakeSpeechCpp([makeSpeechModel({ name: 'kanaria-v1.0', label: 'Kanaria' })])
    render(
      <SettingsProvider>
        <ModelsSettingsTab speechCpp={fake} />
      </SettingsProvider>
    )

    fireEvent.click(screen.getByTestId('models-mode-advanced'))
    const tab = await screen.findByTestId('engine-tab-speech-cpp')
    expect(tab.classList.contains('mm-subtab')).toBe(true)
    expect(tab.parentElement?.classList.contains('mm-subtabs')).toBe(true)
  })
})
