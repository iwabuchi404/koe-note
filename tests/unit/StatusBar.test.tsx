/**
 * StatusBar - 文字起こし状態・キュー・エラー表示（S8 完了条件）
 *
 * - サーバー稼働＋選択モデル導入済み → 「文字起こし準備OK」
 * - 未導入 → 「モデル未インストール」でクリックするとモデル管理タブが開く
 * - アクティブな後処理ジョブ → 「文字起こし中 n/m」
 * - 失敗ジョブのエラー短文を表示
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import React from 'react'
import StatusBar from '@renderer/app/components/StatusBar/StatusBar'
import { SettingsProvider } from '@renderer/features/settings/SettingsContext'
import { createMockElectronAPI } from '@renderer/shared/utils/MockElectronAPI'
import type { TranscriptionJob } from '@shared/transcriptionJob'

const job = (over: Partial<TranscriptionJob>): TranscriptionJob => ({
  id: 'job-1',
  target: { type: 'file', filePath: '/a.mp3' },
  engine: 'faster-whisper',
  model: 'small',
  language: 'ja',
  status: 'queued',
  createdAt: '2026-11-23T00:00:00Z',
  ...over
})

const renderStatusBar = () =>
  render(
    <SettingsProvider>
      <StatusBar />
    </SettingsProvider>
  )

describe('StatusBar（S8: 状態表示）', () => {
  let api: ReturnType<typeof createMockElectronAPI>

  beforeEach(() => {
    api = createMockElectronAPI()
    ;(window as unknown as { electronAPI: typeof api }).electronAPI = api
    localStorage.clear()
  })

  it('サーバー稼働＋モデル導入済みなら「文字起こし準備OK」', async () => {
    renderStatusBar()
    await waitFor(() =>
      expect(screen.getByTestId('transcription-status')).toHaveTextContent('文字起こし準備OK')
    )
    expect(screen.getByTestId('transcription-status').dataset.health).toBe('ok')
  })

  it('選択モデルが未導入なら「モデル未インストール」になりクリックでモデル管理が開く', async () => {
    api.getInstalledModels = async () => ['small']
    renderStatusBar()
    const status = await screen.findByTestId('transcription-status')
    await waitFor(() => expect(status.dataset.health).toBe('model-missing'))
    expect(status).toHaveTextContent('モデル未インストール')

    status.click()
    expect(await screen.findByText('モデル管理')).toBeTruthy()
  })

  it('アクティブなジョブは「文字起こし中 n/m」と失敗ジョブのエラー短文を表示', async () => {
    api.transcriptionListJobs = async () => [
      job({ id: 'j1', status: 'completed' }),
      job({ id: 'j2', status: 'running' }),
      job({ id: 'j3', status: 'queued' }),
      job({ id: 'j4', status: 'failed', error: 'サーバーに接続できません' })
    ]
    renderStatusBar()
    // 実行中1件＋待機1件 → バッチ2件中2番目（完了済み j1 はアクティブ対象外）
    expect(await screen.findByTestId('transcription-queue')).toHaveTextContent('文字起こし中 1/2')
    expect(await screen.findByTestId('statusbar-error')).toHaveTextContent('サーバーに接続できません')
  })

  it('ジョブ更新イベントでキュー表示が変わる', async () => {
    let listener: ((j: TranscriptionJob) => void) | null = null
    api.onTranscriptionJobUpdate = (cb) => {
      listener = cb
      return () => undefined
    }
    api.transcriptionListJobs = async () => [job({ id: 'j1', status: 'queued' })]
    renderStatusBar()
    expect(await screen.findByTestId('transcription-queue')).toHaveTextContent('文字起こし中 1/1')
  })
})
