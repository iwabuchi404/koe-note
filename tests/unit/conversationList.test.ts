/**
 * conversationList - 左ペイン一覧の行モデル化・グループ化・検索
 *
 * 固定する挙動:
 *   - セッションは meta.title、未設定なら「M/D HH:mm の会話」
 *   - 状態: recording=録音中 / interrupted=中断 / finalizing・実行中transcript=文字起こし中
 *   - 旧形式は「音声＋文字起こし」のペアのみ対象
 *   - 日付グループは 今日 / 昨日 / M/D、新しい順
 *   - 検索はタイトル・ファイル名の部分一致
 */
import { describe, it, expect } from 'vitest'
import {
  defaultConversationTitle,
  filterConversationItems,
  formatDurationClock,
  groupConversationItemsByDay,
  listItemFromLegacyFile,
  listItemFromSession,
  type ConversationListItem
} from '../../src/shared/conversationList'
import { createSession, type Session } from '../../src/shared/session'
import type { AudioFile } from '../../src/shared/types'
import { DEFAULT_ENCODING } from '../../src/shared/audioFormat'

const STARTED = new Date(2026, 10, 23, 14, 0) // ローカル時刻 11/23 14:00（TZ 非依存にするため）

const buildSession = (overrides: Partial<Session> = {}): Session => ({
  ...createSession({
    id: '20261123-140000-ab12',
    createdAt: STARTED.toISOString(),
    sources: [
      { id: 'microphone', kind: 'microphone', format: 'wav', encoding: DEFAULT_ENCODING }
    ]
  }),
  recording: {
    startedAt: STARTED.toISOString(),
    endedAt: null,
    durationSeconds: 1930
  },
  ...overrides
})

const buildLegacyFile = (overrides: Partial<AudioFile> = {}): AudioFile => ({
  id: 'recording_20261122.mp3',
  filename: 'recording_20261122.mp3',
  filepath: 'recording_20261122.mp3',
  format: 'mp3',
  size: 1000,
  createdAt: new Date('2026-11-22T16:00:00'),
  duration: 2702,
  isAudioFile: true,
  isPairedFile: true,
  hasTranscriptionFile: true,
  transcriptionPath: 'recording_20261122.trans.txt',
  ...overrides
})

describe('listItemFromSession', () => {
  it('meta.title があればそれを使う', () => {
    const item = listItemFromSession(buildSession({ meta: { title: '定例ミーティング' } }))
    expect(item.title).toBe('定例ミーティング')
    expect(item.kind).toBe('session')
    expect(item.key).toBe('20261123-140000-ab12')
    expect(item.durationSeconds).toBe(1930)
  })

  it('タイトル未設定なら開始日時から生成する', () => {
    const item = listItemFromSession(buildSession())
    expect(item.title).toBe('11/23 14:00 の会話')
    expect(defaultConversationTitle(item.startedAt)).toBe(item.title)
  })

  it('状態を正しく写す', () => {
    expect(listItemFromSession(buildSession()).status).toBe('recording')
    expect(listItemFromSession(buildSession({ state: 'interrupted' })).status).toBe('interrupted')
    expect(listItemFromSession(buildSession({ state: 'finalizing' })).status).toBe('transcribing')
    expect(
      listItemFromSession(
        buildSession({
          state: 'completed',
          transcripts: [
            {
              id: 't1',
              file: 'transcripts/t1.json',
              mode: 'live',
              engine: 'faster-whisper',
              model: 'small',
              sourceId: 'microphone',
              language: 'ja',
              status: 'running',
              createdAt: '2026-11-23T14:00:00.000Z'
            }
          ]
        })
      ).status
    ).toBe('transcribing')
    expect(listItemFromSession(buildSession({ state: 'completed' })).status).toBeNull()
  })
})

describe('listItemFromLegacyFile', () => {
  it('ペアファイルは拡張子なしのファイル名がタイトルになる', () => {
    const item = listItemFromLegacyFile(buildLegacyFile())
    expect(item).not.toBeNull()
    expect(item?.title).toBe('recording_20261122')
    expect(item?.kind).toBe('legacy')
    expect(item?.status).toBeNull()
  })

  it('ペアでない音声・テキストは対象外', () => {
    expect(listItemFromLegacyFile(buildLegacyFile({ isPairedFile: false }))).toBeNull()
    expect(listItemFromLegacyFile(buildLegacyFile({ hasTranscriptionFile: false }))).toBeNull()
    expect(listItemFromLegacyFile(buildLegacyFile({ isAudioFile: false }))).toBeNull()
  })

  it('isSession の項目は除外する（sessionList との重複防止）', () => {
    // getFileList は sessions/<id> を 音声+transcript のペア扱いで返すことがある
    expect(
      listItemFromLegacyFile(
        buildLegacyFile({
          filename: '20261123_103000_mock',
          filepath: 'sessions/20261123_103000_mock',
          isSession: true,
          sessionId: '20261123_103000_mock'
        })
      )
    ).toBeNull()
  })

  it('MockElectronAPI の getFileList でも isSession が混ざる', async () => {
    const { createMockElectronAPI } = await import(
      '../../src/renderer/shared/utils/MockElectronAPI'
    )
    const files = await createMockElectronAPI().getFileList('/mock')
    // 再現条件: mock に isSession 項目が入っていること
    expect(files.some((f) => f.isSession)).toBe(true)
    const items = files
      .map(listItemFromLegacyFile)
      .filter((i): i is ConversationListItem => i !== null)
    // isSession が弾かれ、ペアファイルのみ残る
    expect(items).toHaveLength(2)
    expect(items.every((i) => i.kind === 'legacy')).toBe(true)
  })
})

describe('filterConversationItems', () => {
  const items: ConversationListItem[] = [
    {
      kind: 'session',
      key: 's1',
      title: '定例ミーティング',
      fileName: '20261123-140000-ab12',
      startedAt: 1,
      durationSeconds: null,
      status: null
    },
    {
      kind: 'legacy',
      key: 'report.mp3',
      title: 'report_2026',
      fileName: 'report_2026.mp3',
      startedAt: 2,
      durationSeconds: null,
      status: null
    }
  ]

  it('タイトル・ファイル名の部分一致（大小無視・空クエリは全件）', () => {
    expect(filterConversationItems(items, 'ミーティング')).toHaveLength(1)
    expect(filterConversationItems(items, 'REPORT_2026.MP3')).toHaveLength(1)
    expect(filterConversationItems(items, '  ')).toHaveLength(2)
    expect(filterConversationItems(items, '存在しない')).toHaveLength(0)
  })
})

describe('groupConversationItemsByDay', () => {
  const now = new Date('2026-11-23T15:00:00')
  const at = (iso: string): ConversationListItem => ({
    kind: 'session',
    key: iso,
    title: iso,
    fileName: iso,
    startedAt: Date.parse(iso),
    durationSeconds: null,
    status: null
  })

  it('今日 / 昨日 / M/D に分け、各グループは新しい順', () => {
    const groups = groupConversationItemsByDay(
      [
        at('2026-11-23T14:00:00'),
        at('2026-11-22T16:00:00'),
        at('2026-11-23T10:00:00'),
        at('2026-11-17T13:00:00')
      ],
      now
    )
    expect(groups.map((g) => g.label)).toEqual(['今日', '昨日', '11/17'])
    expect(groups[0].items.map((i) => i.key)).toEqual([
      '2026-11-23T14:00:00',
      '2026-11-23T10:00:00'
    ])
  })

  it('年が違う同月同日は別グループになり、今年以外は年付きラベル', () => {
    const groups = groupConversationItemsByDay(
      [
        at('2026-10-01T10:00:00'),
        at('2025-10-01T10:00:00'),
        at('2025-10-01T15:00:00'),
        at('2024-11-23T10:00:00')
      ],
      now // 2026-11-23
    )
    expect(groups.map((g) => g.label)).toEqual(['10/1', '2025/10/1', '2024/11/23'])
    // 2025/10/1 の2件は同じグループにまとまる
    expect(groups[1].items.map((i) => i.key)).toEqual([
      '2025-10-01T15:00:00',
      '2025-10-01T10:00:00'
    ])
  })
})

describe('formatDurationClock', () => {
  it('mm:ss、1時間超は h:mm:ss', () => {
    expect(formatDurationClock(1120)).toBe('18:40')
    expect(formatDurationClock(45)).toBe('0:45')
    expect(formatDurationClock(4360)).toBe('1:12:40')
  })
})
