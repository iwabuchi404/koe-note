/**
 * RecordingSession - 録音セッションのオーケストレーション（v2 usecase）
 *
 * RecordingContext が持っていた「セッションの永続化手続き」をここに閉じる。
 * Electron・React に触れず、SessionStore ポートを注入して使う。
 *
 * 担保する不変条件:
 *   - チャンクの audioOffsetSeconds は前チャンクの累積長から連続的に採番する
 *     （旧 manifest のような推定値ではなく、録音側が逐次管理する実値）
 *     offset はソースごとに独立して採番する。各ソースは時間 0 起点が
 *     基本だが、separate 録音でキャプチャ開始がずれる場合は
 *     initialOffsetSeconds だけ後ろにずらし、全ソースが
 *     「最も早いキャプチャ開始を 0 とする共有タイムライン」に乗るようにする
 *   - 文字起こし結果は chunk の実測位置（offset/duration）を持つセグメントに
 *     変換して保存する。チャンクのタイミングがまだ来ていない結果は
 *     ペンディングし、appendChunk 時に後追いで反映する
 *   - 複数ソース（separate 録音）では各ソースに独立した transcript を持つ。
 *     transcript ID は単一ソースなら 'live-001'、複数ソースなら
 *     `live-<sourceId>` とする
 *   - finalize 時に全 transcript を completed にして保存し、
 *     セッションを completed/endedAt/durationSeconds で締める
 *   - 失敗は呼び出し側に投げる（RecordingContext が記録して録音継続を
 *     判断する）。ここでは握り潰さない
 */
import type { SessionStore } from '../ports/SessionStore'
import type { AudioEncoding, AudioFormat } from '@shared/audioFormat'
import { durationFromBytes, roundSeconds } from '@shared/audioFormat'
import {
  createTranscript,
  appendTranscriptSegment,
  withTranscriptStatus,
  type TranscriptResult
} from '@shared/transcript'
import type { CreateSessionParams, SessionSourceKind } from '@shared/session'

/** 1トラック分の録音設定 */
export interface RecordingSessionSourceConfig {
  /** ソース ID（'microphone' | 'desktop' | 'mixed' 等） */
  id: string
  kind: SessionSourceKind
  /** 録音デバイス（mic deviceId 等。任意） */
  device?: string
  /** 出力フォーマット（'mp3' | 'wav'） */
  format: AudioFormat
  /** エンコーダ設定 */
  encoding: AudioEncoding
  /** 文字起こしが有効な場合のエンジン情報（省略時は transcript を作らない） */
  transcription?: {
    engine: string
    model: string
    language: string
  }
  /**
   * 共有タイムライン上でのこのソースの開始位置（秒。省略時 0）。
   * separate 録音ではソースごとにキャプチャ開始時刻がずれるため、
   * 最も早く開始したソースを 0 とするずれ量をここに渡す
   */
  initialOffsetSeconds?: number
}

export interface RecordingSessionConfig {
  /** 録音ソース（1 件以上） */
  sources: RecordingSessionSourceConfig[]
  /**
   * 録音開始時刻（ISO8601）。実際に音声取り込みを開始した時刻を渡す。
   * 省略時は start() 呼び出し時刻（session の createdAt/startedAt に使われる）
   */
  startedAt?: string
  /** session.json の meta に載せる補助情報 */
  meta?: Record<string, unknown>
}

/** チャンク番号 → 音声上の位置（セッション開始からの秒） */
interface ChunkTiming {
  offsetSeconds: number
  durationSeconds: number
}

/** タイミング未到着の文字起こし結果 */
interface PendingTranscription {
  chunkNumber: number
  text: string
}

/** ソースごとの独立した進行状態 */
interface SourceState {
  config: RecordingSessionSourceConfig
  /** 次に来るチャンクの開始位置（ソース先頭からの累積秒） */
  nextOffsetSeconds: number
  chunkTimings: Map<number, ChunkTiming>
  transcript: TranscriptResult | null
  pendingTranscriptions: PendingTranscription[]
}

/** transcript ID: 単一ソースは従来どおり live-001、複数ソースは live-<sourceId> */
const transcriptIdFor = (sourceId: string, sourceCount: number): string =>
  sourceCount === 1 ? 'live-001' : `live-${sourceId}`

export class RecordingSession {
  private readonly store: SessionStore

  private sessionId: string | null = null
  private sourceCount = 0
  private readonly sourceStates = new Map<string, SourceState>()

  constructor(store: SessionStore) {
    this.store = store
  }

  /** セッション ID（start 完了後に有効） */
  get id(): string | null {
    return this.sessionId
  }

  /** 開始したか（録音中に参照される簡易判定） */
  get isStarted(): boolean {
    return this.sessionId !== null
  }

  /**
   * ライブ transcript のセッション内相対パス（transcription 無効なら undefined）
   * 複数ソースでは最初に transcript を持ったソースのものを返す。
   * 録音中の表示用に使う（例: `transcripts/live-001.json`）
   */
  get transcriptFile(): string | undefined {
    for (const state of this.sourceStates.values()) {
      if (state.transcript) {
        return `transcripts/${state.transcript.id}.json`
      }
    }
    return undefined
  }

  /** 指定ソースのライブ transcript 相対パス */
  transcriptFileFor(sourceId: string): string | undefined {
    const transcript = this.sourceStates.get(sourceId)?.transcript
    return transcript ? `transcripts/${transcript.id}.json` : undefined
  }

  /**
   * セッションを開始する（sessions/<id>/ + session.json を作る）
   *
   * 以降の appendChunk / appendTranscription / finalize はこの id を
   * 前提とする。transcription 有効なソースには空の TranscriptResult を
   * 'running' で用意する。
   */
  async start(config: RecordingSessionConfig): Promise<string> {
    const params: CreateSessionParams = {
      sources: config.sources.map((source) => ({
        id: source.id,
        kind: source.kind,
        device: source.device,
        format: source.format,
        encoding: source.encoding
      })),
      createdAt: config.startedAt,
      meta: config.meta
    }
    const { id } = await this.store.createSession(params)
    this.sessionId = id
    this.sourceCount = config.sources.length

    for (const source of config.sources) {
      const state: SourceState = {
        config: source,
        // キャプチャ開始が他ソースより遅い場合はずれ量から始める
        // （共有タイムラインに乗せる補正）
        nextOffsetSeconds: source.initialOffsetSeconds ?? 0,
        chunkTimings: new Map(),
        transcript: null,
        pendingTranscriptions: []
      }
      if (source.transcription) {
        state.transcript = createTranscript({
          id: transcriptIdFor(source.id, this.sourceCount),
          sessionId: id,
          mode: 'live',
          engine: source.transcription.engine,
          model: source.transcription.model,
          sourceId: source.id,
          language: source.transcription.language
        })
      }
      this.sourceStates.set(source.id, state)
    }

    return id
  }

  /**
   * チャンクを保存する
   *
   * offset/duration はここで採番する（呼び出し側に推測させない）。
   * durationFromBytes は CBR 前提の実測換算で、旧 trans.txt の
   * セグメント位置と同じ計算規則を踏襲する。
   * offset はソースごとに独立採番（各トラックが時間 0 起点のため）。
   */
  async appendChunk(
    sourceId: string,
    chunkNumber: number,
    data: ArrayBuffer | Blob,
    recordedAt: string,
    /** キャプチャ側の実フレーム数から求めた長さ。省略時はバイト数から換算する */
    measuredDurationSeconds?: number
  ): Promise<void> {
    const sessionId = this.requireSessionId('appendChunk')
    const state = this.requireSourceState(sourceId, 'appendChunk')

    const bytes = data instanceof Blob ? data.size : data.byteLength
    // 実測値があればそれを優先する。バイト換算はヘッダ混入・CBR 丸めで誤差が出る
    const durationSeconds =
      measuredDurationSeconds ??
      durationFromBytes(bytes, state.config.format, state.config.encoding)
    // 同一チャンク番号の再試行では採番済みの位置を再利用する
    // （最初の試行で既に nextOffsetSeconds を進めているため、
    // ここで再計算すると offset/duration が二重加算される: A2）
    const registered = state.chunkTimings.get(chunkNumber)
    let offsetSeconds: number
    if (registered) {
      offsetSeconds = registered.offsetSeconds
    } else {
      offsetSeconds = state.nextOffsetSeconds
      state.nextOffsetSeconds = roundSeconds(offsetSeconds + durationSeconds)
      state.chunkTimings.set(chunkNumber, { offsetSeconds, durationSeconds })
    }

    // 先にタイミングを登録する。後で来た pending 結果に位置を付けられる
    await this.store.appendChunk({
      sessionId,
      sourceId,
      data,
      audioOffsetSeconds: offsetSeconds,
      durationSeconds,
      recordedAt,
      // 送信側採番をそのまま渡して永続化する
      // （保存失敗で配列位置とずれても transcript との対応が保てる）
      chunkNumber
    })

    // チャンクのタイミングが確定したので、溜まっていた結果を反映する
    await this.flushPendingTranscriptions(state)
  }

  /**
   * 文字起こし結果をセグメントとして追記し、transcript を保存する
   *
   * そのソースの transcript が無効（transcription 未設定）なら no-op。
   * チャンクのタイミングがまだ来ていない場合はペンディングする
   * （WS 応答が appendChunk より先に届くレース対策）。
   */
  async appendTranscription(
    sourceId: string,
    chunkNumber: number,
    text: string
  ): Promise<void> {
    const state = this.sourceStates.get(sourceId)
    if (!state?.transcript || !this.sessionId) {
      return
    }

    // 同一チャンクの結果が二度届いても1セグメントに抑える
    // （切断済みの旧エンジンが同じ result イベントを転送する事故対策）
    const seen = state.transcript.segments.some((s) => s.chunkNumber === chunkNumber)
    const timing = state.chunkTimings.get(chunkNumber)
    if (!timing) {
      if (!seen && !state.pendingTranscriptions.some((p) => p.chunkNumber === chunkNumber)) {
        state.pendingTranscriptions.push({ chunkNumber, text })
      }
      return
    }
    if (seen) {
      return
    }

    state.transcript = appendTranscriptSegment(state.transcript, {
      chunkNumber,
      start: timing.offsetSeconds,
      end: timing.offsetSeconds + timing.durationSeconds,
      text
    })
    await this.store.saveTranscript(this.sessionId, state.transcript)
  }

  /**
   * 録音終了を確定する
   *
   * 全 transcript を completed にして保存し、セッションを
   * completed / endedAt / durationSeconds で閉じる。
   * 未送信の pending 結果は残っていても finalize を妨げない
   * （その場合はセグメントが欠けるだけで session 自体は閉じる）。
   */
  /**
   * 音声の確定と transcript 保存の成否を独立して管理する（1a-3）:
   * - transcript 保存は音源ごとに独立して try/catch し、一方の失敗が
   *   他方の保存や音声の確定を妨げない。失敗した音源は戻り値で報告する
   *   （transcript は全体書き換えの冪等操作で、fill 補完や再実行で回復できる）
   * - 音声の確定（session.json の更新）が失敗した場合は例外を投げる。
   *   全体書き換えの冪等操作だけで構成されているため再実行しても既存データを壊さない
   */
  /**
   * 未保存データの明示的な破棄にともない、これ以上保存されないことを
   * セッションに記録する（1b-2）。interrupted に確定させることで
   * main 側の削除保護も解除される。失敗しても破棄自体は成立している
   * （保護が残るだけなので安全側）ため、例外は呼び出し側に伝えるだけにする
   */
  async markInterrupted(): Promise<void> {
    const sessionId = this.sessionId
    if (!sessionId) {
      return
    }
    await this.store.updateSession(sessionId, { state: 'interrupted' })
  }

  async finalize(
    endedAt: string,
    durationSeconds: number
  ): Promise<{ transcriptFailedSourceIds: string[] }> {
    const sessionId = this.sessionId
    if (!sessionId) {
      return { transcriptFailedSourceIds: [] }
    }

    const transcriptFailedSourceIds: string[] = []
    for (const state of this.sourceStates.values()) {
      if (state.transcript) {
        try {
          state.transcript = withTranscriptStatus(state.transcript, 'completed')
          await this.store.saveTranscript(sessionId, state.transcript)
        } catch {
          // transcript の保存失敗は音声の確定を妨げない。
          // 確定の更新が成功しても例外で中断しないよう失敗を記録するに留める
          state.transcript = withTranscriptStatus(state.transcript, 'running')
          transcriptFailedSourceIds.push(state.config.id)
        }
      }
    }
    await this.store.updateSession(sessionId, {
      state: 'completed',
      endedAt,
      durationSeconds
    })
    return { transcriptFailedSourceIds }
  }

  /**
   * ペンディング中の文字起こし結果を、タイミングが揃ったものから処理する
   *
   * appendChunk の後に呼ぶ（その時点でタイミングが揃うため）。
   * 1件でも反映したら transcript 全体を保存する（冪等の全体書き換え）。
   */
  private async flushPendingTranscriptions(state: SourceState): Promise<void> {
    if (!state.transcript || !this.sessionId || state.pendingTranscriptions.length === 0) {
      return
    }

    const remaining: PendingTranscription[] = []
    let transcript = state.transcript
    let touched = false
    for (const pending of state.pendingTranscriptions) {
      const timing = state.chunkTimings.get(pending.chunkNumber)
      if (!timing) {
        remaining.push(pending)
        continue
      }
      transcript = appendTranscriptSegment(transcript, {
        chunkNumber: pending.chunkNumber,
        start: timing.offsetSeconds,
        end: timing.offsetSeconds + timing.durationSeconds,
        text: pending.text
      })
      touched = true
    }
    state.transcript = transcript
    state.pendingTranscriptions = remaining

    if (touched) {
      await this.store.saveTranscript(this.sessionId, transcript)
    }
  }

  private requireSourceState(sourceId: string, caller: string): SourceState {
    const state = this.sourceStates.get(sourceId)
    if (!state) {
      throw new Error(`${caller}: 不明なソース '${sourceId}'`)
    }
    return state
  }

  private requireSessionId(caller: string): string {
    if (!this.sessionId) {
      throw new Error(`${caller}: セッションが start されていません`)
    }
    return this.sessionId
  }
}
