/**
 * speechCppServer - `speech serve` 子プロセスのライフサイクル管理
 *
 * speech.cpp は OpenAI 互換 HTTP サーバーとして動く（`speech serve <model>`）。
 * whisperServer.ts と同じ思想（起動待機は health ポーリング、終了は
 * Windows では taskkill /F が確実）で、Electron 非依存にして
 * 依存はコンストラクタ注入にする。
 *
 * バイナリ解決順:
 *   1. SPEECH_CPP_PATH 環境変数
 *   2. <process.resourcesPath>/speech-bin/speech.exe（パッケージ同梱）
 *   3. <projectRoot>/speech-bin/speech.exe（開発同梱）
 *   4. PATH 上の `speech`
 *
 * 起動方式: 自分のサーバーは `--port 0`（OS の空きポート）で立てる。
 * 固定ポートだと別インスタンス・外部 `speech serve` との競合で、
 * 他者のサーバーを自分のものと誤認する障害が実際に起きたため。
 * 実ポートは起動ログの `Ready at http://127.0.0.1:<port>` 行から取得する。
 *
 * バイナリが無い場合だけ、既定ポートの外部サーバーを採用する
 * （その場合は GET /v1/models で serve 中のモデルを検証する）。
 *
 * 注意（spike 実測）:
 *   - listen はモデルロード完了後 → /health が ok なら推論可能
 *   - 初回はモデル自動 fetch で数分かかり得る → 待機上限は長め
 *   - Git Bash の SIGTERM では落ちない → Windows は taskkill /F
 */
import { spawn, execSync, spawnSync, type ChildProcess } from 'child_process'
import fs from 'fs'
import path from 'path'
import { SPEECH_CPP_PORT } from '@shared/speechCpp'
import { writeLog } from './appLog'

export interface SpeechCppServerDeps {
  log?: (message: string) => void
  /** バイナリパスを返す（null なら未導入）。既定は defaultResolveSpeechCppBinary */
  resolveBinary?: () => string | null
  isPortInUse: (port: number) => Promise<boolean>
  /** /health ポーリング用（テストで差し替え） */
  fetchFn?: typeof fetch
  /** serve コマンドの spawn（テストで差し替え） */
  spawnFn?: typeof spawn
  /** プロセスツリーの強制終了（テストで差し替え）。既定は taskkill/SIGTERM */
  killProcess?: (child: ChildProcess) => void
  timings?: {
    /** 起動待機の最大試行回数（既定300。初回モデル fetch があり得るため長め） */
    readyMaxAttempts?: number
    /** ポーリング間隔(ms)（既定1000） */
    readyIntervalMs?: number
  }
}

/**
 * speech.cpp バイナリを解決する
 *
 * @param projectRoot リポジトリ/アプリのルート（speech-bin/ の親）
 */
export function defaultResolveSpeechCppBinary(projectRoot: string): string | null {
  const exeName = process.platform === 'win32' ? 'speech.exe' : 'speech'
  const envPath = process.env.SPEECH_CPP_PATH
  if (envPath && fs.existsSync(envPath)) {
    // ディレクトリ指定なら中の実行ファイルを指す
    if (fs.statSync(envPath).isDirectory()) {
      const inner = path.join(envPath, exeName)
      if (fs.existsSync(inner)) return inner
    } else {
      return envPath
    }
  }

  // パッケージ版: extraResources で resources/speech-bin/ に同梱される
  // （process.resourcesPath は Electron 実行時のみ存在する）
  const resourcesPath = process.resourcesPath
  if (typeof resourcesPath === 'string' && resourcesPath.length > 0) {
    const packaged = path.join(resourcesPath, 'speech-bin', exeName)
    if (fs.existsSync(packaged)) {
      return packaged
    }
  }

  const bundled = path.join(projectRoot, 'speech-bin', exeName)
  if (fs.existsSync(bundled)) {
    return bundled
  }

  // PATH 上の speech を probe（--version が通れば採用）
  const probe = spawnSync('speech', ['--version'], { stdio: 'ignore' })
  if (!probe.error && probe.status === 0) {
    return 'speech'
  }
  return null
}

/** `speech serve` が listen 開始時に出す行: `Ready at http://127.0.0.1:8780/` */
const READY_LINE = /Ready at (https?:\/\/[^\s/]+(?::\d+)?)/

/** GET /v1/models の OpenAI 形式応答 */
interface SpeechCppModelsResponse {
  data?: Array<{ id?: string }>
}

export class SpeechCppServerService {
  private process: ChildProcess | null = null
  private currentModel: string | null = null
  // SH-3: 並列呼び出しの合流用。起動中は Promise を保持し、
  // 同一モデル要求は同じ Promise に合流、別モデル要求は完了を待って再評価する
  private startPromise: Promise<void> | null = null
  private startingModel: string | null = null
  private isQuitting = false
  /** 稼働中/採用中サーバーの URL（transcriber が POST 先に使う） */
  private baseUrl: string | null = null
  /** spawn した子プロセスが `Ready at` で知らせた URL */
  private boundUrl: string | null = null

  private readonly log: (message: string) => void
  private readonly resolveBinary: () => string | null
  private readonly isPortInUse: (port: number) => Promise<boolean>
  private readonly fetchFn: typeof fetch
  private readonly spawnFn: typeof spawn
  private readonly killProcess: (child: ChildProcess) => void
  private readonly readyMaxAttempts: number
  private readonly readyIntervalMs: number

  constructor(deps: SpeechCppServerDeps) {
    this.log = deps.log ?? writeLog
    this.resolveBinary = deps.resolveBinary ?? (() => null)
    this.isPortInUse = deps.isPortInUse
    this.fetchFn = deps.fetchFn ?? fetch
    this.spawnFn = deps.spawnFn ?? spawn
    this.killProcess =
      deps.killProcess ??
      ((child: ChildProcess) => {
        if (process.platform === 'win32' && child.pid) {
          // Windows は taskkill /F /T が確実（SIGTERM では落ちない実測あり）
          spawn('taskkill', ['/pid', String(child.pid), '/f', '/t'], { stdio: 'ignore' })
        } else {
          child.kill('SIGTERM')
        }
      })
    this.readyMaxAttempts = deps.timings?.readyMaxAttempts ?? 300
    this.readyIntervalMs = deps.timings?.readyIntervalMs ?? 1000

    // プロセス終了時の同期クリーンアップ（孤児化防止）
    process.on('exit', () => this.syncCleanup())
  }

  setQuitting(value: boolean): void {
    this.isQuitting = value
  }

  getStatus(): { running: boolean; model: string | null; pid?: number } {
    return {
      running: this.process !== null || this.baseUrl !== null,
      model: this.currentModel,
      pid: this.process?.pid
    }
  }

  /** 稼働中/採用中サーバーの URL。ensureRunning 後は必ず非 null */
  getBaseUrl(): string | null {
    return this.baseUrl
  }

  /**
   * 指定モデルのサーバーが使える状態にする
   *
   * 既に同一モデルで起動中なら何もしない。別モデルなら再起動する
   * （`speech serve` は1プロセス1 recognition モデルのため）。
   * バイナリがある限り自分のサーバーを `--port 0` で立てるので、
   * 固定ポートの外部サーバーとは衝突しない。
   * バイナリが無い場合だけ既定ポートの外部サーバーを採用するが、
   * その場合は serve 中モデルを /v1/models で検証する
   * （別モデルを serve 中なら誤って使わないようエラーにする）。
   */
  async ensureRunning(model: string): Promise<void> {
    // SH-3: 起動合流ループ。進行中の起動があれば:
    // - 同一モデル → 同じ Promise に合流（baseUrl 確定まで待つ）
    // - 別モデル   → 完了（成功・失敗問わず）を待って状態を再評価
    while (this.startPromise) {
      if (this.startingModel === model) {
        return this.startPromise
      }
      await this.startPromise.catch(() => undefined)
    }

    // 既に同一モデルで準備完了済み（baseUrl 確定後のみ。旧条件の
    // `(this.process || this.baseUrl)` では spawn 直後の process 代入時点で
    // true になり、baseUrl 未確定のまま素通りする競合があった）
    if (this.currentModel === model && this.baseUrl !== null) {
      return
    }
    if (this.process) {
      this.log(`speech.cpp: モデル切替 ${this.currentModel} → ${model}`)
      await this.stop()
    }

    // 起動本体を startPromise に格納し、完了・失敗に関わらず解放する。
    // finally は派生 Promise の settle 前に実行されるため、
    // 後続の ensureRunning は必ずクリア済みの状態を見る
    this.startingModel = model
    this.startPromise = this.startServer(model).finally(() => {
      this.startPromise = null
      this.startingModel = null
    })
    return this.startPromise
  }

  /** 起動本体（ensureRunning から単一実行される前提）。失敗時は reject する */
  private async startServer(model: string): Promise<void> {
    const binary = this.resolveBinary()
    if (!binary) {
      await this.adoptExternalServer(model)
      return
    }

    // --port 0: OS の空きポートで起動。固定ポートだと別インスタンスや
    // 外部サーバーと競合し、他者のサーバーを自分のものと誤認する
    const args = ['serve', model, '--port', '0', '--host', '127.0.0.1']
    this.log(`speech.cpp: ${binary} ${args.join(' ')}`)

    this.boundUrl = null
    this.process = this.spawnFn(binary, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    })
    this.currentModel = model

    const onData = (data: Buffer) => {
      const out = data.toString().trim()
      if (!out) return
      // stderr はロード進行ログの出力先（speech.cpp の仕様）。エラーとは限らない
      this.log(`[speech.cpp] ${out}`)
      const ready = out.match(READY_LINE)
      if (ready) {
        this.boundUrl = ready[1].replace(/\/$/, '')
      }
    }
    this.process.stdout?.on('data', onData)
    this.process.stderr?.on('data', onData)
    this.process.on('exit', (code) => {
      this.log(`speech.cpp: プロセス終了 code=${code}`)
      this.process = null
      this.currentModel = null
      this.baseUrl = null
      this.boundUrl = null
    })
    let spawnError: string | null = null
    this.process.on('error', (error) => {
      spawnError = error.message
      this.log(`speech.cpp: spawn エラー ${error.message}`)
      this.process = null
      this.currentModel = null
    })

    const readyUrl = await this.waitForReady()
    if (!readyUrl) {
      this.process = null
      this.currentModel = null
      // spawn 失敗・即死はタイムアウトと区別して診断しやすくする
      throw new Error(
        spawnError
          ? `speech.cpp サーバーの起動に失敗しました: ${spawnError}`
          : 'speech.cpp サーバーの起動がタイムアウトしました'
      )
    }
    this.baseUrl = readyUrl
    this.log(`speech.cpp: 準備完了（model=${model} ${readyUrl}）`)
  }

  /**
   * バイナリ無し環境でのフォールバック: 既定ポートの外部サーバーを採用する
   *
   * serve 中のモデルが要求と一致する場合のみ使う。別モデルを serve 中の
   * 外部プロセスはこちらから再起動できないため、明示的に失敗させる。
   */
  private async adoptExternalServer(model: string): Promise<void> {
    const url = `http://127.0.0.1:${SPEECH_CPP_PORT}`
    if (!(await this.isPortInUse(SPEECH_CPP_PORT))) {
      throw new Error(
        'speech.cpp バイナリが見つかりません（SPEECH_CPP_PATH 環境変数か speech-bin/ への配置が必要です）'
      )
    }
    const served = await this.servedModels(url)
    if (served === null) {
      throw new Error(
        `ポート${SPEECH_CPP_PORT}は speech.cpp 以外のプロセスに占有されています`
      )
    }
    if (!served.includes(model)) {
      throw new Error(
        `外部の speech.cpp サーバーは ${served.join(', ')} を提供中です` +
          `（${model} を使うにはそのサーバーを停止するか、バイナリを配置してください）`
      )
    }
    this.log(`speech.cpp: ポート${SPEECH_CPP_PORT}の外部サーバーを使用します（model=${model}）`)
    this.baseUrl = url
    this.currentModel = model
  }

  /** サーバー停止（Windows は taskkill /F が確実 — SIGTERM では落ちない実測あり） */
  async stop(): Promise<void> {
    const child = this.process
    this.baseUrl = null
    this.currentModel = null
    if (!child) {
      this.boundUrl = null
      return
    }

    const pid = child.pid
    this.log(`speech.cpp: 停止中 (pid=${pid})`)
    try {
      this.killProcess(child)
    } catch (error) {
      this.log(`speech.cpp: 停止エラー ${error}`)
    }

    await new Promise<void>((resolve) => {
      const timeout = setTimeout(() => resolve(), 5000)
      child.on('exit', () => {
        clearTimeout(timeout)
        resolve()
      })
    })

    this.process = null
    this.boundUrl = null
  }

  /**
   * 子プロセスの `Ready at` 行 → /health ok まで待つ
   *
   * `Ready at` 行は listen 開始（=モデルロード完了）の合図で、
   * ここで実ポートが分かる。行が来るまで health ポーリングはしない
   * （ポート未確定なので打てない）。
   */
  private async waitForReady(): Promise<string | null> {
    const startedAt = Date.now()
    for (let attempt = 0; attempt < this.readyMaxAttempts; attempt++) {
      if (!this.process) return null
      if (this.boundUrl && (await this.health(this.boundUrl))) {
        this.log(`speech.cpp: health ok (${((Date.now() - startedAt) / 1000).toFixed(1)}秒)`)
        return this.boundUrl
      }
      if ((attempt + 1) % 30 === 0) {
        this.log(`speech.cpp: 起動待機中 ${((attempt + 1) * this.readyIntervalMs) / 1000}秒（モデルロード中）`)
      }
      await new Promise((resolve) => setTimeout(resolve, this.readyIntervalMs))
    }
    return null
  }

  private async health(baseUrl: string): Promise<boolean> {
    try {
      const res = await this.fetchFn(`${baseUrl}/health`)
      if (!res.ok) return false
      const json = (await res.json()) as { status?: string }
      return json.status === 'ok'
    } catch {
      return false
    }
  }

  /** 外部サーバーの GET /v1/models。speech.cpp でなければ null */
  private async servedModels(baseUrl: string): Promise<string[] | null> {
    try {
      const res = await this.fetchFn(`${baseUrl}/v1/models`)
      if (!res.ok) return null
      const json = (await res.json()) as SpeechCppModelsResponse
      if (!Array.isArray(json.data)) return null
      return json.data
        .map((entry) => entry.id)
        .filter((id): id is string => typeof id === 'string')
    } catch {
      return null
    }
  }

  /** プロセス終了時の同期クリーンアップ */
  private syncCleanup(): void {
    const pid = this.process?.pid
    if (!pid || this.isQuitting) return
    try {
      if (process.platform === 'win32') {
        execSync(`taskkill /pid ${pid} /f /t`, { stdio: 'ignore' })
      } else {
        this.process?.kill('SIGKILL')
      }
    } catch {
      // 既に終了している
    }
  }
}
