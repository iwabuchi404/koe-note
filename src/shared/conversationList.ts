/**
 * conversationList - 左ペイン会話一覧の表示モデルと純粋関数
 *
 * v2 セッションと旧形式ファイル（音声＋.trans.txt のペア）を
 * 同じ見た目の行に正規化し、日付グループ化・検索を行う。
 * 純粋関数のみ（fs・Electron に触れない）。
 */

import type { Session } from './session'
import type { AudioFile } from './types'

/** 一覧行の状態表示（doc/ui-renewal-plan.md §1.3） */
export type ConversationStatus = 'recording' | 'interrupted' | 'transcribing'

/** 一覧の1行（session と legacy を同じ形に揃えたビューモデル） */
export interface ConversationListItem {
  kind: 'session' | 'legacy'
  /** 選択キー: セッションは session.id、旧形式は音声ファイル名 */
  key: string
  /** 表示タイトル（セッションは meta.title、未設定なら日時から生成） */
  title: string
  /** 検索対象のファイル名（セッションは id） */
  fileName: string
  /** グループ化・ソートの基準時刻（epoch ms） */
  startedAt: number
  /** 長さ（秒）。不明は null */
  durationSeconds: number | null
  /** 状態表示。null = 通常 */
  status: ConversationStatus | null
  /** 旧形式のみ: 音声ファイルの相対パス（再生用） */
  filePath?: string
  /** 旧形式のみ: 文字起こしファイルの相対パス（本文読込用） */
  transcriptionPath?: string
}

const pad2 = (n: number): string => String(n).padStart(2, '0')

/** タイトル未設定のセッション用の生成タイトル（開始日時から作る） */
export function defaultConversationTitle(startedAt: number): string {
  const d = new Date(startedAt)
  return `${d.getMonth() + 1}/${d.getDate()} ${pad2(d.getHours())}:${pad2(d.getMinutes())} の会話`
}

/** セッション → 一覧行 */
export function listItemFromSession(session: Session): ConversationListItem {
  const startedAt =
    Date.parse(session.recording.startedAt) || Date.parse(session.createdAt) || 0
  const title = session.meta?.title?.trim()
  let status: ConversationStatus | null = null
  if (session.state === 'recording') {
    status = 'recording'
  } else if (session.state === 'interrupted') {
    status = 'interrupted'
  } else if (
    session.state === 'finalizing' ||
    session.transcripts.some((t) => t.status === 'running')
  ) {
    status = 'transcribing'
  }
  return {
    kind: 'session',
    key: session.id,
    title: title && title.length > 0 ? title : defaultConversationTitle(startedAt),
    fileName: session.id,
    startedAt,
    durationSeconds: session.recording.durationSeconds > 0 ? session.recording.durationSeconds : null,
    status
  }
}

/**
 * 旧形式ファイル → 一覧行
 *
 * 一覧に出すのは「音声＋文字起こし」のペアのみ（旧 UI と同じ対象範囲）。
 * ペアでない音声・孤立テキストは null を返して対象外にする。
 */
export function listItemFromLegacyFile(file: AudioFile): ConversationListItem | null {
  // isSession: getFileList は sessions/ の項目も返すが、
  // セッションは sessionList 側で1件ずつ出すため重複を防ぐ
  if (file.isSession || !file.isAudioFile || !file.isPairedFile || !file.hasTranscriptionFile) {
    return null
  }
  const name = file.filename.replace(/\.[^.]+$/, '')
  const created = new Date(file.createdAt)
  return {
    kind: 'legacy',
    key: file.filename,
    title: name,
    fileName: file.filename,
    startedAt: Number.isNaN(created.getTime()) ? 0 : created.getTime(),
    durationSeconds: file.duration && file.duration > 0 ? file.duration : null,
    status: null,
    filePath: file.filepath,
    transcriptionPath: file.transcriptionPath
  }
}

/** 検索: タイトル・ファイル名の部分一致（大小文字区別なし） */
export function filterConversationItems(
  items: ConversationListItem[],
  query: string
): ConversationListItem[] {
  const q = query.trim().toLowerCase()
  if (!q) return items
  return items.filter(
    (item) =>
      item.title.toLowerCase().includes(q) || item.fileName.toLowerCase().includes(q)
  )
}

export interface ConversationDayGroup {
  label: string
  items: ConversationListItem[]
}

const dayKey = (d: Date): string => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`

/** 日付グループ化（今日 / 昨日 / M/D ※今年以外は Y/M/D、各グループ内は新しい順） */
export function groupConversationItemsByDay(
  items: ConversationListItem[],
  now: Date = new Date()
): ConversationDayGroup[] {
  const sorted = [...items].sort((a, b) => b.startedAt - a.startedAt)
  const todayKey = dayKey(now)
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  const yesterdayKey = dayKey(yesterday)
  const thisYear = now.getFullYear()

  // ラベルではなく日付キーで分ける（年違いの同月同日を別グループにする）
  const groups: ConversationDayGroup[] = []
  const byKey = new Map<string, ConversationDayGroup>()
  for (const item of sorted) {
    const d = new Date(item.startedAt)
    const key = dayKey(d)
    const label =
      key === todayKey
        ? '今日'
        : key === yesterdayKey
          ? '昨日'
          : d.getFullYear() === thisYear
            ? `${d.getMonth() + 1}/${d.getDate()}`
            : `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`
    let group = byKey.get(key)
    if (!group) {
      group = { label, items: [] }
      byKey.set(key, group)
      groups.push(group)
    }
    group.items.push(item)
  }
  return groups
}

/** 長さの表示（mm:ss、1時間超は h:mm:ss） */
export function formatDurationClock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return h > 0 ? `${h}:${pad2(m)}:${pad2(s)}` : `${m}:${pad2(s)}`
}
