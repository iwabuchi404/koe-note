/**
 * 話者分離スキーマ（shared/diarization.ts）のテスト
 *
 * 担保する不変条件:
 * - parseSpeechDiarizeJson が CLI の 1 行 JSON を正規化して読む
 * - 不正な区間（数値でない・end <= start）は捨てる
 * - 採番・最新参照の選択・対象ソース選択が §3.1/§3.2 の規則どおり
 * - formatDiarization → parseDiarization が roundtrip する
 */
import {
  diarizationFilePath,
  diarizationTargetSourceIds,
  formatDiarization,
  latestDiarizationBySource,
  nextDiarizationId,
  parseDiarization,
  parseSpeechDiarizeJson,
  validateDiarization,
  type DiarizationResult,
  type SessionDiarizationRef
} from '@shared/diarization'
import type { SessionSource } from '@shared/session'
import { DEFAULT_ENCODING } from '@shared/audioFormat'

describe('parseSpeechDiarizeJson', () => {
  it('正常な 1 行 JSON をパースする', () => {
    const stdout = JSON.stringify({
      file: 'a.wav',
      segments: [
        { start: 0, end: 1.5, speaker: 0 },
        { start: 2, end: 3.5, speaker: 1 }
      ]
    })
    expect(parseSpeechDiarizeJson(stdout)).toEqual([
      { start: 0, end: 1.5, speaker: 0 },
      { start: 2, end: 3.5, speaker: 1 }
    ])
  })

  it('重なり区間（同時発話）をそのまま保持する', () => {
    const stdout = JSON.stringify({
      file: 'a.wav',
      segments: [
        { start: 1, end: 3, speaker: 0 },
        { start: 2, end: 4, speaker: 1 }
      ]
    })
    const segments = parseSpeechDiarizeJson(stdout)
    expect(segments).toHaveLength(2)
    expect(segments[0]).toEqual({ start: 1, end: 3, speaker: 0 })
    expect(segments[1]).toEqual({ start: 2, end: 4, speaker: 1 })
  })

  it('end <= start の区間は捨てる', () => {
    const stdout = JSON.stringify({
      file: 'a.wav',
      segments: [
        { start: 2, end: 2, speaker: 0 },
        { start: 3, end: 1, speaker: 0 },
        { start: 0, end: 1, speaker: 1 }
      ]
    })
    expect(parseSpeechDiarizeJson(stdout)).toEqual([{ start: 0, end: 1, speaker: 1 }])
  })

  it('数値でない値を持つ区間は捨てる', () => {
    const stdout = JSON.stringify({
      file: 'a.wav',
      segments: [
        { start: '0', end: 1, speaker: 0 },
        { start: 0, end: 1, speaker: 0 }
      ]
    })
    expect(parseSpeechDiarizeJson(stdout)).toEqual([{ start: 0, end: 1, speaker: 0 }])
  })

  it('start 昇順に正規化する', () => {
    const stdout = JSON.stringify({
      file: 'a.wav',
      segments: [
        { start: 5, end: 6, speaker: 0 },
        { start: 1, end: 2, speaker: 1 }
      ]
    })
    const segments = parseSpeechDiarizeJson(stdout)
    expect(segments[0].start).toBe(1)
    expect(segments[1].start).toBe(5)
  })

  it('ログ行が混ざっていても最初の有効な JSON 行を使う', () => {
    const valid = JSON.stringify({ file: 'a.wav', segments: [{ start: 0, end: 1, speaker: 0 }] })
    const stdout = `Loaded model in 0.3 s\nnot json at all\n${valid}\n`
    expect(parseSpeechDiarizeJson(stdout)).toEqual([{ start: 0, end: 1, speaker: 0 }])
  })

  it('有効な行が無ければ例外', () => {
    expect(() => parseSpeechDiarizeJson('not json\n{nope: true}')).toThrow()
    expect(() => parseSpeechDiarizeJson('')).toThrow()
    expect(() => parseSpeechDiarizeJson('{"file": "a.wav"}')).toThrow()
  })

  it('segments が空でもパースできる', () => {
    expect(parseSpeechDiarizeJson(JSON.stringify({ file: 'a.wav', segments: [] }))).toEqual([])
  })
})

describe('nextDiarizationId', () => {
  it('参照が無ければ dia-001', () => {
    expect(nextDiarizationId({})).toBe('dia-001')
    expect(nextDiarizationId({ diarizations: [] })).toBe('dia-001')
  })

  it('既存の最大番号 + 1 を返す', () => {
    const refs = [
      { id: 'dia-001' },
      { id: 'dia-002' }
    ] as SessionDiarizationRef[]
    expect(nextDiarizationId({ diarizations: refs })).toBe('dia-003')
  })

  it('番号が欠けていても最大値 + 1（衝突しない）', () => {
    const refs = [{ id: 'dia-003' }] as SessionDiarizationRef[]
    expect(nextDiarizationId({ diarizations: refs })).toBe('dia-004')
  })
})

describe('latestDiarizationBySource', () => {
  const ref = (
    id: string,
    sourceId: string,
    createdAt: string,
    status: 'completed' | 'failed' = 'completed'
  ): SessionDiarizationRef => ({
    id,
    file: `diarization/${id}.json`,
    sourceId,
    model: 'nemotron-3-diarization',
    status,
    createdAt,
    speakerCount: 2
  })

  it('ソースごとに最新の completed を選ぶ', () => {
    const refs = [
      ref('dia-001', 'desktop', '2026-01-01T00:00:00Z'),
      ref('dia-002', 'desktop', '2026-01-02T00:00:00Z'),
      ref('dia-003', 'microphone', '2026-01-01T00:00:00Z')
    ]
    const latest = latestDiarizationBySource(refs)
    expect(latest.get('desktop')?.id).toBe('dia-002')
    expect(latest.get('microphone')?.id).toBe('dia-003')
  })

  it('failed は除外する（failed が最新でも completed を選ぶ）', () => {
    const refs = [
      ref('dia-001', 'desktop', '2026-01-01T00:00:00Z'),
      ref('dia-002', 'desktop', '2026-01-02T00:00:00Z', 'failed')
    ]
    expect(latestDiarizationBySource(refs).get('desktop')?.id).toBe('dia-001')
  })

  it('completed だけが failed のソースは含まれない', () => {
    const refs = [ref('dia-001', 'desktop', '2026-01-01T00:00:00Z', 'failed')]
    expect(latestDiarizationBySource(refs).size).toBe(0)
  })
})

describe('diarizationTargetSourceIds', () => {
  const makeSource = (
    id: string,
    kind: SessionSource['kind'],
    chunkCount = 1,
    enabled = true
  ): SessionSource => ({
    id,
    kind,
    enabled,
    audio: {
      dir: `audio/${id}`,
      format: 'wav',
      encoding: { ...DEFAULT_ENCODING },
      chunks: Array.from({ length: chunkCount }, (_, i) => ({
        file: `audio/${id}/chunk_00${i}.wav`,
        bytes: 100,
        audioOffsetSeconds: i * 3,
        durationSeconds: 3,
        recordedAt: '2026-01-01T00:00:00Z'
      }))
    }
  })

  it('microphone + desktop の両方録音では desktop のみ', () => {
    const sources = [makeSource('microphone', 'microphone'), makeSource('desktop', 'desktop')]
    expect(diarizationTargetSourceIds(sources)).toEqual(['desktop'])
  })

  it('desktop のみなら desktop', () => {
    expect(diarizationTargetSourceIds([makeSource('desktop', 'desktop')])).toEqual(['desktop'])
  })

  it('microphone のみなら microphone', () => {
    expect(diarizationTargetSourceIds([makeSource('microphone', 'microphone')])).toEqual([
      'microphone'
    ])
  })

  it('mixed / imported はそのソース', () => {
    expect(diarizationTargetSourceIds([makeSource('mixed', 'mixed')])).toEqual(['mixed'])
    expect(diarizationTargetSourceIds([makeSource('imported', 'imported')])).toEqual(['imported'])
  })

  it('enabled=false のソースは除外', () => {
    const sources = [
      makeSource('microphone', 'microphone', 1, false),
      makeSource('desktop', 'desktop')
    ]
    // microphone が無効でも desktop が対象になるのは変わらない
    expect(diarizationTargetSourceIds(sources)).toEqual(['desktop'])
    expect(diarizationTargetSourceIds([makeSource('microphone', 'microphone', 1, false)])).toEqual(
      []
    )
  })

  it('チャンク 0 のソースは除外', () => {
    const sources = [
      makeSource('microphone', 'microphone'),
      makeSource('desktop', 'desktop', 0)
    ]
    // desktop に音声が無いので microphone が対象になる
    expect(diarizationTargetSourceIds(sources)).toEqual(['microphone'])
    expect(diarizationTargetSourceIds([makeSource('desktop', 'desktop', 0)])).toEqual([])
  })
})

describe('formatDiarization / parseDiarization', () => {
  const base: DiarizationResult = {
    version: 1,
    id: 'dia-001',
    sessionId: '20261115_134200_x4f2',
    sourceId: 'desktop',
    model: 'nemotron-3-diarization',
    status: 'completed',
    createdAt: '2026-11-15T13:42:00.000Z',
    segments: [
      { start: 0, end: 1.5, speaker: 0 },
      { start: 2, end: 4, speaker: 1 }
    ]
  }

  it('roundtrip する', () => {
    const parsed = parseDiarization(formatDiarization(base))
    expect(parsed).toEqual(base)
  })

  it('error 付き failed も roundtrip する', () => {
    const failed: DiarizationResult = {
      ...base,
      status: 'failed',
      segments: [],
      error: 'exit code 1'
    }
    expect(parseDiarization(formatDiarization(failed))).toEqual(failed)
  })

  it('壊れた JSON は例外', () => {
    expect(() => parseDiarization('not json')).toThrow()
    expect(() => parseDiarization('{}')).toThrow()
  })

  it('validateDiarization は正常系で空を返す', () => {
    expect(validateDiarization(base)).toEqual([])
  })

  it('diarizationFilePath は規則どおり', () => {
    expect(diarizationFilePath('dia-001')).toBe('diarization/dia-001.json')
  })
})
