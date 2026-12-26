/**
 * speakerAssign（話者分離結果の会話行への割り当て）のテスト
 *
 * 担保する不変条件（doc/speaker-diarization-plan.md §3.6）:
 * - 行と最も長く重なる区間の speaker を採用し、同じ長さなら番号の小さい方
 * - 重なり 0 の行・トラックのないソースの行は従来の speaker のまま
 * - 既定名は desktop=「相手 n」・それ以外=「話者 n」、1 人なら名前を付けない
 * - speakerNames の名前が優先され、別 diarizationId の名前は使われない
 */
import {
  applySpeakers,
  parseSpeakerKey,
  speakerKeyOf,
  type SpeakerTrack
} from '@shared/speakerAssign'
import { lineSpeakerLabel, type ConversationLine } from '@shared/conversation'
import type { SessionSource } from '@shared/session'
import { DEFAULT_ENCODING } from '@shared/audioFormat'

const makeSource = (id: string, kind: SessionSource['kind']): SessionSource => ({
  id,
  kind,
  enabled: true,
  audio: {
    dir: `audio/${id}`,
    format: 'wav',
    encoding: { ...DEFAULT_ENCODING },
    chunks: []
  }
})

const makeLine = (
  start: number,
  end: number,
  sourceId: string,
  speaker: ConversationLine['speaker'] = 'other'
): ConversationLine => ({
  start,
  end,
  text: 'テスト',
  speaker,
  sourceId,
  transcriptId: 'post-001',
  segmentIndex: 0
})

/** desktop ソースの 2 話者トラック（0: 0-10s, 1: 10-20s, 0: 20-30s） */
const desktopTrack: SpeakerTrack = {
  sourceId: 'desktop',
  diarizationId: 'dia-001',
  speakerCount: 2,
  segments: [
    { start: 0, end: 10, speaker: 0 },
    { start: 10, end: 20, speaker: 1 },
    { start: 20, end: 30, speaker: 0 }
  ]
}

const bothSources = [makeSource('microphone', 'microphone'), makeSource('desktop', 'desktop')]

describe('applySpeakers', () => {
  it('最長の重なりを持つ speaker を割り当てる', () => {
    // 行 [8, 12) は speaker 0 と 2 秒、speaker 1 と 2 秒…ではなく
    // [8,10)=0 が 2 秒、[10,12)=1 が 2 秒。同長なので番号の小さい 0
    const lines = applySpeakers(
      [makeLine(8, 12, 'desktop')],
      [desktopTrack],
      bothSources,
      undefined
    )
    expect(lines[0].speakerKey).toBe('desktop#dia-001#0')
    expect(lines[0].speakerName).toBe('相手 1')
  })

  it('重なりが長い方を優先する', () => {
    // [9, 13) は 0 と 1 秒、1 と 3 秒 → speaker 1
    const lines = applySpeakers(
      [makeLine(9, 13, 'desktop')],
      [desktopTrack],
      bothSources,
      undefined
    )
    expect(lines[0].speakerKey).toBe('desktop#dia-001#1')
    expect(lines[0].speakerName).toBe('相手 2')
  })

  it('同じ重なり時間なら番号の小さい speaker', () => {
    // ちょうど [8, 12) は両者 2 秒 → speaker 0
    const lines = applySpeakers(
      [makeLine(8, 12, 'desktop')],
      [desktopTrack],
      bothSources,
      undefined
    )
    expect(lines[0].speakerKey).toBe('desktop#dia-001#0')
  })

  it('重なり 0 の行は従来の speaker のまま（speakerKey なし）', () => {
    const lines = applySpeakers(
      [makeLine(40, 45, 'desktop')],
      [desktopTrack],
      bothSources,
      undefined
    )
    expect(lines[0].speakerKey).toBeUndefined()
    expect(lines[0].speakerName).toBeUndefined()
    expect(lines[0].speaker).toBe('other')
  })

  it('トラックのないソースの行は影響しない（マイク行は「自分」のまま）', () => {
    const lines = applySpeakers(
      [makeLine(0, 5, 'microphone', 'me')],
      [desktopTrack],
      bothSources,
      undefined
    )
    expect(lines[0].speakerKey).toBeUndefined()
    expect(lines[0].speaker).toBe('me')
    expect(lineSpeakerLabel(lines[0])).toBe('自分')
  })

  it('desktop ソースは「相手 n」、microphone/mixed は「話者 n」', () => {
    const micTrack: SpeakerTrack = { ...desktopTrack, sourceId: 'microphone' }
    const micOnly = [makeSource('microphone', 'microphone')]
    const lines = applySpeakers(
      [makeLine(0, 5, 'microphone', 'me')],
      [micTrack],
      micOnly,
      undefined
    )
    expect(lines[0].speakerName).toBe('話者 1')
  })

  it('話者 1 人のトラックは既定名を付けない（speakerKey は付く）', () => {
    const singleTrack: SpeakerTrack = {
      sourceId: 'desktop',
      diarizationId: 'dia-001',
      speakerCount: 1,
      segments: [{ start: 0, end: 10, speaker: 0 }]
    }
    const lines = applySpeakers(
      [makeLine(0, 5, 'desktop')],
      [singleTrack],
      bothSources,
      undefined
    )
    expect(lines[0].speakerKey).toBe('desktop#dia-001#0')
    expect(lines[0].speakerName).toBeUndefined()
    // ラベルは従来の「相手」にフォールバック
    expect(lineSpeakerLabel(lines[0])).toBe('相手')
  })

  it('speakerNames の名前が優先される', () => {
    const lines = applySpeakers(
      [makeLine(0, 5, 'desktop')],
      [desktopTrack],
      bothSources,
      { 'dia-001': { '0': '田中さん' } }
    )
    expect(lines[0].speakerName).toBe('田中さん')
    expect(lineSpeakerLabel(lines[0])).toBe('田中さん')
  })

  it('話者 1 人でも名前があればそれを使う', () => {
    const singleTrack: SpeakerTrack = {
      sourceId: 'desktop',
      diarizationId: 'dia-001',
      speakerCount: 1,
      segments: [{ start: 0, end: 10, speaker: 0 }]
    }
    const lines = applySpeakers(
      [makeLine(0, 5, 'desktop')],
      [singleTrack],
      bothSources,
      { 'dia-001': { '0': '田中さん' } }
    )
    expect(lines[0].speakerName).toBe('田中さん')
  })

  it('別の diarizationId の名前は使われない（再解析でリセットされる）', () => {
    const lines = applySpeakers(
      [makeLine(0, 5, 'desktop')],
      [desktopTrack],
      bothSources,
      { 'dia-999': { '0': '田中さん' } }
    )
    expect(lines[0].speakerName).toBe('相手 1')
  })

  it('トラックが無ければ行をそのまま返す', () => {
    const original = [makeLine(0, 5, 'desktop')]
    const lines = applySpeakers(original, [], bothSources, undefined)
    expect(lines).toBe(original)
    expect(lines[0].speakerKey).toBeUndefined()
  })

  it('同時発話で重なる区間の両方を考慮する', () => {
    const overlapTrack: SpeakerTrack = {
      sourceId: 'desktop',
      diarizationId: 'dia-001',
      speakerCount: 2,
      segments: [
        { start: 0, end: 5, speaker: 0 },
        { start: 3, end: 8, speaker: 1 }
      ]
    }
    // [4, 6) は 0 と 1 秒（4-5）、1 と 2 秒（4-6）→ speaker 1
    const lines = applySpeakers(
      [makeLine(4, 6, 'desktop')],
      [overlapTrack],
      bothSources,
      undefined
    )
    expect(lines[0].speakerKey).toBe('desktop#dia-001#1')
  })
})

describe('speakerKeyOf / parseSpeakerKey', () => {
  it('roundtrip する', () => {
    const key = speakerKeyOf('desktop', 'dia-001', 2)
    expect(key).toBe('desktop#dia-001#2')
    expect(parseSpeakerKey(key)).toEqual({ diarizationId: 'dia-001', speaker: 2 })
  })

  it('sourceId に # が含まれても最後の 2 要素で解釈する', () => {
    // sourceId は実際には SAFE_ID だが、parse は後ろから取る
    expect(parseSpeakerKey('desktop#dia-002#0')).toEqual({ diarizationId: 'dia-002', speaker: 0 })
  })

  it('不正なキーは null', () => {
    expect(parseSpeakerKey('invalid')).toBeNull()
    expect(parseSpeakerKey('')).toBeNull()
  })
})

describe('lineSpeakerLabel', () => {
  it('speakerName を優先し、なければ自分/相手にフォールバック', () => {
    const base = makeLine(0, 1, 'desktop')
    expect(lineSpeakerLabel({ ...base, speakerName: '田中さん' })).toBe('田中さん')
    expect(lineSpeakerLabel({ ...base, speaker: 'me' })).toBe('自分')
    expect(lineSpeakerLabel({ ...base, speaker: 'other' })).toBe('相手')
    expect(lineSpeakerLabel({ ...base, speaker: null })).toBeNull()
  })
})
