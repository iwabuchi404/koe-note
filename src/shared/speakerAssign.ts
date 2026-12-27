/**
 * speakerAssign - 話者分離結果の会話行への割り当て（表示時に計算）
 *
 * 話者は transcript には永続化せず、表示時に diarization の区間と
 * 行の時間重なりから計算する（doc/speaker-diarization-plan.md §3.6）。
 * ASR をやり直しても話者分離をやり直しても、組み合わせは常に最新になる。
 *
 * 純粋関数のみ（fs・Electron に触れない）。
 */

import type { ConversationLine } from './conversation'
import type { SessionMeta, SessionSource } from './session'
import type { DiarizationSegment } from './diarization'

/** 1 ソース分の話者分離結果（表示用に読み込んだもの） */
export interface SpeakerTrack {
  sourceId: string
  diarizationId: string
  segments: DiarizationSegment[]
  speakerCount: number
}

/** 行の [start, end) と区間の重なり時間（秒。重ならなければ 0） */
function overlapSeconds(line: ConversationLine, segment: DiarizationSegment): number {
  return Math.max(0, Math.min(line.end, segment.end) - Math.max(line.start, segment.start))
}

/**
 * 話者キーを作る（例: 'desktop#dia-001#1'）
 *
 * diarizationId を含むため、再解析で番号が変わったとき
 * 古いキーの名前が誤って付くことはない。
 */
export function speakerKeyOf(sourceId: string, diarizationId: string, speaker: number): string {
  return `${sourceId}#${diarizationId}#${speaker}`
}

/** 話者キーから diarizationId と speaker 番号を取り出す（名前の保存用） */
export function parseSpeakerKey(key: string): { diarizationId: string; speaker: number } | null {
  const match = key.match(/^(.+)#(dia-\d+)#(\d+)$/)
  if (!match) return null
  return { diarizationId: match[2], speaker: Number(match[3]) }
}

/**
 * 会話行に話者キーと表示名を付ける
 *
 * - 行と同じ sourceId のトラックの区間のうち、行の [start, end) と
 *   重なる時間が最長の speaker を採用。同じ長さなら番号の小さい方
 * - 重なりが 0 の行、トラックがないソースの行は従来のまま（speakerKey なし）
 * - 話者 1 人のトラックは既定名を付けない（従来どおりのラベルにフォールバック）
 * - 既定名は desktop = 「相手 n」、それ以外 = 「話者 n」
 * - speakerNames[diarizationId][speaker] があればそれを優先
 */
export function applySpeakers(
  lines: ConversationLine[],
  tracks: SpeakerTrack[],
  sources: SessionSource[],
  speakerNames: SessionMeta['speakerNames']
): ConversationLine[] {
  if (tracks.length === 0) {
    return lines
  }
  const trackBySource = new Map(tracks.map((t) => [t.sourceId, t]))
  const kindById = new Map(sources.map((s) => [s.id, s.kind]))

  return lines.map((line) => {
    const track = trackBySource.get(line.sourceId)
    if (!track) {
      return line
    }

    // 最長の重なりを持つ speaker を選ぶ（同長は番号の小さい方）
    let bestSpeaker: number | null = null
    let bestOverlap = 0
    for (const segment of track.segments) {
      const overlap = overlapSeconds(line, segment)
      if (overlap <= 0) {
        continue
      }
      if (
        bestSpeaker === null ||
        overlap > bestOverlap ||
        (overlap === bestOverlap && segment.speaker < bestSpeaker)
      ) {
        bestOverlap = overlap
        bestSpeaker = segment.speaker
      }
    }
    if (bestSpeaker === null || bestOverlap <= 0) {
      return line
    }

    const speakerKey = speakerKeyOf(line.sourceId, track.diarizationId, bestSpeaker)
    const customName = speakerNames?.[track.diarizationId]?.[String(bestSpeaker)]
    const speakerName =
      customName ?? defaultSpeakerName(track, kindById.get(line.sourceId), bestSpeaker)

    return {
      ...line,
      speakerKey,
      ...(speakerName ? { speakerName } : {})
    }
  })
}

/**
 * 既定の表示名
 *
 * 話者 1 人のトラックは名前を付けない（undefined = 従来ラベルにフォールバック）。
 * desktop は「相手 n」、それ以外は「話者 n」。
 */
function defaultSpeakerName(
  track: SpeakerTrack,
  kind: string | undefined,
  speaker: number
): string | undefined {
  if (track.speakerCount <= 1) {
    return undefined
  }
  if (kind === 'desktop') {
    return `相手 ${speaker + 1}`
  }
  return `話者 ${speaker + 1}`
}
