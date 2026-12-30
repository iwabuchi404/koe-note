/**
 * sessions:* — v2 録音セッションの永続化
 *
 * すべて sessions/ ルート（workspaceRoot()/sessions）配下に限定。
 * fs 操作は services/sessionStore.ts に集約（テスト可能）。
 */
import type { CreateSessionParams, Session } from '@shared/session'
import { SESSIONS_DIR } from '@shared/session'
import type { TranscriptResult } from '@shared/transcript'
import type { DiarizationResult } from '@shared/diarization'
import type { SessionAppendChunkRequest, SessionUpdateRequest } from '@shared/ipcContract'
import { resolveWithinRoot } from '../core/paths'
import { toAppError } from '../core/errors'
import { workspaceRoot } from '../services/workspace'
import { writeLog } from '../services/appLog'
import {
  appendSessionChunk,
  createSessionOnDisk,
  deleteSession,
  exportSessionAudio,
  listSessions,
  loadSession,
  loadSessionDiarization,
  loadSessionTranscript,
  saveSessionTranscript,
  updateSession
} from '../services/sessionStore'
import { handle } from './handle'
import {
  isRecordingSessionSources,
  isSessionProtected,
  protectSession,
  releaseSession
} from '../services/activeSessions'
import { searchWorkspace } from '../services/sessionSearch'
import type { ConversationSearchResult } from '@shared/conversationSearch'

/** セッションルートを解決する（workspaceRoot 配下に固定） */
function sessionsRoot(): string {
  return resolveWithinRoot(workspaceRoot(), SESSIONS_DIR)
}

export function registerSessionsIpc(): void {
  // セッション作成（ディレクトリ + session.json）
  handle('sessions:create', async (event, meta: CreateSessionParams): Promise<{ id: string }> => {
    try {
      const session = createSessionOnDisk(sessionsRoot(), meta)
      // 録音系音源のセッションは確定が完了するまで削除から保護する（1b-2）。
      // インポート（imported のみ）は即時確定済みの扱いなので対象外
      if (isRecordingSessionSources(session.sources)) {
        protectSession(session.id)
      }
      writeLog(`セッション作成: ${session.id}`)
      return { id: session.id }
    } catch (error) {
      throw toAppError(error, 'セッションの作成に失敗しました')
    }
  })

  // チャンク保存（chunk ファイル → session.json 更新）
  handle(
    'sessions:appendChunk',
    async (event, req: SessionAppendChunkRequest): Promise<{ file: string }> => {
      try {
        const result = appendSessionChunk(sessionsRoot(), req)
        writeLog(
          `チャンク保存: ${req.sessionId}/${req.sourceId} -> ${result.file} (${req.data.length} bytes)`
        )
        return { file: result.file }
      } catch (error) {
        throw toAppError(error, 'チャンクの保存に失敗しました')
      }
    }
  )

  // 録音状態・transcript 参照の更新
  handle(
    'sessions:update',
    async (event, sessionId: string, patch: SessionUpdateRequest): Promise<void> => {
      try {
        updateSession(sessionsRoot(), sessionId, patch)
        // 確定（completed）または中断（interrupted）として書き込まれたら
        // そのセッションの使用は終わっているため保護を解除する（1b-2）
        if (patch.state === 'completed' || patch.state === 'interrupted') {
          releaseSession(sessionId)
        }
      } catch (error) {
        throw toAppError(error, 'セッションの更新に失敗しました')
      }
    }
  )

  // 文字起こし結果の保存（transcripts/<id>.json + 参照 upsert）
  handle(
    'sessions:saveTranscript',
    async (event, sessionId: string, transcript: TranscriptResult): Promise<void> => {
      try {
        saveSessionTranscript(sessionsRoot(), sessionId, transcript)
        writeLog(`transcript 保存: ${sessionId}/${transcript.id}`)
      } catch (error) {
        throw toAppError(error, 'transcript の保存に失敗しました')
      }
    }
  )

  // セッション一覧（新しい順）
  handle('sessions:list', async (): Promise<Session[]> => {
    try {
      return listSessions(sessionsRoot())
    } catch (error) {
      throw toAppError(error, 'セッション一覧の取得に失敗しました')
    }
  })

  // 全文検索（タイトル・メモ・本文横断）
  handle('sessions:search', async (event, query: string): Promise<ConversationSearchResult[]> => {
    try {
      if (typeof query !== 'string') return []
      return searchWorkspace(workspaceRoot(), sessionsRoot(), query)
    } catch (error) {
      throw toAppError(error, '会話の検索に失敗しました')
    }
  })

  // セッション読み込み
  handle('sessions:load', async (event, sessionId: string): Promise<Session> => {
    try {
      return loadSession(sessionsRoot(), sessionId)
    } catch (error) {
      throw toAppError(error, 'セッションの読み込みに失敗しました')
    }
  })

  // 文字起こし結果の読み込み
  handle(
    'sessions:loadTranscript',
    async (event, sessionId: string, transcriptId: string): Promise<TranscriptResult> => {
      try {
        return loadSessionTranscript(sessionsRoot(), sessionId, transcriptId)
      } catch (error) {
        throw toAppError(error, 'transcript の読み込みに失敗しました')
      }
    }
  )

  // 話者分離結果の読み込み
  handle(
    'sessions:loadDiarization',
    async (event, sessionId: string, diarizationId: string): Promise<DiarizationResult> => {
      try {
        return loadSessionDiarization(sessionsRoot(), sessionId, diarizationId)
      } catch (error) {
        throw toAppError(error, '話者分離結果の読み込みに失敗しました')
      }
    }
  )

  // セッション削除（sessions/<id>/ ごと）
  handle('sessions:delete', async (event, sessionId: string): Promise<void> => {
    try {
      // 使用中のセッションは UI の無効化だけでなく IPC でも拒否する（1b-2: A2）。
      // 無関係な過去セッションの削除は妨げない
      if (isSessionProtected(sessionId)) {
        throw new Error(
          'このセッションは録音または保存の処理中です。保存が完了してから削除してください'
        )
      }
      deleteSession(sessionsRoot(), sessionId)
      writeLog(`セッション削除: ${sessionId}`)
    } catch (error) {
      throw toAppError(error, 'セッションの削除に失敗しました')
    }
  })

  // セッション音声の書き出し（F3: チャンク → 単一ファイル再構成）
  // destPath はユーザーが保存ダイアログで選んだ絶対パス（workspace 外を許可）
  handle(
    'sessions:exportAudio',
    async (event, sessionId: string, sourceId: string | undefined, destPath: string): Promise<number> => {
      try {
        if (typeof destPath !== 'string' || destPath.trim().length === 0) {
          throw new Error('保存先パスが指定されていません')
        }
        const bytes = exportSessionAudio(
          resolveWithinRoot(sessionsRoot(), sessionId),
          destPath,
          sourceId
        )
        writeLog(`セッション音声書き出し: ${sessionId}${sourceId ? `/${sourceId}` : ''} -> ${destPath} (${bytes} bytes)`)
        return bytes
      } catch (error) {
        throw toAppError(error, 'セッション音声の書き出しに失敗しました')
      }
    }
  )
}
