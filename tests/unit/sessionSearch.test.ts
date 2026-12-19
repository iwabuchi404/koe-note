/**
 * 全文検索サービス（main 側・MT-2）
 *
 * sessions/<id>/session.json（タイトル・メモ）と transcripts/<id>.json（本文）、
 * 旧形式 *.trans.txt を横断してヒットを返すことを tmp ディレクトリで検証する。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { searchWorkspace } from '@main/services/sessionSearch'
import { createSession, type SessionMeta } from '@shared/session'
import { DEFAULT_ENCODING } from '@shared/audioFormat'
import type { TranscriptResult } from '@shared/transcript'

let root: string
let sessionsDir: string

const buildTranscript = (texts: string[]): TranscriptResult => ({
  version: 1,
  id: 'live-001',
  sessionId: 'sess-1',
  mode: 'live',
  engine: 'faster-whisper',
  model: 'kotoba',
  sourceId: 'microphone',
  language: 'ja',
  status: 'completed',
  createdAt: '2026-11-23T14:00:00.000Z',
  edited: false,
  segments: texts.map((text, index) => ({
    id: `seg-${String(index).padStart(4, '0')}`,
    start: index * 4,
    end: index * 4 + 3,
    text,
    confidence: 0.9
  }))
})

/** sessions/<id>/ に session.json＋transcript を書き出す */
const writeSession = (
  id: string,
  meta: SessionMeta,
  transcripts: TranscriptResult[] = []
): void => {
  const dir = join(sessionsDir, id)
  mkdirSync(join(dir, 'transcripts'), { recursive: true })
  const session = createSession({
    id,
    createdAt: '2026-11-23T14:00:00.000Z',
    sources: [{ id: 'microphone', kind: 'microphone', format: 'wav', encoding: DEFAULT_ENCODING }]
  })
  session.meta = meta
  session.state = 'completed'
  session.transcripts = transcripts.map((t) => ({
    id: t.id,
    file: `transcripts/${t.id}.json`,
    mode: t.mode,
    engine: t.engine,
    model: t.model,
    sourceId: t.sourceId,
    language: t.language,
    status: t.status,
    createdAt: t.createdAt
  }))
  writeFileSync(join(dir, 'session.json'), JSON.stringify(session), 'utf8')
  for (const t of transcripts) {
    writeFileSync(join(dir, 'transcripts', `${t.id}.json`), JSON.stringify(t), 'utf8')
  }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'koenote-search-'))
  sessionsDir = join(root, 'sessions')
  mkdirSync(sessionsDir, { recursive: true })
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('searchWorkspace', () => {
  it('タイトル・メモ・本文を横断してヒットする', () => {
    writeSession('sess-1', { title: '予算会議', memo: '来期の予算配分を確認' }, [
      buildTranscript(['議題は予算の査定', 'マーケティング費'])
    ])
    writeSession('sess-2', { title: '雑談メモ' }, [buildTranscript(['特に決まりなし'])])

    const results = searchWorkspace(root, sessionsDir, '予算')
    expect(results).toHaveLength(1)
    const hit = results[0]
    expect(hit.kind).toBe('session')
    expect(hit.key).toBe('sess-1')
    // title + memo + 本文1行の3件
    expect(hit.hits).toHaveLength(3)
    expect(hit.hits.find((h) => h.where === 'title')?.snippet).toContain('予算')
    expect(hit.hits.find((h) => h.where === 'memo')?.snippet).toContain('予算')
    const body = hit.hits.find((h) => h.where === 'body')!
    expect(body.transcriptId).toBe('live-001')
    expect(body.sourceId).toBe('microphone')
    expect(body.start).toBe(0)
  })

  it('本文のみヒットするセッションも拾う（タイトル不一致）', () => {
    writeSession('sess-1', { title: '朝会' }, [buildTranscript(['決算の見通しを共有'])])

    const results = searchWorkspace(root, sessionsDir, '決算')
    expect(results).toHaveLength(1)
    expect(results[0].hits.every((h) => h.where === 'body')).toBe(true)
  })

  it('旧形式 *.trans.txt を検索し音声ファイル名を key にする', () => {
    writeFileSync(
      join(root, 'recording_20261122.trans.txt'),
      JSON.stringify({
        metadata: { audioFile: 'recording_20261122.mp3' },
        segments: [{ start: 0, end: 3, text: '旧録音の予算メモ' }]
      }),
      'utf8'
    )

    const results = searchWorkspace(root, sessionsDir, '予算')
    expect(results).toHaveLength(1)
    expect(results[0].kind).toBe('legacy')
    expect(results[0].key).toBe('recording_20261122.mp3')
    expect(results[0].hits[0].where).toBe('body')
  })

  it('空クエリは空配列・ヒットなしも空配列', () => {
    writeSession('sess-1', { title: '会議' }, [buildTranscript(['メモ'])])
    expect(searchWorkspace(root, sessionsDir, '   ')).toHaveLength(0)
    expect(searchWorkspace(root, sessionsDir, '存在しない語')).toHaveLength(0)
  })

  it('コンテキストノートのメモ本文と引用補足が memo ヒットになる', () => {
    writeSession('sess-1', {
      title: '朝会',
      contextPacks: [
        {
          id: 'pack-default',
          basePromptPreset: 'summary',
          blocks: [
            { id: 'mb1', type: 'memo', label: 'note', text: '稟議書の締切は金曜' },
            { id: 'q1', type: 'quote', tag: 'important', start: 0, end: 3, note: '監査対応の補足' }
          ]
        }
      ]
    })

    const memoHit = searchWorkspace(root, sessionsDir, '稟議書')
    expect(memoHit).toHaveLength(1)
    expect(memoHit[0].hits.some((h) => h.where === 'memo' && h.snippet.includes('稟議書'))).toBe(true)

    const noteHit = searchWorkspace(root, sessionsDir, '監査')
    expect(noteHit).toHaveLength(1)
    expect(noteHit[0].hits.some((h) => h.where === 'memo' && h.snippet.includes('監査対応'))).toBe(true)
  })

  it('旧 meta.memo と同文のメモブロックは重複ヒットしない', () => {
    const sameText = '重複するメモ文'
    writeSession('sess-1', {
      memo: sameText,
      contextPacks: [
        {
          id: 'pack-default',
          basePromptPreset: 'summary',
          blocks: [{ id: 'mb1', type: 'memo', label: 'note', text: sameText }]
        }
      ]
    })

    const results = searchWorkspace(root, sessionsDir, '重複する')
    expect(results).toHaveLength(1)
    expect(results[0].hits.filter((h) => h.where === 'memo')).toHaveLength(1)
  })

  it('壊れた session.json があっても他の結果は返る', () => {
    writeSession('sess-1', { title: '予算会議' }, [])
    const broken = join(sessionsDir, 'sess-broken')
    mkdirSync(broken, { recursive: true })
    writeFileSync(join(broken, 'session.json'), '{invalid json', 'utf8')

    const results = searchWorkspace(root, sessionsDir, '予算')
    expect(results).toHaveLength(1)
    expect(results[0].key).toBe('sess-1')
  })
})
