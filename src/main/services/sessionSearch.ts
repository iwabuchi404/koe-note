/**
 * 左ペイン全文検索（MT-2）。
 *
 * workspaceRoot 直下の sessions/<id>/session.json（タイトル・メモ）と
 * transcripts/<id>.json（本文）、旧形式 *.trans.txt を走査して
 * マッチ箇所とスニペットを返す。1ファイルずつ失敗を許容し、
 * 壊れたファイルがあっても検索全体は落とさない。
 */
import * as fs from 'fs'
import * as path from 'path'
import {
  findSegmentHits,
  makeSnippet,
  type ConversationSearchHit,
  type ConversationSearchResult
} from '../../shared/conversationSearch'
import { parseSession, type Session } from '../../shared/session'
import { resolveContextPacks } from '../../shared/contextBlocks'
import { parseTranscript } from '../../shared/transcript'
import type { TranscriptionFile } from '../../shared/types'

function readText(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, 'utf8')
  } catch {
    return null
  }
}

function searchSessionDir(sessionDir: string, sessionId: string, query: string): ConversationSearchResult | null {
  const text = readText(path.join(sessionDir, 'session.json'))
  if (text === null) return null
  let session: Session
  try {
    session = parseSession(text)
  } catch {
    return null
  }

  const hits: ConversationSearchHit[] = []
  const title = session.meta?.title
  if (title) {
    const snippet = makeSnippet(title, query)
    if (snippet) hits.push({ where: 'title', snippet })
  }
  const memo = session.meta?.memo
  if (memo) {
    const snippet = makeSnippet(memo, query)
    if (snippet) hits.push({ where: 'memo', snippet })
  }

  // コンテキストノート（右ペイン）のメモ本文・引用補足も検索対象にする
  // memo ヒットとして扱い、旧 meta.memo との重複ヒットは抑制する
  const seenMemoTexts = new Set<string>(memo ? [memo] : [])
  for (const pack of resolveContextPacks(session.meta)) {
    for (const block of pack.blocks) {
      const texts: string[] = []
      if (block.type === 'memo') {
        texts.push(block.text)
      } else {
        if (block.note) texts.push(block.note)
        if (block.fallbackText) texts.push(block.fallbackText)
      }
      for (const text of texts) {
        if (seenMemoTexts.has(text)) continue
        const snippet = makeSnippet(text, query)
        if (snippet) {
          hits.push({ where: 'memo', snippet })
          seenMemoTexts.add(text)
        }
      }
    }
  }

  for (const ref of session.transcripts) {
    const transcriptText = readText(path.join(sessionDir, ref.file))
    if (transcriptText === null) continue
    try {
      const transcript = parseTranscript(transcriptText)
      hits.push(...findSegmentHits(query, transcript.segments, ref.id, ref.sourceId))
    } catch {
      continue
    }
  }

  return hits.length > 0 ? { kind: 'session', key: sessionId, hits } : null
}

function searchLegacyTranscript(filePath: string, query: string): ConversationSearchResult | null {
  const text = readText(filePath)
  if (text === null) return null
  let file: TranscriptionFile
  try {
    file = JSON.parse(text) as TranscriptionFile
  } catch {
    return null
  }
  if (!Array.isArray(file.segments) || !file.metadata?.audioFile) return null
  const hits = findSegmentHits(query, file.segments)
  if (hits.length === 0) return null
  return { kind: 'legacy', key: path.basename(file.metadata.audioFile), hits }
}

/** ワークスペース全体を検索する（title/memo/本文横断・大小無視の部分一致） */
export function searchWorkspace(workspaceDir: string, sessionsDir: string, query: string): ConversationSearchResult[] {
  const q = query.trim()
  if (q.length === 0) return []
  const results: ConversationSearchResult[] = []

  if (fs.existsSync(sessionsDir)) {
    for (const name of fs.readdirSync(sessionsDir)) {
      const dir = path.join(sessionsDir, name)
      try {
        if (!fs.statSync(dir).isDirectory()) continue
      } catch {
        continue
      }
      const result = searchSessionDir(dir, name, q)
      if (result) results.push(result)
    }
  }

  if (fs.existsSync(workspaceDir)) {
    for (const name of fs.readdirSync(workspaceDir)) {
      if (!name.endsWith('.trans.txt')) continue
      const result = searchLegacyTranscript(path.join(workspaceDir, name), q)
      if (result) results.push(result)
    }
  }

  return results
}
