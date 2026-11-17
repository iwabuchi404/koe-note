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
 *   2. <projectRoot>/speech-bin/speech.exe（開発同梱）
 *   3. PATH 上の `speech`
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

export class SpeechCppServerService {
  private process: ChildProcess | null = null
  private currentModel: string | null = null
  private isStarting = false
  private isQuitting = false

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
      running: this.process !== null,
      model: this.currentModel,
      pid: this.process?.pid
    }
  }

  /**
   * 指定モデルのサーバーが使える状態にする
   *
   * 既に同一モデルで起動中なら何もしない。別モデルなら再起動する
   * （`speech serve` は1プロセス1モデルのため）。
   * ポートが外部プロセスに使われている場合はそれを採用する
   * （外部サーバーのモデルはこちらでは制御しない）。
   */
  async ensureRunning(model: string): Promise<void> {
    if (this.process && this.currentModel === model) {
      return
    }
    if (this.isStarting) {
      throw new Error('speech.cpp サーバーが起動処理中です')
    }
    if (this.process) {
      this.log(`speech.cpp: モデル切替 ${this.currentModel} → ${model}`)
      await this.stop()
    }

    const binary = this.resolveBinary()
    if (!binary && !(await this.isPortInUse(SPEECH_CPP_PORT))) {
      throw new Error(
        'speech.cpp バイナリが見つかりません（SPEECH_CPP_PATH 環境変数か speech-bin/ への配置が必要です）'
      )
    }

    // 外部サーバー（ポート占有・自分の子プロセスでない）を採用
    if (!binary && (await this.isPortInUse(SPEECH_CPP_PORT))) {
      this.log(`speech.cpp: ポート${SPEECH_CPP_PORT}の外部サーバーを使用します`)
      this.currentModel = model
      return
    }

    this.isStarting = true
    try {
      const args = ['serve', model, '--port', String(SPEECH_CPP_PORT), '--host', '127.0.0.1']
      this.log(`speech.cpp: ${binary} ${args.join(' ')}`)

      this.process = this.spawnFn(binary as string, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      })
      this.currentModel = model

      this.process.stdout?.on('data', (data) => {
        const out = data.toString().trim()
        if (out) this.log(`[speech.cpp] ${out}`)
      })
      this.process.stderr?.on('data', (data) => {
        const out = data.toString().trim()
        // stderr はロード進行ログの出力先（speech.cpp の仕様）。エラーとは限らない
        if (out) this.log(`[speech.cpp] ${out}`)
      })
      this.process.on('exit', (code) => {
        this.log(`speech.cpp: プロセス終了 code=${code}`)
        this.process = null
        this.currentModel = null
      })
      let spawnError: string | null = null
      this.process.on('error', (error) => {
        spawnError = error.message
        this.log(`speech.cpp: spawn エラー ${error.message}`)
        this.process = null
        this.currentModel = null
      })

      const ready = await this.waitForReady()
      if (!ready) {
        this.process = null
        this.currentModel = null
        // spawn 失敗・即死はタイムアウトと区別して診断しやすくする
        throw new Error(
          spawnError
            ? `speech.cpp サーバーの起動に失敗しました: ${spawnError}`
            : 'speech.cpp サーバーの起動がタイムアウトしました'
        )
      }
      this.log(`speech.cpp: 準備完了（model=${model}）`)
    } finally {
      this.isStarting = false
    }
  }

  /** サーバー停止（Windows は taskkill /F が確実 — SIGTERM では落ちない実測あり） */
  async stop(): Promise<void> {
    const child = this.process
    if (!child) return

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
    this.currentModel = null
  }

  /** GET /health が {"status":"ok"} を返すまで待つ（listen=モデルロード完了後） */
  private async waitForReady(): Promise<boolean> {
    const startedAt = Date.now()
    for (let attempt = 0; attempt < this.readyMaxAttempts; attempt++) {
      if (!this.process) return false
      if (await this.health()) {
        this.log(`speech.cpp: health ok (${((Date.now() - startedAt) / 1000).toFixed(1)}秒)`)
        return true
      }
      if ((attempt + 1) % 30 === 0) {
        this.log(`speech.cpp: 起動待機中 ${((attempt + 1) * this.readyIntervalMs) / 1000}秒（モデルロード中）`)
      }
      await new Promise((resolve) => setTimeout(resolve, this.readyIntervalMs))
    }
    return false
  }

  private async health(): Promise<boolean> {
    try {
      const res = await this.fetchFn(`http://127.0.0.1:${SPEECH_CPP_PORT}/health`)
      if (!res.ok) return false
      const json = (await res.json()) as { status?: string }
      return json.status === 'ok'
    } catch {
      return false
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
