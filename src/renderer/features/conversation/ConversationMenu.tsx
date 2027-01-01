import React, { useCallback, useEffect, useRef, useState } from 'react'
import type { TranscriptionJob } from '@shared/transcriptionJob'
import {
  listInstalledSpeechCppModels,
  isSpeechCppModelFetched,
  TRANSCRIPTION_ENGINES
} from '@shared/speechCpp'
import { presentChunkNumbers } from '@shared/session'
import { DEFAULT_DIARIZATION_MODEL, diarizationTargetSourceIds } from '@shared/diarization'
import type { SessionTranscriptRef } from '@shared/session'
import { missingLiveChunkNumbers } from '@shared/transcript'
import { SOURCE_KIND_LABELS } from '@shared/conversation'
import { formatConversationLine } from '@shared/prompts'
import { enqueueSessionFill, enqueueSessionTranscription } from '@renderer/features/transcription/services/PostTranscriptionClient'
import { useSettings } from '@renderer/features/settings/SettingsContext'
import { useWorkspace } from '@renderer/features/workspace/WorkspaceContext'
import PortalMenu from '@renderer/shared/PortalMenu'
import { IconEllipsis } from '@renderer/shared/icons'
import { useActiveConversation } from './ActiveConversationContext'
import { useRecordingContext } from '@renderer/features/recording/RecordingContext'
import type { ConversationData } from './useConversationData'

type Panel = 'menu' | 'retranscribe' | 'export' | 'confirm-delete' | 'diarize-download'

const TERMINAL: ReadonlySet<TranscriptionJob['status']> = new Set([
  'completed',
  'failed',
  'cancelled'
])

/**
 * 「⋯」メニュー（会話後のみ）
 * transcript 切替 / 再文字起こし / 欠け補完 / 音声書き出し / 全文コピー / 削除
 */
const ConversationMenu: React.FC<{ data: ConversationData }> = ({ data }) => {
  const { selection, select, refreshConversations } = useWorkspace()
  // 使用中セッションは削除できない（1b-2。main 側でも拒否される）
  const { protectedSessionId } = useRecordingContext()
  const isProtectedSession =
    selection?.kind === 'session' && selection.sessionId === protectedSessionId
  const { loadingMessage, showToast, selectTranscript } = useActiveConversation()
  const { settings } = useSettings()
  const [open, setOpen] = useState(false)
  const [panel, setPanel] = useState<Panel>('menu')
  const [jobStatus, setJobStatus] = useState<string | null>(null)
  const engine = TRANSCRIPTION_ENGINES.SPEECH_CPP
  const [speechCppModel, setSpeechCppModel] = useState<string>(
    settings.transcription.speechCppModel
  )
  const [speechCppModelOptions, setSpeechCppModelOptions] = useState<Array<{ id: string; label: string }>>([])
  const [retranscribeSource, setRetranscribeSource] = useState<string>('all')
  const [exportSourceId, setExportSourceId] = useState('')
  // 話者分離: セッション内ジョブの実行状況とモデル DL 進捗
  const [asrJobActive, setAsrJobActive] = useState(false)
  const [diarizeJobActive, setDiarizeJobActive] = useState(false)
  const [diarizeProgress, setDiarizeProgress] = useState<number | null>(null)
  const [diarizeModelSize, setDiarizeModelSize] = useState<number>(0)
  const btnRef = useRef<HTMLButtonElement>(null)
  // ダウンロードのキャンセルは失敗ではないのでトーストを出さない
  const diarizeCancelledRef = useRef(false)

  const session = data.session
  const sources = session?.sources.filter((s) => s.enabled) ?? []
  const transcriptRefs = session?.transcripts ?? []

  // 再文字起こしパネルを開いたらインストール済みの speech.cpp モデルを取得
  useEffect(() => {
    if (panel !== 'retranscribe') return
    let cancelled = false
    void window.electronAPI.speechCppListModels()
      .then((models) => {
        if (cancelled) return
        const options = listInstalledSpeechCppModels(models)
        setSpeechCppModelOptions(options)
        setSpeechCppModel((cur) =>
          cur && options.some((option) => option.id === cur) ? cur : options[0]?.id ?? cur
        )
      })
      .catch(() => {
        if (!cancelled) setSpeechCppModelOptions([])
      })
    return () => {
      cancelled = true
    }
  }, [panel])

  // メニューを開いている間、このセッションのジョブ実行状況を追跡する
  // （話者分離・再文字起こしの disabled 判定と進行中表示に使う）
  useEffect(() => {
    if (!open || !session) return
    const refresh = (): void => {
      void window.electronAPI.transcriptionListJobs()
        .then((jobs) => {
          const mine = jobs.filter((job) => {
            const target = job.target
            const sessionId =
              target.type === 'session' || target.type === 'session-fill' || target.type === 'diarize'
                ? target.sessionId
                : null
            return sessionId === session.id && !TERMINAL.has(job.status)
          })
          setAsrJobActive(mine.some((job) => job.target.type !== 'diarize'))
          setDiarizeJobActive(mine.some((job) => job.target.type === 'diarize'))
        })
        .catch(() => {})
    }
    refresh()
    return window.electronAPI.onTranscriptionJobUpdate(refresh)
  }, [open, session])

  // 話者分離モデルのダウンロード進捗を購読する
  useEffect(() => {
    return window.electronAPI.onSpeechCppPullProgress((progress) => {
      if (progress.model !== DEFAULT_DIARIZATION_MODEL) return
      setDiarizeProgress((cur) => (cur === null ? cur : progress.percent >= 0 ? progress.percent : cur))
    })
  }, [])

  // 外クリック・Escape・スクロールでのクローズは PortalMenu 側が担う
  const closeMenu = (): void => {
    setOpen(false)
    setPanel('menu')
  }

  // 欠けチャンクを持つ live transcript（先頭1件）
  const fillTarget = (() => {
    if (!session) return null
    for (const t of data.loadedTranscripts) {
      if (t.mode !== 'live' || t.status !== 'completed') continue
      const source = session.sources.find((s) => s.id === t.sourceId)
      if (!source) continue
      const missing = missingLiveChunkNumbers(
        presentChunkNumbers(source.audio.chunks),
        t.segments
      )
      if (missing.length > 0) {
        return { transcriptId: t.id, sourceId: t.sourceId, count: missing.length }
      }
    }
    return null
  })()

  // ジョブ完了を待って会話を読み直す
  const watchJob = useCallback(
    (job: TranscriptionJob, done: (j: TranscriptionJob) => void, label: string) => {
      const unsubscribe = window.electronAPI.onTranscriptionJobUpdate((updated) => {
        if (updated.id !== job.id) return
        setJobStatus(updated.status)
        if (!TERMINAL.has(updated.status)) return
        unsubscribe()
        setJobStatus(null)
        if (updated.status === 'completed') {
          done(updated)
        } else {
          showToast(`${label}${updated.status === 'cancelled' ? 'がキャンセル' : 'に失敗'}しました`)
        }
      })
    },
    [showToast]
  )

  const handleRetranscribe = async (): Promise<void> => {
    if (!session) return
    // 'all' は有効な全ソース、個別指定はそのソースのみ
    const targets =
      retranscribeSource === 'all'
        ? sources.map((s) => s.id)
        : [retranscribeSource]
    if (targets.length === 0) {
      showToast('文字起こし対象の音声ソースがありません')
      return
    }
    setPanel('menu')
    setOpen(false)
    const modelParam = speechCppModel
    try {
      setJobStatus('queued')
      // 複数ソースは順にジョブ投入する
      const jobs: TranscriptionJob[] = []
      for (const sourceId of targets) {
        jobs.push(
          await enqueueSessionTranscription(session.id, sourceId, 'ja', modelParam, engine)
        )
      }
      setJobStatus(jobs[jobs.length - 1]?.status ?? 'queued')
      // 完了時のリロード・一覧更新は useConversationData のジョブ購読が行う。
      // ここでは新 transcript への切替と通知だけを担う。
      // 単一ソースは新 transcript を表示、複数は「すべて」（ソース別代表）に戻す
      let remaining = jobs.length
      let firstTranscriptId: string | undefined
      jobs.forEach((job) =>
        watchJob(
          job,
          (updated) => {
            firstTranscriptId ??= updated.transcriptId
            remaining -= 1
            if (remaining > 0) return
            if (jobs.length === 1 && firstTranscriptId) {
              selectTranscript(firstTranscriptId)
            } else {
              selectTranscript(null)
            }
            showToast('再文字起こしが完了しました')
          },
          '再文字起こし'
        )
      )
    } catch (e) {
      setJobStatus(null)
      showToast(e instanceof Error ? e.message : '再文字起こしの開始に失敗しました')
    }
  }

  const handleFill = async (): Promise<void> => {
    if (!session || !fillTarget) return
    setOpen(false)
    setPanel('menu')
    try {
      setJobStatus('queued')
      const job = await enqueueSessionFill(
        session.id,
        fillTarget.sourceId,
        fillTarget.transcriptId,
        'ja',
        speechCppModel,
        engine
      )
      setJobStatus(job.status)
      watchJob(
        job,
        () => {
          showToast('欠けの補完が完了しました')
        },
        '欠けの補完'
      )
    } catch (e) {
      setJobStatus(null)
      showToast(e instanceof Error ? e.message : '補完の開始に失敗しました')
    }
  }

  // 話者分離の対象ソース（audio がある有効ソース）
  const diarizeTargetIds = session ? diarizationTargetSourceIds(session.sources) : []
  // 全対象ソースに completed の diarization があるなら「分け直す」
  const diarizeAllDone =
    diarizeTargetIds.length > 0 &&
    diarizeTargetIds.every((sourceId) =>
      (session?.diarizations ?? []).some((ref) => ref.sourceId === sourceId && ref.status === 'completed')
    )

  // 話者分離ジョブを対象ソース分だけ投入し、完了を通知する
  const startDiarize = async (): Promise<void> => {
    if (!session || diarizeTargetIds.length === 0) return
    setPanel('menu')
    setOpen(false)
    try {
      const jobs: TranscriptionJob[] = []
      for (const sourceId of diarizeTargetIds) {
        jobs.push(
          await window.electronAPI.transcriptionEnqueueJob({
            target: { type: 'diarize', sessionId: session.id, sourceId },
            language: 'ja',
            model: DEFAULT_DIARIZATION_MODEL
          })
        )
      }
      setDiarizeJobActive(true)
      // 表示への反映は useConversationData のジョブ購読が行う。ここでは通知だけを担う
      let remaining = jobs.length
      jobs.forEach((job) =>
        watchJob(
          job,
          () => {
            remaining -= 1
            if (remaining === 0) showToast('話者分離が完了しました')
          },
          '話者分離'
        )
      )
    } catch (e) {
      showToast(e instanceof Error ? e.message : '話者分離の開始に失敗しました')
    }
  }

  // 「話者を分ける」クリック: モデル未取得ならダウンロードパネル、取得済みなら即実行
  const handleDiarizeClick = async (): Promise<void> => {
    try {
      const models = await window.electronAPI.speechCppListModels(['diarization'])
      const model = models.find((m) => m.name === DEFAULT_DIARIZATION_MODEL)
      setDiarizeModelSize(model?.sizeBytes ?? 0)
      if (isSpeechCppModelFetched(models, DEFAULT_DIARIZATION_MODEL)) {
        await startDiarize()
      } else {
        setPanel('diarize-download')
      }
    } catch (e) {
      showToast(e instanceof Error ? e.message : '話者分離モデルの確認に失敗しました')
    }
  }

  // モデルをダウンロードしてから話者分離を実行する
  const handleDiarizeDownload = async (): Promise<void> => {
    setDiarizeProgress(0)
    try {
      await window.electronAPI.speechCppPullModel(DEFAULT_DIARIZATION_MODEL)
      setDiarizeProgress(null)
      await startDiarize()
    } catch (e) {
      setDiarizeProgress(null)
      if (diarizeCancelledRef.current) {
        diarizeCancelledRef.current = false
      } else {
        showToast(e instanceof Error ? e.message : 'モデルのダウンロードに失敗しました')
      }
    }
  }

  const handleExport = async (): Promise<void> => {
    if (!session || !exportSourceId) return
    const source = session.sources.find((s) => s.id === exportSourceId)
    const format = source?.audio.format ?? 'mp3'
    const suffix = sources.length > 1 ? `-${exportSourceId}` : ''
    setOpen(false)
    setPanel('menu')
    try {
      const picked = await window.electronAPI.saveFileDialog(`${session.id}${suffix}.${format}`, [
        { name: '音声ファイル', extensions: [format] },
        { name: 'すべてのファイル', extensions: ['*'] }
      ])
      if (!picked) return
      const bytes = await window.electronAPI.sessionExportAudio(session.id, exportSourceId, picked.path)
      showToast(`${(bytes / 1024).toFixed(0)}KB を書き出しました`)
    } catch (e) {
      showToast(e instanceof Error ? e.message : '音声の書き出しに失敗しました')
    }
  }

  const handleCopyText = (): void => {
    const text = data.lines
      .map((l) => formatConversationLine(l, data.startedAt))
      .join('\n')
    setOpen(false)
    setPanel('menu')
    void navigator.clipboard
      .writeText(text)
      .then(() => showToast('全文をコピーしました'))
      .catch(() => showToast('コピーできませんでした'))
  }

  const handleDelete = async (): Promise<void> => {
    if (isProtectedSession) {
      setPanel('menu')
      showToast('録音または保存の処理中のため削除できません')
      return
    }
    setOpen(false)
    setPanel('menu')
    try {
      if (selection?.kind === 'session') {
        await window.electronAPI.sessionDelete(selection.sessionId)
      } else if (selection?.kind === 'legacy') {
        await window.electronAPI.deleteFile(selection.filePath)
        await window.electronAPI.deleteFile(selection.transcriptionPath)
      }
      select(null)
      refreshConversations()
      showToast('会話を削除しました')
    } catch (e) {
      showToast(e instanceof Error ? e.message : '削除に失敗しました')
    }
  }

  // 「ライブ / マイク / small」のように音源を区別できるラベルにする
  const transcriptLabel = (ref: SessionTranscriptRef): string => {
    const source = session?.sources.find((s) => s.id === ref.sourceId)
    const sourceLabel = source ? (SOURCE_KIND_LABELS[source.kind] ?? source.kind) : null
    return [
      ref.mode === 'live' ? 'ライブ' : '後処理',
      ...(sourceLabel ? [sourceLabel] : []),
      ref.model,
      ...(ref.status !== 'completed' ? [ref.status] : [])
    ].join(' / ')
  }

  return (
    <div className="ovf">
      <button
        ref={btnRef}
        className="ovfbtn"
        data-testid="conversation-menu"
        aria-label="メニュー"
        aria-expanded={open}
        onClick={() => {
          setOpen((v) => !v)
          setPanel('menu')
        }}
      >
        <IconEllipsis size={16} />
      </button>
      {open && !loadingMessage && (
        <PortalMenu
          anchor={btnRef.current}
          onClose={closeMenu}
          className="cmenu"
          testId="conversation-menu-panel"
        >
          {panel === 'menu' && (
            <>
              {session && transcriptRefs.length > 1 && (
                <div className="cmenu-grp">
                  <div className="cmenu-label">表示する文字起こし</div>
                  <button
                    className="cmenu-item"
                    data-testid="transcript-all"
                    onClick={() => {
                      selectTranscript(null)
                      setOpen(false)
                    }}
                  >
                    {data.activeTranscriptId === null ? '● ' : ''}すべて
                  </button>
                  {transcriptRefs.map((ref) => (
                    <button
                      key={ref.id}
                      className="cmenu-item"
                      data-testid={`transcript-${ref.id}`}
                      onClick={() => {
                        selectTranscript(ref.id)
                        setOpen(false)
                      }}
                    >
                      {data.activeTranscriptId === ref.id ? '● ' : ''}
                      {transcriptLabel(ref)}
                    </button>
                  ))}
                </div>
              )}
              {session && (
                <button
                  className="cmenu-item"
                  data-testid="menu-retranscribe"
                  disabled={jobStatus !== null || asrJobActive || diarizeJobActive}
                  onClick={() => {
                    setRetranscribeSource('all')
                    setPanel('retranscribe')
                  }}
                >
                  {jobStatus ? `文字起こし中（${jobStatus}）…` : '再文字起こし…'}
                </button>
              )}
              {session && diarizeTargetIds.length > 0 && (
                <button
                  className="cmenu-item"
                  data-testid="menu-diarize"
                  disabled={
                    asrJobActive ||
                    diarizeJobActive ||
                    diarizeProgress !== null ||
                    session.state === 'recording'
                  }
                  onClick={() => { void handleDiarizeClick() }}
                >
                  {diarizeJobActive
                    ? '話者を分けています…'
                    : diarizeAllDone
                      ? '話者を分け直す'
                      : '話者を分ける'}
                </button>
              )}
              {session && fillTarget && (
                <button
                  className="cmenu-item"
                  data-testid="menu-fill"
                  disabled={jobStatus !== null || asrJobActive || diarizeJobActive}
                  onClick={() => { void handleFill() }}
                >
                  欠けを補完（{fillTarget.count}件）
                </button>
              )}
              {session && (
                <button
                  className="cmenu-item"
                  data-testid="menu-export"
                  onClick={() => {
                    setExportSourceId(sources[0]?.id ?? session.sources[0]?.id ?? '')
                    setPanel('export')
                  }}
                >
                  音声を書き出す…
                </button>
              )}
              <button className="cmenu-item" data-testid="menu-copy" onClick={handleCopyText}>
                テキストをコピー
              </button>
              <button
                className="cmenu-item danger"
                data-testid="menu-delete"
                disabled={isProtectedSession}
                title={isProtectedSession ? '録音または保存の処理中のため削除できません' : undefined}
                onClick={() => setPanel('confirm-delete')}
              >
                削除
              </button>
            </>
          )}

          {panel === 'retranscribe' && (
            <div className="cmenu-form" data-testid="retranscribe-panel">
              <div className="cmenu-label">再文字起こし</div>
              {sources.length >= 2 && (
                <label className="cmenu-field">
                  対象音源
                  <select
                    value={retranscribeSource}
                    onChange={(e) => setRetranscribeSource(e.target.value)}
                    data-testid="retranscribe-source"
                  >
                    <option value="all">
                      すべて（
                      {sources
                        .map((s) => SOURCE_KIND_LABELS[s.kind] ?? s.kind)
                        .join('＋')}
                      ）
                    </option>
                    {sources.map((s) => (
                      <option key={s.id} value={s.id}>
                        {SOURCE_KIND_LABELS[s.kind] ?? s.kind}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className="cmenu-field">
                モデル
                <select value={speechCppModel} onChange={(e) => setSpeechCppModel(e.target.value)} data-testid="model-select">
                  {speechCppModelOptions.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </label>
              <div className="cmenu-actions">
                <button className="cmenu-cancel" onClick={() => setPanel('menu')}>
                  キャンセル
                </button>
                <button className="cmenu-go" data-testid="retranscribe-go" onClick={() => { void handleRetranscribe() }}>
                  開始
                </button>
              </div>
            </div>
          )}

          {panel === 'diarize-download' && (
            <div className="cmenu-form" data-testid="diarize-download-panel">
              <div className="cmenu-label">話者分離モデル</div>
              <div className="cmenu-actions">
                <button
                  className="cmenu-cancel"
                  data-testid="diarize-download-cancel"
                  onClick={() => {
                    if (diarizeProgress !== null) {
                      diarizeCancelledRef.current = true
                      void window.electronAPI.speechCppCancelPull(DEFAULT_DIARIZATION_MODEL)
                    }
                    setPanel('menu')
                  }}
                >
                  キャンセル
                </button>
                <button
                  className="cmenu-go"
                  data-testid="diarize-download-go"
                  disabled={diarizeProgress !== null}
                  onClick={() => { void handleDiarizeDownload() }}
                >
                  {diarizeProgress !== null
                    ? `ダウンロード中 ${diarizeProgress}%`
                    : 'モデルをダウンロードして実行'}
                </button>
                {diarizeProgress === null && (
                  <span className="cmenu-note">
                    約{Math.round((diarizeModelSize || 110 * 1024 * 1024) / 1024 / 1024 / 10) * 10}MB
                  </span>
                )}
              </div>
            </div>
          )}

          {panel === 'export' && (
            <div className="cmenu-form" data-testid="export-panel">
              <div className="cmenu-label">音声を書き出す</div>
              <label className="cmenu-field">
                音源
                <select value={exportSourceId} onChange={(e) => setExportSourceId(e.target.value)} data-testid="export-source">
                  {sources.map((s) => (
                    <option key={s.id} value={s.id}>
                      {SOURCE_KIND_LABELS[s.kind] ?? s.kind}（{s.audio.format}）
                    </option>
                  ))}
                </select>
              </label>
              <div className="cmenu-actions">
                <button className="cmenu-cancel" onClick={() => setPanel('menu')}>
                  キャンセル
                </button>
                <button className="cmenu-go" data-testid="export-go" onClick={() => { void handleExport() }}>
                  書き出す
                </button>
              </div>
            </div>
          )}

          {panel === 'confirm-delete' && (
            <div className="cmenu-form" data-testid="delete-panel">
              <div className="cmenu-label">この会話を削除しますか？</div>
              <div className="cmenu-actions">
                <button className="cmenu-cancel" onClick={() => setPanel('menu')}>
                  キャンセル
                </button>
                <button className="cmenu-go danger" data-testid="delete-go" onClick={() => { void handleDelete() }}>
                  削除
                </button>
              </div>
            </div>
          )}
        </PortalMenu>
      )}
    </div>
  )
}

export default ConversationMenu
