// @vitest-environment node
/**
 * TTS フィクスチャによる文字起こし精度の実機検証（integration）
 *
 * tests/fixtures/tts-audio/*.mp3（edge-tts 生成）を
 * 実際の文字起こしエンジンに通し、tts-texts/*.txt の正解文と
 * 正規化後 CER で比較する。main サービスを直接使うため
 * Electron 不要だが、エンジン実行環境は必要:
 *   - faster-whisper: ws://127.0.0.1:8770 で Python サーバー稼働中であること
 *     （アプリ or KamoX を起動しておく）
 *   - speech.cpp: speech-bin/speech.exe + モデルキャッシュ済みであること
 *
 * 実行:
 *   npx vitest run tests/integration/ttsAccuracy.test.ts
 *   TTS_ENGINES=faster-whisper,speech.cpp:parakeet-tdt_ctc-0.6b-ja,speech.cpp:qwen3-asr-0.6b \
 *     npx vitest run tests/integration/ttsAccuracy.test.ts
 *
 * 環境変数:
 *   TTS_ENGINES  対象エンジン（engine[:model] のカンマ区切り。既定 faster-whisper）
 *   TTS_FILES    対象ケース id のカンマ区切り（既定 全件）
 */
import { describe, it, expect, afterAll, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

vi.mock('../../src/main/services/appLog', () => ({ writeLog: vi.fn() }))

import { transcribeAudioFile } from '@main/services/postTranscription'
import {
  SpeechCppServerService,
  defaultResolveSpeechCppBinary
} from '@main/services/speechCppServer'
import { createSpeechCppTranscriber } from '@main/services/engines/speechCppPost'
import { isPortInUse } from '@main/services/whisperServer'
import { charErrorRate, normalizeForCER } from '../helpers/asrText'
import type { TranscriptionResult } from '@shared/types'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const TEXTS_DIR = path.join(ROOT, 'tests', 'fixtures', 'tts-texts')
const AUDIO_DIR = path.join(ROOT, 'tests', 'fixtures', 'tts-audio')
const WHISPER_WS_PORT = 8770
const JOB_TIMEOUT_MS = 300_000

type TranscribeFn = (filePath: string, language: string) => Promise<TranscriptionResult>

interface EngineSpec {
  label: string
  engine: string
  model?: string
}

interface CaseDef {
  id: string
  title: string
  expectedCER: string
}

const manifest = JSON.parse(
  fs.readFileSync(path.join(TEXTS_DIR, 'manifest.json'), 'utf8')
) as { cases: CaseDef[] }

const onlyFiles = process.env.TTS_FILES?.split(',') ?? null
const cases = manifest.cases.filter((c) => !onlyFiles || onlyFiles.includes(c.id))

// engine[:model] のカンマ区切り。speech.cpp はモデル省略時 parakeet
const specs: EngineSpec[] = (process.env.TTS_ENGINES ?? 'faster-whisper')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)
  .map((spec) => {
    const [engine, model] = spec.split(':')
    const m = engine === 'speech.cpp' ? model ?? 'parakeet-tdt_ctc-0.6b-ja' : model
    return { label: m ? `${engine}:${m}` : engine, engine, model: m }
  })

function thresholdOf(c: CaseDef): number {
  return parseFloat(c.expectedCER.replace(/[<=\s]/g, ''))
}

const results: Array<{
  engine: string
  id: string
  cer?: number
  threshold: number
  hypothesis?: string
  error?: string
}> = []

const transcribers = new Map<string, TranscribeFn>()
const availability = new Map<string, { ok: boolean; reason?: string }>()
let speechServer: SpeechCppServerService | null = null

async function resolveEngine(spec: EngineSpec): Promise<{ ok: boolean; reason?: string }> {
  const cached = availability.get(spec.label)
  if (cached) return cached

  let entry: { ok: boolean; reason?: string }
  if (spec.engine === 'faster-whisper') {
    const up = await isPortInUse(WHISPER_WS_PORT).catch(() => false)
    entry = {
      ok: up,
      reason: up ? undefined : `ws://127.0.0.1:${WHISPER_WS_PORT} に接続できない（サーバー未起動）`
    }
    if (up) transcribers.set(spec.label, transcribeAudioFile)
  } else if (spec.engine === 'speech.cpp') {
    const binary = defaultResolveSpeechCppBinary(ROOT)
    entry = {
      ok: !!binary,
      reason: binary ? undefined : 'speech バイナリが見つからない（npm run fetch:speech-bin）'
    }
    if (binary) {
      if (!speechServer) {
        speechServer = new SpeechCppServerService({
          resolveBinary: () => defaultResolveSpeechCppBinary(ROOT),
          isPortInUse
        })
      }
      transcribers.set(
        spec.label,
        createSpeechCppTranscriber({ server: speechServer })(spec.model!)
      )
    }
  } else {
    entry = { ok: false, reason: `未知のエンジン: ${spec.engine}` }
  }
  availability.set(spec.label, entry)
  return entry
}

afterAll(async () => {
  if (speechServer) {
    await speechServer.stop().catch(() => {})
  }
  if (results.length > 0) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const reportDir = path.join(ROOT, 'test-results', 'tts-accuracy')
    fs.mkdirSync(reportDir, { recursive: true })
    const report = path.join(reportDir, `results-${stamp}.json`)
    fs.writeFileSync(report, JSON.stringify(results, null, 2))
    console.log(`\n[tts-accuracy] レポート: ${report}`)
    for (const r of results) {
      const cerStr = r.cer !== undefined ? `${(r.cer * 100).toFixed(1)}%` : 'ERR'
      console.log(
        `  ${r.engine} ${r.id}: CER ${cerStr} (閾値 ${r.threshold * 100}%) ${r.error ?? ''}`
      )
    }
  }
})

describe.each(specs)('$label', (spec) => {
  for (const c of cases) {
    it(
      `${c.id} ${c.title}`,
      async (ctx) => {
        const avail = await resolveEngine(spec)
        if (!avail.ok) {
          console.log(`  [skip] ${spec.label}: ${avail.reason}`)
          ctx.skip()
          return
        }
        const mp3 = path.join(AUDIO_DIR, `${c.id}.mp3`)
        const wav = path.join(AUDIO_DIR, `${c.id}.wav`)
        const audioFile = fs.existsSync(mp3) ? mp3 : fs.existsSync(wav) ? wav : null
        if (!audioFile) {
          ctx.skip()
          return
        }

        // <id>.alt<N>.txt があれば代替正解として併用（表記揺れを正当化するため
        // 全候補との最小 CER を採る。例: ASCII とカタカナ両方が正解の場合）
        const golds = [fs.readFileSync(path.join(TEXTS_DIR, `${c.id}.txt`), 'utf8').trim()]
        for (const alt of fs.readdirSync(TEXTS_DIR).filter((f) => f.startsWith(`${c.id}.alt`))) {
          golds.push(fs.readFileSync(path.join(TEXTS_DIR, alt), 'utf8').trim())
        }
        const transcribe = transcribers.get(spec.label)!
        let hypothesis: string
        let cer: number
        let usedGold = golds[0]
        try {
          const result = await transcribe(audioFile, 'ja')
          hypothesis = result.segments.map((s) => s.text).join('')
          cer = Math.min(...golds.map((g) => charErrorRate(g, hypothesis)))
          usedGold = golds[golds.map((g) => charErrorRate(g, hypothesis)).indexOf(cer)]
        } catch (error) {
          results.push({
            engine: spec.label,
            id: c.id,
            threshold: thresholdOf(c),
            error: error instanceof Error ? error.message : String(error)
          })
          throw error
        }

        const threshold = thresholdOf(c)
        results.push({
          engine: spec.label,
          id: c.id,
          cer: Number(cer.toFixed(4)),
          threshold,
          hypothesis,
          ...(cer > threshold
            ? {
                error: `正規化後: "${normalizeForCER(hypothesis)}" vs 正解 "${normalizeForCER(usedGold)}"`
              }
            : {})
        })
        expect(cer, `hyp="${hypothesis.slice(0, 80)}"`).toBeLessThanOrEqual(threshold)
      },
      JOB_TIMEOUT_MS
    )
  }
})
