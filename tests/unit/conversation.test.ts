/**
 * conversation - 会話表示用の純粋関数
 *
 * 固定する挙動:
 *   - 複数ソースの transcript は時刻順に1本の会話へマージする
 *   - microphone=自分 / desktop=相手 / mixed・不明=null
 *   - 空テキスト（無音行）は除く
 *   - 旧形式は speaker=null の行に変換する
 *   - 印は時間帯の重なりで発言に対応付ける
 */
import { describe, it, expect } from 'vitest'
import {
  mergeConversation,
  legacyToConversationLines,
  markForLine,
  isLineMarked
} from '../../src/shared/conversation'
import type { SessionSource, SessionMark } from '../../src/shared/session'
import type { TranscriptResult, TranscriptSegment } from '../../src/shared/transcript'
import type { TranscriptionFile } from '../../src/shared/types'

const buildSource = (id: string, kind: SessionSource['kind']): SessionSource => ({
  id,
  kind,
  enabled: true,
  audio: {
    dir: `audio/${id}`,
    format: 'mp3',
    encoding: { sampleRate: 44100, channels: 1, bitDepth: 16, mp3BitrateKbps: 128 },
    chunks: []
  }
})

const buildTranscript = (
  id: string,
  sourceId: string,
  segments: Array<Partial<TranscriptSegment> & Pick<TranscriptSegment, 'start' | 'end' | 'text'>>
): TranscriptResult => ({
  version: 1,
  id,
  sessionId: 'session-1',
  mode: 'live',
  engine: 'faster-whisper',
  model: 'small',
  sourceId,
  language: 'ja',
  status: 'completed',
  createdAt: '2026-11-23T10:00:00Z',
  edited: false,
  segments: segments.map((s, i) => ({ id: `seg-${String(i).padStart(4, '0')}`, ...s }))
})

describe('mergeConversation', () => {
  const sources = [buildSource('microphone', 'microphone'), buildSource('desktop', 'desktop')]

  it('複数ソースの発言を時刻順にマージする', () => {
    const lines = mergeConversation(
      [
        buildTranscript('t-mic', 'microphone', [
          { start: 0, end: 2, text: '自分の発言' },
          { start: 10, end: 12, text: '自分の2番目の発言' }
        ]),
        buildTranscript('t-pc', 'desktop', [
          { start: 3, end: 9, text: '相手の発言' }
        ])
      ],
      sources
    )
    expect(lines.map((l) => l.text)).toEqual(['自分の発言', '相手の発言', '自分の2番目の発言'])
    expect(lines.map((l) => l.speaker)).toEqual(['me', 'other', 'me'])
    expect(lines.map((l) => l.sourceId)).toEqual(['microphone', 'desktop', 'microphone'])
  })

  it('mixed・不明ソースは speaker=null', () => {
    const lines = mergeConversation(
      [
        buildTranscript('t-mix', 'mix', [{ start: 0, end: 1, text: 'a' }]),
        buildTranscript('t-unknown', 'ghost', [{ start: 2, end: 3, text: 'b' }])
      ],
      [buildSource('mix', 'mixed')]
    )
    expect(lines.map((l) => l.speaker)).toEqual([null, null])
  })

  it('空テキスト・空白のみのセグメントを除く', () => {
    const lines = mergeConversation(
      [
        buildTranscript('t', 'microphone', [
          { start: 0, end: 1, text: '  ' },
          { start: 1, end: 2, text: '内容あり' },
          { start: 2, end: 3, text: '' }
        ])
      ],
      sources
    )
    expect(lines).toHaveLength(1)
    expect(lines[0].text).toBe('内容あり')
  })

  it('同時刻の発言は sourceId で安定して並ぶ', () => {
    const lines = mergeConversation(
      [
        buildTranscript('t-pc', 'desktop', [{ start: 5, end: 6, text: 'desktop' }]),
        buildTranscript('t-mic', 'microphone', [{ start: 5, end: 6, text: 'microphone' }])
      ],
      sources
    )
    expect(lines.map((l) => l.sourceId)).toEqual(['desktop', 'microphone'])
  })
})

describe('legacyToConversationLines', () => {
  it('旧形式を speaker=null の行に変換し時刻順にする', () => {
    const file: TranscriptionFile = {
      filePath: '/x/a.trans.txt',
      isModified: false,
      metadata: {
        audioFile: 'a.mp3',
        model: 'small',
        transcribedAt: '2026-01-01T00:00:00Z',
        duration: 10,
        segmentCount: 3,
        language: 'ja',
        speakers: []
      },
      segments: [
        { start: 8, end: 10, text: '後の発言' },
        { start: 0, end: 3, text: '先の発言' },
        { start: 4, end: 5, text: '   ' }
      ]
    }
    const lines = legacyToConversationLines(file)
    expect(lines.map((l) => l.text)).toEqual(['先の発言', '後の発言'])
    expect(lines.every((l) => l.speaker === null)).toBe(true)
  })
})

describe('markForLine / isLineMarked', () => {
  const marks: SessionMark[] = [
    { id: 'm1', kind: 'important', start: 10, end: 12 },
    { id: 'm2', kind: 'decision', start: 20, end: 22 }
  ]

  it('時間帯が重なる印を返す', () => {
    expect(markForLine({ start: 10, end: 12, text: '', speaker: null, sourceId: 's' }, marks)?.kind).toBe('important')
    expect(markForLine({ start: 11, end: 13, text: '', speaker: null, sourceId: 's' }, marks)?.id).toBe('m1')
  })

  it('重ならない発言は印なし', () => {
    expect(markForLine({ start: 0, end: 5, text: '', speaker: null, sourceId: 's' }, marks)).toBeUndefined()
    expect(markForLine({ start: 12, end: 13, text: '', speaker: null, sourceId: 's' }, marks)).toBeUndefined()
    expect(isLineMarked({ start: 15, end: 18, text: '', speaker: null, sourceId: 's' }, marks)).toBe(false)
  })

  it('隣接行との微小な境界重なりでは印が波及しない（S10）', () => {
    // 行A[4,7] に付けた印が、境界が微小に重なる隣の行B[6.98,12] には波及しない
    const markOnA: SessionMark[] = [{ id: 'mA', kind: 'important', start: 4, end: 7 }]
    const lineA = { start: 4, end: 7, text: '', speaker: null, sourceId: 's' }
    const lineB = { start: 6.98, end: 12, text: '', speaker: null, sourceId: 's' }
    const lineC = { start: 11.99, end: 15, text: '', speaker: null, sourceId: 's' }
    expect(markForLine(lineA, markOnA)?.id).toBe('mA')
    expect(markForLine(lineB, markOnA)).toBeUndefined()
    expect(markForLine(lineC, markOnA)).toBeUndefined()
  })

  it('行を内包する大きな印・行より小さい印にも対応する（S10）', () => {
    // 行より大きい印（複数行にまたがる選択）は対象行すべてに効く
    const wide: SessionMark[] = [{ id: 'w', kind: 'decision', start: 0, end: 100 }]
    const middle = { start: 40, end: 50, text: '', speaker: null, sourceId: 's' }
    expect(markForLine(middle, wide)?.id).toBe('w')
    // ただし外側の行は対象外（中心が印の外）
    const outside = { start: 100, end: 110, text: '', speaker: null, sourceId: 's' }
    expect(markForLine(outside, wide)).toBeUndefined()
    // 行より小さい印もその行に対応する（印の中心が行の範囲内）
    const small: SessionMark[] = [{ id: 's', kind: 'important', start: 41, end: 42 }]
    expect(markForLine(middle, small)?.id).toBe('s')
  })
})
