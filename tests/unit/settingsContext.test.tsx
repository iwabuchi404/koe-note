// @vitest-environment jsdom
/**
 * SettingsContext - UserPreferences の既定値・旧形式とのマージ・永続化
 *
 * 設定画面再編で:
 * - dead 項目（desktopAudio/chunkDurationSeconds/file/detailed）を除去
 * - エンジン選択（engine/speechCppModel）を追加
 * - 旧バージョンの localStorage データは既定値にマージして読む
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import React from 'react'
import { SettingsProvider, useSettings } from '@renderer/features/settings/SettingsContext'
import { DEFAULT_SPEECH_CPP_MODEL, DEFAULT_TRANSCRIPTION_ENGINE } from '@shared/speechCpp'

const Probe: React.FC = () => {
  const { settings, resetToDefaults } = useSettings()
  return (
    <div>
      <span data-testid="engine">{settings.transcription.engine}</span>
      <span data-testid="model">{settings.transcription.model}</span>
      <span data-testid="speechCppModel">{settings.transcription.speechCppModel}</span>
      <span data-testid="language">{settings.transcription.language}</span>
      <span data-testid="mic">{settings.recording.microphone.deviceId}</span>
      <button type="button" data-testid="reset" onClick={resetToDefaults}>reset</button>
    </div>
  )
}

describe('SettingsContext', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('既定値は speech.cpp エンジン＋既定モデル（kanaria-v1.0）', async () => {
    expect(DEFAULT_TRANSCRIPTION_ENGINE).toBe('speech.cpp')
    expect(DEFAULT_SPEECH_CPP_MODEL).toBe('kanaria-v1.0')
    render(
      <SettingsProvider>
        <Probe />
      </SettingsProvider>
    )
    await waitFor(() => expect(screen.getByTestId('engine')).toHaveTextContent('speech.cpp'))
    expect(screen.getByTestId('model')).toHaveTextContent('kotoba-whisper-v2.0-faster')
    expect(screen.getByTestId('speechCppModel')).toHaveTextContent('kanaria-v1.0')
    expect(screen.getByTestId('mic')).toHaveTextContent('default')
  })

  it('旧形式の保存データ（engine 無し・dead 項目あり）は既定値で補完して読む', async () => {
    // 再編前の形式: chunkDurationSeconds があり engine/speechCppModel が無い
    localStorage.setItem(
      'koeNote_transcriptionSettings',
      JSON.stringify({ model: 'custom-model', language: 'en', chunkDurationSeconds: 30 })
    )
    localStorage.setItem(
      'koeNote_recordingSettings',
      JSON.stringify({
        microphone: { deviceId: 'mic-42', deviceName: 'Mic 42' },
        desktopAudio: { enabled: true, deviceId: 'd', deviceName: 'n' }
      })
    )

    render(
      <SettingsProvider>
        <Probe />
      </SettingsProvider>
    )

    await waitFor(() => expect(screen.getByTestId('model')).toHaveTextContent('custom-model'))
    // 追加フィールドは既定値で補完される（engine 未指定は speech.cpp）
    expect(screen.getByTestId('engine')).toHaveTextContent('speech.cpp')
    expect(screen.getByTestId('speechCppModel')).toHaveTextContent('kanaria-v1.0')
    expect(screen.getByTestId('language')).toHaveTextContent('en')
    expect(screen.getByTestId('mic')).toHaveTextContent('mic-42')
  })

  it('保存される localStorage には file/detailed キーを書かない', async () => {
    render(
      <SettingsProvider>
        <Probe />
      </SettingsProvider>
    )
    await waitFor(() =>
      expect(localStorage.getItem('koeNote_transcriptionSettings')).not.toBeNull()
    )
    expect(localStorage.getItem('koeNote_fileSettings')).toBeNull()
    expect(localStorage.getItem('koeNote_detailedSettings')).toBeNull()
  })

  it('resetToDefaults が localStorage にも既定値を永続化する', async () => {
    localStorage.setItem(
      'koeNote_transcriptionSettings',
      JSON.stringify({ engine: 'faster-whisper', model: 'small', speechCppModel: 'haas-ja-v1.0', language: 'en' })
    )
    render(
      <SettingsProvider>
        <Probe />
      </SettingsProvider>
    )
    await waitFor(() => expect(screen.getByTestId('language')).toHaveTextContent('en'))

    fireEvent.click(screen.getByTestId('reset'))

    await waitFor(() => expect(screen.getByTestId('language')).toHaveTextContent('ja'))
    const saved = JSON.parse(localStorage.getItem('koeNote_transcriptionSettings') ?? '{}')
    expect(saved.engine).toBe('speech.cpp')
    expect(saved.speechCppModel).toBe('kanaria-v1.0')
    expect(saved.language).toBe('ja')
  })
})
