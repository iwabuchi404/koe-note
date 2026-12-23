/**
 * speech.cpp 共有定義の純粋関数テスト
 *
 * - SPEECH_CPP_MODELS: v0.18.1 全 15 ASR モデル・既定モデル・非商用フラグ
 * - parseSpeechCppModelSpec: NAME / NAME:TYPE 分解
 * - isSpeechCppModelFetched: 既定/variant/指定種別の fetch 判定
 * - listInstalledSpeechCppModels: 既定名と NAME:TYPE 選択肢の列挙
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { SpeechCppCatalogJson } from '@shared/speechCpp'
import {
  DEFAULT_SPEECH_CPP_MODEL,
  EXCLUDED_SPEECH_CPP_MODEL_IDS,
  EASY_MODEL_PRESETS,
  findMatchingEasyPreset,
  formatSpeechCppModelSpec,
  getSpeechCppVariant,
  isSpeechCppModelFetched,
  listInstalledSpeechCppModels,
  parseSpeechCppModelSpec,
  SPEECH_CPP_MODELS,
  type SpeechCppModelInfo,
  type SpeechCppModelVariant
} from '@shared/speechCpp'

const variant = (over: Partial<SpeechCppModelVariant> = {}): SpeechCppModelVariant => ({
  type: 'q8_0',
  sizeBytes: 100,
  fetched: false,
  partialBytes: 0,
  ...over
})

const model = (over: Partial<SpeechCppModelInfo> = {}): SpeechCppModelInfo => ({
  name: 'm1',
  label: 'Model 1',
  task: 'recognition',
  languages: ['ja'],
  type: 'q8_0',
  sizeBytes: 100,
  fetched: false,
  partialBytes: 0,
  variants: [variant()],
  ...over
})

describe('SPEECH_CPP_MODELS', () => {
  it('v0.18.1 の 14 ASR モデルを定義し、既定は kanaria-v1.0（KLab-ASR は CC BY-NC のため除外）', () => {
    const ids = SPEECH_CPP_MODELS.map((entry) => entry.id)
    expect(ids).toHaveLength(14)
    expect(new Set(ids).size).toBe(14)
    expect(ids[0]).toBe('kanaria-v1.0')
    expect(ids).toContain(DEFAULT_SPEECH_CPP_MODEL)
    expect(ids).toEqual(
      expect.arrayContaining([
        'haas-ja-v1.0-dialogue',
        'parakeet-tdt_ctc-0.6b-ja-dialogue',
        'cohere-transcribe-2.0',
        'cohere-transcribe-2.0-nano',
        'parakeet-tdt-0.6b-v3',
        'nemotron-3.5-asr-streaming-0.6b',
        'nemotron-3.5-asr-streaming-0.6b-ja-dialogue',
        'nemotron-3.5-transcribe'
      ])
    )
    // KLab-ASR は CC BY-NC 4.0（商用利用不可）のためカタログから除外
    expect(ids).not.toContain('klab-asr-v1.0')
    expect(EXCLUDED_SPEECH_CPP_MODEL_IDS).toContain('klab-asr-v1.0')
  })
})

describe('parseSpeechCppModelSpec', () => {
  it('NAME:TYPE を分解する', () => {
    expect(parseSpeechCppModelSpec('cohere-transcribe-2.0:q4_k')).toEqual({
      name: 'cohere-transcribe-2.0',
      type: 'q4_k'
    })
  })

  it('NAME のみは type=null', () => {
    expect(parseSpeechCppModelSpec('kanaria-v1.0')).toEqual({
      name: 'kanaria-v1.0',
      type: null
    })
    expect(parseSpeechCppModelSpec('kanaria-v1.0:')).toEqual({
      name: 'kanaria-v1.0',
      type: null
    })
  })
})

describe('isSpeechCppModelFetched', () => {
  const variantOnly = model({
    name: 'cohere-transcribe-2.0',
    fetched: false,
    variants: [variant({ type: 'q8_0', fetched: false }), variant({ type: 'q4_k', fetched: true })]
  })
  const fetched = model({ name: 'kanaria-v1.0', fetched: true, variants: [variant({ fetched: true })] })

  it('type 指定ありは該当 variant の fetched を見る', () => {
    expect(isSpeechCppModelFetched([variantOnly], 'cohere-transcribe-2.0:q4_k')).toBe(true)
    expect(isSpeechCppModelFetched([variantOnly], 'cohere-transcribe-2.0:q8_0')).toBe(false)
    expect(isSpeechCppModelFetched([variantOnly], 'cohere-transcribe-2.0:f16')).toBe(false)
  })

  it('type なしは既定 fetched またはいずれかの variant fetched で判定する', () => {
    expect(isSpeechCppModelFetched([fetched], 'kanaria-v1.0')).toBe(true)
    expect(isSpeechCppModelFetched([variantOnly], 'cohere-transcribe-2.0')).toBe(true)
    expect(isSpeechCppModelFetched([model({ name: 'none' })], 'none')).toBe(false)
  })

  it('未知モデルは false', () => {
    expect(isSpeechCppModelFetched([fetched], 'unknown:q8_0')).toBe(false)
  })
})

describe('listInstalledSpeechCppModels', () => {
  it('既定は name、別量子化は name:type（ラベルに量子化付記）で列挙する', () => {
    const options = listInstalledSpeechCppModels([
      model({
        name: 'a',
        label: 'A',
        fetched: true,
        variants: [variant({ type: 'q8_0', fetched: true })]
      }),
      model({
        name: 'b',
        label: 'B',
        fetched: false,
        variants: [variant({ type: 'q8_0', fetched: false }), variant({ type: 'q4_k', fetched: true })]
      }),
      model({
        name: 'c',
        label: 'C',
        fetched: true,
        variants: [variant({ type: 'q8_0', fetched: true }), variant({ type: 'q4_k', fetched: true })]
      }),
      model({ name: 'd', label: 'D', fetched: false })
    ])

    expect(options).toEqual([
      { id: 'a', label: 'A' },
      { id: 'b:q4_k', label: 'B（q4_k）' },
      { id: 'c', label: 'C' },
      { id: 'c:q4_k', label: 'C（q4_k）' }
    ])
  })

  it('未 fetch モデルは列挙しない', () => {
    expect(listInstalledSpeechCppModels([model()])).toEqual([])
  })
})

describe('EASY_MODEL_PRESETS', () => {
  it('3 段階プリセットが定義され、すべて speech.cpp エンジン', () => {
    expect(EASY_MODEL_PRESETS).toHaveLength(3)
    expect(EASY_MODEL_PRESETS.map((p) => p.id)).toEqual(['light', 'balanced', 'high'])
    for (const preset of EASY_MODEL_PRESETS) {
      expect(preset.engine).toBe('speech.cpp')
      expect(preset.title).toBeTruthy()
      expect(preset.summary).toBeTruthy()
      expect(preset.approxSize).toBeTruthy()
    }
  })

  it('プリセットのモデル名は SPEECH_CPP_MODELS に存在する', () => {
    const ids = new Set(SPEECH_CPP_MODELS.map((m) => m.id))
    for (const preset of EASY_MODEL_PRESETS) {
      const { name } = parseSpeechCppModelSpec(preset.modelSpec)
      expect(ids.has(name), `${name} が未定義`).toBe(true)
    }
  })
})

describe('formatSpeechCppModelSpec', () => {
  it('variantType が null なら NAME のみ', () => {
    expect(formatSpeechCppModelSpec(model({ name: 'kanaria-v1.0', type: 'q8_0' }), null)).toBe(
      'kanaria-v1.0'
    )
  })

  it('variantType が既定タイプと同じなら NAME のみ（冗長な :TYPE を付けない）', () => {
    expect(formatSpeechCppModelSpec(model({ name: 'kanaria-v1.0', type: 'q8_0' }), 'q8_0')).toBe(
      'kanaria-v1.0'
    )
  })

  it('variantType が既定タイプと異なるなら NAME:TYPE', () => {
    expect(formatSpeechCppModelSpec(model({ name: 'cohere-transcribe-2.0', type: 'q8_0' }), 'q4_k')).toBe(
      'cohere-transcribe-2.0:q4_k'
    )
  })
})

describe('findMatchingEasyPreset', () => {
  it('kanaria-v1.0 は light プリセットに一致', () => {
    expect(findMatchingEasyPreset('speech.cpp', 'kanaria-v1.0')?.id).toBe('light')
  })

  it('cohere-transcribe-2.0:q4_k は high プリセットに一致', () => {
    expect(findMatchingEasyPreset('speech.cpp', 'cohere-transcribe-2.0:q4_k')?.id).toBe('high')
  })

  it('プリセット外（既定タイプ明示やカスタム量子化）は null', () => {
    expect(findMatchingEasyPreset('speech.cpp', 'kanaria-v1.0:q8_0')).toBeNull()
    expect(findMatchingEasyPreset('speech.cpp', 'nemotron-3.5-transcribe')).toBeNull()
    expect(findMatchingEasyPreset('faster-whisper', 'small')).toBeNull()
  })
})

describe('getSpeechCppVariant', () => {
  const m = model({
    type: 'q8_0',
    variants: [
      variant({ type: 'q8_0', sizeBytes: 600 }),
      variant({ type: 'q4_k', sizeBytes: 300 })
    ]
  })

  it('variantType 指定で該当 variant を返す', () => {
    expect(getSpeechCppVariant(m, 'q4_k')?.sizeBytes).toBe(300)
  })

  it('variantType null は既定タイプ（model.type）の variant を返す', () => {
    expect(getSpeechCppVariant(m, null)?.type).toBe('q8_0')
  })

  it('存在しない variantType は null', () => {
    expect(getSpeechCppVariant(m, 'f16')).toBeNull()
  })

  it('variants が空なら null', () => {
    expect(getSpeechCppVariant(model({ variants: [] }), null)).toBeNull()
  })
})

describe('EASY_MODEL_PRESETS × v0.18.1 実機フィクスチャ整合（回帰）', () => {
  // プリセットの spec タイポを機械的に防止する:
  // プリセットが参照するモデル名・量子化タイプは実機カタログに必ず存在しなければならない。
  // フィクスチャ更新手順: speech-bin/speech.exe models --json > tests/unit/fixtures/speechcpp-models-0.18.1.json
  const fixturePath = path.join(__dirname, 'fixtures', 'speechcpp-models-0.18.1.json')
  const catalog = JSON.parse(readFileSync(fixturePath, 'utf8')) as SpeechCppCatalogJson

  it('全プリセットのモデル名が実機カタログに存在する', () => {
    const catalogNames = new Set(
      catalog.models.filter((m) => m.task === 'recognition').map((m) => m.name)
    )
    for (const preset of EASY_MODEL_PRESETS) {
      const { name } = parseSpeechCppModelSpec(preset.modelSpec)
      expect(catalogNames.has(name), `preset ${preset.id}: model ${name}`).toBe(true)
    }
  })

  it('全プリセットの量子化タイプが実機カタログの variants に存在する', () => {
    for (const preset of EASY_MODEL_PRESETS) {
      const { name, type } = parseSpeechCppModelSpec(preset.modelSpec)
      const entry = catalog.models.find((m) => m.name === name && m.task === 'recognition')
      expect(entry, `preset ${preset.id}: catalog entry ${name}`).toBeTruthy()
      if (type !== null) {
        const variantTypes = entry!.files.map((f) => f.type)
        expect(variantTypes, `preset ${preset.id}: ${name}:${type}`).toContain(type)
      }
    }
  })

  it('プリセットの spec は parseSpeechCppModelSpec で正しく分解できる', () => {
    expect(parseSpeechCppModelSpec('kanaria-v1.0')).toEqual({ name: 'kanaria-v1.0', type: null })
    expect(parseSpeechCppModelSpec('cohere-transcribe-2.0:q4_k')).toEqual({
      name: 'cohere-transcribe-2.0',
      type: 'q4_k'
    })
  })
})
