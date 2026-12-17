/**
 * transcript - 構造化文字起こし結果のスキーマと構築ロジック
 *
 * 複数エンジン・複数結果を同一構造で扱うための基本型。
 * タイムスタンプはセッション相対秒に統一する。
 */
import { describe, it, expect } from 'vitest'
import {
  TRANSCRIPT_VERSION,
  appendTranscriptSegment,
  audioSourceIdForPlayback,
  audioSourceIdsForPlayback,
  createTranscript,
  formatTranscript,
  markTranscriptEdited,
  mergeTranscriptSegments,
  missingLiveChunkNumbers,
  parseTranscript,
  selectRepresentativeTranscripts,
  transcriptSegmentId,
  validateTranscript,
  withTranscriptStatus
} from '../../src/shared/transcript'

const PARAMS = {
  id: 'live-001',
  sessionId: '20261115_134200_x4f2',
  mode: 'live' as const,
  engine: 'faster-whisper',
  model: 'kotoba-whisper-v2.0-faster',
  sourceId: 'microphone',
  language: 'ja',
  createdAt: '2026-11-15T13:42:00.000Z'
}

describe('createTranscript', () => {
  it('status=running・segments空・edited=false で作る', () => {
    const t = createTranscript(PARAMS)
    expect(t.version).toBe(TRANSCRIPT_VERSION)
    expect(t.status).toBe('running')
    expect(t.segments).toHaveLength(0)
    expect(t.edited).toBe(false)
    expect(t.sessionId).toBe('20261115_134200_x4f2')
    expect(t.mode).toBe('live')
  })
})

describe('audioSourceIdForPlayback', () => {
  const t = (sourceId: string, count: number) => ({
    sourceId,
    segments: Array.from({ length: count }, (_, i) => ({
      id: `seg-${i}`,
      start: i,
      end: i + 1,
      text: 'x'
    }))
  })

  it('セグメントのある transcript のソースを返す', () => {
    // マイク無音・デスクトップに発言がある separate 録音では
    // desktop を再生する（以前は常に先頭ソース=無音になっていた）
    expect(audioSourceIdForPlayback([t('microphone', 0), t('desktop', 3)])).toBe('desktop')
  })

  it('単一 transcript はそのソースを返す', () => {
    expect(audioSourceIdForPlayback([t('desktop', 2)])).toBe('desktop')
  })

  it('全て空なら先頭 transcript のソースにフォールバック', () => {
    expect(audioSourceIdForPlayback([t('microphone', 0), t('desktop', 0)])).toBe('microphone')
  })

  it('transcript 0件なら undefined', () => {
    expect(audioSourceIdForPlayback([])).toBeUndefined()
  })
})

describe('appendTranscriptSegment', () => {
  it('id を seg-0001 形式で採番する', () => {
    let t = createTranscript(PARAMS)
    t = appendTranscriptSegment(t, { start: 0, end: 2.87, text: 'こんにちは' })
    t = appendTranscriptSegment(t, { start: 3.0, end: 5.5, text: '世界' })
    expect(t.segments[0].id).toBe('seg-0000')
    expect(t.segments[1].id).toBe('seg-0001')
  })

  it('chunkNumber・speakerId・confidence を保持できる（任意項目）', () => {
    const t = appendTranscriptSegment(createTranscript(PARAMS), {
      chunkNumber: 3,
      start: 9.0,
      end: 11.2,
      text: 'テスト',
      speakerId: 'speaker-1',
      confidence: 0.92
    })
    const seg = t.segments[0]
    expect(seg.chunkNumber).toBe(3)
    expect(seg.speakerId).toBe('speaker-1')
    expect(seg.confidence).toBe(0.92)
  })

  it('元の transcript は変えない（イミュータブル）', () => {
    const before = createTranscript(PARAMS)
    appendTranscriptSegment(before, { start: 0, end: 1, text: 'x' })
    expect(before.segments).toHaveLength(0)
  })
})

describe('status / edited', () => {
  it('running → completed', () => {
    const t = withTranscriptStatus(createTranscript(PARAMS), 'completed')
    expect(t.status).toBe('completed')
  })

  it('edited フラグを立てられる', () => {
    const t = markTranscriptEdited(createTranscript(PARAMS))
    expect(t.edited).toBe(true)
  })
})

describe('segment id 採番', () => {
  it('seg-NNNN 形式', () => {
    expect(transcriptSegmentId(0)).toBe('seg-0000')
    expect(transcriptSegmentId(12)).toBe('seg-0012')
    expect(transcriptSegmentId(12345)).toBe('seg-12345')
  })
})

describe('parseTranscript / formatTranscript', () => {
  it('往復で復元できる', () => {
    let t = createTranscript(PARAMS)
    t = appendTranscriptSegment(t, { start: 0, end: 2.87, text: 'では会議を始めましょう' })
    t = appendTranscriptSegment(t, { start: 2.9, end: 5.0, text: 'はい' })
    t = withTranscriptStatus(t, 'completed')
    const restored = parseTranscript(formatTranscript(t))
    expect(restored).toEqual(t)
    expect(validateTranscript(restored)).toEqual([])
  })

  it('壊れた JSON は投げる', () => {
    expect(() => parseTranscript('not json')).toThrow('JSON')
  })

  it('必須フィールドが無いものは投げる', () => {
    expect(() => parseTranscript('{}')).toThrow('version')
    const noSession = { ...createTranscript(PARAMS), sessionId: undefined }
    expect(() => parseTranscript(JSON.stringify(noSession))).toThrow('sessionId')
    const noSegs = { ...createTranscript(PARAMS), segments: undefined }
    expect(() => parseTranscript(JSON.stringify(noSegs))).toThrow('segments')
  })

  it('version が新しすぎるものは投げる', () => {
    const future = { ...createTranscript(PARAMS), version: TRANSCRIPT_VERSION + 1 }
    expect(() => parseTranscript(JSON.stringify(future))).toThrow('version')
  })
})

describe('validateTranscript', () => {
  it('end < start を検出する', () => {
    const t = appendTranscriptSegment(createTranscript(PARAMS), {
      start: 5,
      end: 2,
      text: 'x'
    })
    expect(validateTranscript(t).some((p) => p.includes('end'))).toBe(true)
  })

  it('start が前セグメントより小さい順序異常を検出する', () => {
    let t = appendTranscriptSegment(createTranscript(PARAMS), {
      start: 5,
      end: 6,
      text: 'a'
    })
    t = appendTranscriptSegment(t, { start: 3, end: 4, text: 'b' })
    expect(validateTranscript(t).some((p) => p.includes('順序異常'))).toBe(true)
  })

  it('confidence の範囲外を検出する', () => {
    const t = appendTranscriptSegment(createTranscript(PARAMS), {
      start: 0,
      end: 1,
      text: 'x',
      confidence: 1.5
    })
    expect(validateTranscript(t).some((p) => p.includes('confidence'))).toBe(true)
  })

  it('正常な結果は問題なし', () => {
    let t = createTranscript(PARAMS)
    t = appendTranscriptSegment(t, { start: 0, end: 2.87, text: 'a' })
    t = appendTranscriptSegment(t, { start: 2.9, end: 5.0, text: 'b', chunkNumber: 1 })
    expect(validateTranscript(t)).toEqual([])
  })
})

describe('missingLiveChunkNumbers', () => {
  it('セグメントに無いチャンク番号を昇順で返す（1始まり）', () => {
    const segments = [{ chunkNumber: 1 }, { chunkNumber: 3 }]
    expect(missingLiveChunkNumbers([1, 2, 3, 4], segments)).toEqual([2, 4])
  })

  it('全チャンクが埋まっていれば空配列', () => {
    expect(missingLiveChunkNumbers([1, 2], [{ chunkNumber: 1 }, { chunkNumber: 2 }])).toEqual([])
  })

  it('chunkNumber を持たないセグメントは対象外（全欠け）', () => {
    expect(missingLiveChunkNumbers([1, 2], [{ text: 'x' } as { chunkNumber?: number }])).toEqual(
      [1, 2]
    )
  })

  it('対象が空なら空配列', () => {
    expect(missingLiveChunkNumbers([], [])).toEqual([])
  })

  it('保存失敗で番号が飛んでいても実在する番号だけが欠け対象になる', () => {
    // チャンク #2 の保存に失敗 → ディスクには #1,#3,#4 だけある。
    // #2 は補完不能なので欠け対象に含めない
    const segments = [{ chunkNumber: 1 }, { chunkNumber: 4 }]
    expect(missingLiveChunkNumbers([1, 3, 4], segments)).toEqual([3])
  })

  it('transcript に有るが実在しない番号は無視される', () => {
    // 削除されたチャンクのセグメントが残っていても、実在番号が全て
    // 埋まっていれば欠けは無い
    const segments = [{ chunkNumber: 1 }, { chunkNumber: 2 }, { chunkNumber: 99 }]
    expect(missingLiveChunkNumbers([1, 2], segments)).toEqual([])
  })
})

describe('mergeTranscriptSegments', () => {
  const base = () => {
    let t = createTranscript(PARAMS)
    t = appendTranscriptSegment(t, { chunkNumber: 1, start: 0, end: 2, text: 'a' })
    t = appendTranscriptSegment(t, { chunkNumber: 3, start: 20, end: 22, text: 'c' })
    return t
  }

  it('中挿しして開始位置順に並べ id を採番し直す', () => {
    const merged = mergeTranscriptSegments(base(), [
      { chunkNumber: 2, start: 10, end: 12, text: 'b' }
    ])
    expect(merged.segments.map((s) => s.text)).toEqual(['a', 'b', 'c'])
    expect(merged.segments.map((s) => s.id)).toEqual(['seg-0000', 'seg-0001', 'seg-0002'])
    expect(merged.segments[1].chunkNumber).toBe(2)
  })

  it('追加が無ければ id 採番は維持される', () => {
    const merged = mergeTranscriptSegments(base(), [])
    expect(merged.segments.map((s) => s.id)).toEqual(['seg-0000', 'seg-0001'])
    expect(validateTranscript(merged)).toEqual([])
  })

  it('複数チャンク分の追加も時系列でマージされる', () => {
    const merged = mergeTranscriptSegments(base(), [
      { chunkNumber: 2, start: 10, end: 11, text: 'b1' },
      { chunkNumber: 2, start: 11, end: 12, text: 'b2' },
      { chunkNumber: 4, start: 30, end: 31, text: 'd' }
    ])
    expect(merged.segments.map((s) => s.text)).toEqual(['a', 'b1', 'b2', 'c', 'd'])
    expect(validateTranscript(merged)).toEqual([])
  })
})

describe('audioSourceIdsForPlayback（ST-3: 同期再生ソース選出）', () => {
  const src = (id: string, chunks: number, enabled = true) => ({
    id,
    enabled,
    audio: { chunks: Array.from({ length: chunks }, (_, i) => ({ chunkNumber: i + 1 })) }
  })

  it('表示中 transcript のソースのうち音声のあるものをセッション順で返す', () => {
    const sources = [src('microphone', 3), src('desktop', 2)]
    const shown = [{ sourceId: 'desktop' }, { sourceId: 'microphone' }]
    expect(audioSourceIdsForPlayback(shown, sources)).toEqual(['microphone', 'desktop'])
  })

  it('音声チャンクが無いソースは除外される（片肺録音の無音防止）', () => {
    const sources = [src('microphone', 0), src('desktop', 2)]
    const shown = [{ sourceId: 'microphone' }, { sourceId: 'desktop' }]
    expect(audioSourceIdsForPlayback(shown, sources)).toEqual(['desktop'])
  })

  it('transcript の無いソースは再生対象にしない', () => {
    const sources = [src('microphone', 3), src('desktop', 2)]
    expect(audioSourceIdsForPlayback([{ sourceId: 'desktop' }], sources)).toEqual(['desktop'])
  })

  it('表示対象が空なら音声のある全ソースにフォールバック', () => {
    const sources = [src('microphone', 3), src('desktop', 0), src('mixed', 1)]
    expect(audioSourceIdsForPlayback([], sources)).toEqual(['microphone', 'mixed'])
  })

  it('無効なソースはフォールバックにも含めない', () => {
    const sources = [src('microphone', 0), src('desktop', 2, false)]
    expect(audioSourceIdsForPlayback([], sources)).toEqual([])
  })
})

describe('selectRepresentativeTranscripts（ST-5: ソース別代表選出）', () => {
  const tr = (
    id: string,
    sourceId: string,
    mode: 'live' | 'post',
    status: 'completed' | 'running' | 'failed' = 'completed'
  ) => ({ ...createTranscript({ ...PARAMS, id, sourceId, mode }), status })

  it('live と post が同じソースにあれば post(completed) を選ぶ', () => {
    const list = [tr('live-1', 'microphone', 'live'), tr('post-1', 'microphone', 'post')]
    const picked = selectRepresentativeTranscripts(list)
    expect(picked.map((t) => t.id)).toEqual(['post-1'])
  })

  it('post が複数あれば末尾（最新）を選ぶ', () => {
    const list = [
      tr('post-old', 'microphone', 'post'),
      tr('live-1', 'microphone', 'live'),
      tr('post-new', 'microphone', 'post')
    ]
    expect(selectRepresentativeTranscripts(list).map((t) => t.id)).toEqual(['post-new'])
  })

  it('completed post が無ければ live の最新を選ぶ', () => {
    const list = [
      tr('post-failed', 'microphone', 'post', 'failed'),
      tr('live-old', 'microphone', 'live'),
      tr('live-new', 'microphone', 'live')
    ]
    expect(selectRepresentativeTranscripts(list).map((t) => t.id)).toEqual(['live-new'])
  })

  it('live も無ければそのソースの末尾を選ぶ', () => {
    const list = [tr('post-old', 'microphone', 'post', 'running'), tr('post-new', 'microphone', 'post', 'running')]
    expect(selectRepresentativeTranscripts(list).map((t) => t.id)).toEqual(['post-new'])
  })

  it('ソースごとに1本ずつ返す', () => {
    const list = [
      tr('live-mic', 'microphone', 'live'),
      tr('post-mic', 'microphone', 'post'),
      tr('live-pc', 'desktop', 'live')
    ]
    const picked = selectRepresentativeTranscripts(list)
    expect(picked.map((t) => t.id).sort()).toEqual(['live-pc', 'post-mic'])
  })

  it('空配列は空を返す', () => {
    expect(selectRepresentativeTranscripts([])).toEqual([])
  })
})
