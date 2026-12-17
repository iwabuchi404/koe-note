/**
 * buildStartConfig - 「新しい会話」の録音開始設定の組み立て
 *
 * エンジン選択の検証:
 * - faster-whisper: settings.transcription.model を使う
 * - speech.cpp: settings.transcription.speechCppModel を使う
 * - マイクはワークスペースの一時選択（micDeviceId）が設定値に優先
 */
import { describe, it, expect } from 'vitest'
import { buildStartConfig } from '@renderer/features/workspace/useStartConversation'
import type { UserPreferences } from '@renderer/features/settings/SettingsContext'
import { TRANSCRIPTION_ENGINES } from '@shared/speechCpp'

const base: UserPreferences = {
  recording: {
    microphone: { deviceId: 'default', deviceName: 'Microphone (Default)' }
  },
  transcription: {
    engine: 'faster-whisper',
    model: 'kotoba-whisper-v2.0-faster',
    speechCppModel: 'parakeet-tdt_ctc-0.6b-ja',
    language: 'ja'
  }
}

describe('buildStartConfig', () => {
  it('faster-whisper 既定: transcription.model を使う', () => {
    const config = buildStartConfig(base, 'microphone', null)
    expect(config.transcriptionSettings.engine).toBe(TRANSCRIPTION_ENGINES.FASTER_WHISPER)
    expect(config.transcriptionSettings.model).toBe('kotoba-whisper-v2.0-faster')
    expect(config.transcriptionSettings.enabled).toBe(true)
  })

  it('speech.cpp 選択時は speechCppModel を使う', () => {
    const config = buildStartConfig(
      {
        ...base,
        transcription: { ...base.transcription, engine: 'speech.cpp', speechCppModel: 'qwen3-asr-0.6b' }
      },
      'microphone',
      null
    )
    expect(config.transcriptionSettings.engine).toBe(TRANSCRIPTION_ENGINES.SPEECH_CPP)
    expect(config.transcriptionSettings.model).toBe('qwen3-asr-0.6b')
  })

  it('エンジン未指定（旧設定データ）は speech.cpp にフォールバック', () => {
    const config = buildStartConfig(
      {
        ...base,
        transcription: { model: 'm1', speechCppModel: 's1', language: 'ja' } as UserPreferences['transcription']
      },
      'microphone',
      null
    )
    expect(config.transcriptionSettings.engine).toBe('speech.cpp')
    expect(config.transcriptionSettings.model).toBe('s1')
  })

  it('ワークスペースのマイク一時選択は設定値に優先', () => {
    const config = buildStartConfig(base, 'microphone', 'mic-temp')
    expect(config.recordingSettings.deviceId).toBe('mic-temp')
    // 'default' は exact 制約に使えないため未指定化
    expect(buildStartConfig(base, 'microphone', null).recordingSettings.deviceId).toBeUndefined()
  })

  it('音源選択が録音ソースに写る（both→separate）', () => {
    expect(buildStartConfig(base, 'both', null).recordingSettings.source).toBe('separate')
    expect(buildStartConfig(base, 'desktop', null).recordingSettings.source).toBe('desktop')
  })

  it('多言語コードを保持し、未知の言語は ja にフォールバックする', () => {
    const zh = buildStartConfig(
      { ...base, transcription: { ...base.transcription, language: 'zh' } },
      'microphone',
      null
    )
    expect(zh.transcriptionSettings.language).toBe('zh')
    const unknown = buildStartConfig(
      { ...base, transcription: { ...base.transcription, language: 'xx' } },
      'microphone',
      null
    )
    expect(unknown.transcriptionSettings.language).toBe('ja')
  })

  it('SD-3: チャンク分割は無音切り（silence）が既定になる', () => {
    const config = buildStartConfig(base, 'microphone', null)
    expect(config.recordingSettings.chunkSizeMode).toBe('silence')
  })
})