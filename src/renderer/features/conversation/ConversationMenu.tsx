import React, { useCallback, useEffect, useRef, useState } from 'react'
import type { TranscriptionJob } from '@shared/transcriptionJob'
import {
  listInstalledSpeechCppModels,
  TRANSCRIPTION_ENGINES
} from '@shared/speechCpp'
import { presentChunkNumbers } from '@shared/session'
import type { SessionTranscriptRef } from '@shared/session'
import { missingLiveChunkNumbers } from '@shared/transcript'
import { SOURCE_KIND_LABELS } from '@shared/conversation'
import { formatConversationLine } from '@shared/prompts'
import { enqueueSessionFill, enqueueSessionTranscription } from '@renderer/features/transcription/services/PostTranscriptionClient'
import { modelDownloadService } from '@renderer/features/models/ModelDownloadService'
import { useSettings } from '@renderer/features/settings/SettingsContext'
import { useWorkspace } from '@renderer/features/workspace/WorkspaceContext'
import { useActiveConversation } from './ActiveConversationContext'
import type { ConversationData } from './useConversationData'

type Panel = 'menu' | 'retranscribe' | 'export' | 'confirm-delete'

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
  const { showToast, selectTranscript } = useActiveConversation()
  const { settings } = useSettings()
  const [open, setOpen] = useState(false)
  const [panel, setPanel] = useState<Panel>('menu')
  const [jobStatus, setJobStatus] = useState<string | null>(null)
  const [engine, setEngine] = useState<string>(TRANSCRIPTION_ENGINES.SPEECH_CPP)
  const [speechCppModel, setSpeechCppModel] = useState<string>(
    settings.transcription.speechCppModel
  )
  const [speechCppModelOptions, setSpeechCppModelOptions] = useState<Array<{ id: string; label: string }>>([])
  const [fwModel, setFwModel] = useState<string>(settings.transcription.model)
  const [installedFwModels, setInstalledFwModels] = useState<string[]>([])
  const [retranscribeSource, setRetranscribeSource] = useState<string>('all')
  const [exportSourceId, setExportSourceId] = useState('')
  const rootRef = useRef<HTMLDivElement>(null)

  const session = data.session
  const sources = session?.sources.filter((s) => s.enabled) ?? []
  const transcriptRefs = session?.transcripts ?? []

  // 再文字起こしパネルを開いたらインストール済みの faster-whisper モデルを取得
  useEffect(() => {
    if (panel !== 'retranscribe') return
    let cancelled = false
    void modelDownloadService
      .getInstalledModels()
      .then((models) => {
        if (cancelled) return
        const ids = models.map((m) => m.id)
        // 設定中のモデルが一覧に無くても選択肢に含める（現在値を壊さない）
        const configured = settings.transcription.model
        const options =
          configured && !ids.includes(configured) ? [configured, ...ids] : ids
        setInstalledFwModels(options.length > 0 ? options : configured ? [configured] : [])
        setFwModel((cur) => (cur && options.includes(cur) ? cur : options[0] ?? configured ?? ''))
      })
      .catch(() => undefined)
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
  }, [panel, settings.transcription.model])

  // メニュー外クリックで閉じる
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false)
        setPanel('menu')
      }
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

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
    const modelParam =
      engine === TRANSCRIPTION_ENGINES.SPEECH_CPP ? speechCppModel : fwModel || undefined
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
        engine === TRANSCRIPTION_ENGINES.SPEECH_CPP ? speechCppModel : fwModel || undefined,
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
    <div className="ovf" ref={rootRef}>
      <button
        className="ovfbtn"
        data-testid="conversation-menu"
        aria-label="メニュー"
        aria-expanded={open}
        onClick={() => {
          setOpen((v) => !v)
          setPanel('menu')
        }}
      >
        ⋯
      </button>
      {open && (
        <div className="cmenu" data-testid="conversation-menu-panel">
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
                  disabled={jobStatus !== null}
                  onClick={() => {
                    setRetranscribeSource('all')
                    setPanel('retranscribe')
                  }}
                >
                  {jobStatus ? `文字起こし中（${jobStatus}）…` : '再文字起こし…'}
                </button>
              )}
              {session && fillTarget && (
                <button
                  className="cmenu-item"
                  data-testid="menu-fill"
                  disabled={jobStatus !== null}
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
                エンジン
                <select value={engine} onChange={(e) => setEngine(e.target.value)} data-testid="engine-select">
                  <option value={TRANSCRIPTION_ENGINES.FASTER_WHISPER}>Kotoba-Whisper</option>
                  <option value={TRANSCRIPTION_ENGINES.SPEECH_CPP}>speech.cpp</option>
                </select>
              </label>
              {engine === TRANSCRIPTION_ENGINES.SPEECH_CPP ? (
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
              ) : (
                <label className="cmenu-field">
                  モデル
                  <select value={fwModel} onChange={(e) => setFwModel(e.target.value)} data-testid="model-select">
                    {installedFwModels.map((id) => (
                      <option key={id} value={id}>
                        {id}
                      </option>
                    ))}
                  </select>
                </label>
              )}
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
        </div>
      )}
    </div>
  )
}

export default ConversationMenu
