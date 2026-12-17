/**
 * speech.cpp v0.18.1 実バイナリの `models --json` 出力（フィクスチャ）に対する
 * parseCatalog の整合テスト。
 *
 * SC-5 で実機取得した出力をそのまま使い、15 recognition モデルが
 * エラーなく解釈できること・SPEECH_CPP_MODELS 全定義がカタログに存在することを検証する。
 * フィクスチャ更新手順: speech-bin/speech.exe models --json > tests/unit/fixtures/speechcpp-models-0.18.1.json
 */
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

vi.mock('../../src/main/services/appLog', () => ({ writeLog: vi.fn() }))

import { parseCatalog } from '@main/services/speechCppModels'
import { SPEECH_CPP_MODELS } from '@shared/speechCpp'
import type { SpeechCppCatalogJson } from '@shared/speechCpp'

const fixturePath = path.join(__dirname, 'fixtures', 'speechcpp-models-0.18.1.json')
const catalog = JSON.parse(readFileSync(fixturePath, 'utf8')) as SpeechCppCatalogJson

describe('parseCatalog + v0.18.1 実機出力', () => {
  it('15 recognition モデルすべてをエラーなく解釈できる', () => {
    const info = parseCatalog(catalog)
    expect(info).toHaveLength(15)
    for (const model of info) {
      expect(model.task).toBe('recognition')
      expect(model.type).not.toBeNull()
      expect(model.sizeBytes).toBeGreaterThan(0)
      expect(model.variants.length).toBeGreaterThan(0)
    }
  })

  it('SPEECH_CPP_MODELS の全15定義がカタログに存在する', () => {
    expect(SPEECH_CPP_MODELS).toHaveLength(15)
    const catalogNames = new Set(
      catalog.models.filter((m) => m.task === 'recognition').map((m) => m.name)
    )
    for (const def of SPEECH_CPP_MODELS) {
      expect(catalogNames.has(def.id), `${def.id} がカタログに無い`).toBe(true)
    }
  })

  it('カタログの recognition モデルに定義外のものが無い', () => {
    const definedIds = new Set(SPEECH_CPP_MODELS.map((d) => d.id))
    const unknown = catalog.models
      .filter((m) => m.task === 'recognition')
      .map((m) => m.name)
      .filter((name) => !definedIds.has(name))
    expect(unknown).toEqual([])
  })

  it('kanaria-v1.0 が先頭に並び、klab-asr-v1.0 が非商用フラグを持つ', () => {
    const info = parseCatalog(catalog)
    expect(info[0].name).toBe('kanaria-v1.0')
    const klab = info.find((m) => m.name === 'klab-asr-v1.0')
    expect(klab?.nonCommercial).toBe(true)
  })

  it('非 recognition タスク（synthesis/detection/diarization 等）は含まれない', () => {
    const info = parseCatalog(catalog)
    const names = info.map((m) => m.name)
    for (const excluded of ['qwen3-tts-0.6b', 'silero-vad', 'nemotron-3-diarization', 'haru-4b']) {
      expect(names).not.toContain(excluded)
    }
  })
})
