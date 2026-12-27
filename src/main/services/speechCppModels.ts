/**
 * speechCppModels - speech.cpp のモデル管理（Model Registry）
 *
 * whisper 系の modelStore（自前 HTTP ダウンロード＋HF風レイアウト）とは別系統で、
 * speech.cpp のモデルは `speech` CLI 自身が管理する。
 *   - 一覧: `speech models --json`（カタログ + fetched/partial 状態）
 *   - 取得: `speech pull NAME`（SHA-256 検証・中断再開・排他は CLI 側の責務）
 *   - 削除: `speech rm NAME`
 *
 * 量子化は `NAME:TYPE` で選べるが、UI シンプル化のため既定タイプ
 * （files[0]）に集約する。serve/文字起こし時も既定タイプが使われる。
 *
 * 依存はコンストラクタ注入（Electron/bundle 非依存でテスト可能）。
 */
import { spawn, execFile, type ChildProcess } from 'child_process'
import {
  EXCLUDED_SPEECH_CPP_MODEL_IDS,
  SPEECH_CPP_MODELS,
  type SpeechCppCatalogJson,
  type SpeechCppCatalogModel,
  type SpeechCppModelInfo,
  type SpeechCppPullProgressEvent
} from '@shared/speechCpp'
import { AppError } from '../core/errors'
import { writeLog } from './appLog'

export interface SpeechCppModelsDeps {
  log?: (message: string) => void
  /** バイナリパスを返す（null なら未導入） */
  resolveBinary: () => string | null
  /** `speech models --json` 等の短時間コマンド（テストで差し替え） */
  execFileFn?: typeof execFile
  /** pull の長時間 spawn（テストで差し替え） */
  spawnFn?: typeof spawn
}

/** `pull` の stderr 進捗行: `  512 MB of 660 MB, 77%, 12.3 MB/s` */
const PROGRESS_LINE = /([\d.]+)\s*(KB|MB|GB)\s+of\s+([\d.]+)\s*(KB|MB|GB),\s*([\d.]+)%,\s*([\d.]+)\s*(KB|MB|GB)\/s/i
const SIZE_UNIT: Record<string, number> = { KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3 }

function toBytes(value: string, unit: string): number {
  return parseFloat(value) * (SIZE_UNIT[unit.toUpperCase()] ?? 1)
}

/** カタログの定義（表示名・非商用情報・優先順）索引 */
const MODEL_DEFS = new Map(SPEECH_CPP_MODELS.map((entry, index) => [entry.id, { entry, index }]))

/** カタログ1モデル分を UI 行に写像する（既定タイプ = files[0]） */
export function toModelInfo(model: SpeechCppCatalogModel): SpeechCppModelInfo {
  const files = model.files ?? []
  const primary = files[0] ?? null
  const def = MODEL_DEFS.get(model.name)?.entry
  return {
    name: model.name,
    label: def?.label ?? model.name,
    task: model.task,
    languages: model.languages ?? [],
    type: primary?.type ?? null,
    sizeBytes: primary?.size ?? 0,
    fetched: primary?.fetched ?? false,
    partialBytes: primary?.partial ?? 0,
    variants: files.map((file) => ({
      type: file.type,
      sizeBytes: file.size,
      fetched: file.fetched,
      partialBytes: file.partial
    })),
    ...(def?.nonCommercial ? { nonCommercial: true } : {})
  }
}

/** `models --json` 応答 → 指定タスクの UI 行（既定は文字起こし系 recognition のみ） */
export function parseCatalog(
  json: SpeechCppCatalogJson,
  tasks: readonly string[] = ['recognition']
): SpeechCppModelInfo[] {
  return (json.models ?? [])
    .filter((model) => tasks.includes(model.task))
    .filter((model) => !EXCLUDED_SPEECH_CPP_MODEL_IDS.includes(model.name))
    .map(toModelInfo)
    .sort((a, b) => {
      const orderA = MODEL_DEFS.get(a.name)?.index ?? Number.MAX_SAFE_INTEGER
      const orderB = MODEL_DEFS.get(b.name)?.index ?? Number.MAX_SAFE_INTEGER
      return orderA - orderB
    })
}

export class SpeechCppModelService {
  private readonly log: (message: string) => void
  private readonly resolveBinary: () => string | null
  private readonly execFileFn: typeof execFile
  private readonly spawnFn: typeof spawn
  private readonly activePulls = new Map<string, ChildProcess>()
  private readonly cancelledPulls = new Set<string>()

  constructor(deps: SpeechCppModelsDeps) {
    this.log = deps.log ?? writeLog
    this.resolveBinary = deps.resolveBinary
    this.execFileFn = deps.execFileFn ?? execFile
    this.spawnFn = deps.spawnFn ?? spawn
  }

  private requireBinary(): string {
    const binary = this.resolveBinary()
    if (!binary) {
      throw new AppError(
        'SERVER_UNAVAILABLE',
        'speech.cpp バイナリが見つかりません（SPEECH_CPP_PATH 環境変数か speech-bin/ への配置が必要です）'
      )
    }
    return binary
  }

  /** モデル一覧（既定は recognition タスクのみ、既定タイプ基準） */
  listModels(tasks?: string[]): Promise<SpeechCppModelInfo[]> {
    return new Promise((resolve, reject) => {
      let binary: string
      try {
        binary = this.requireBinary()
      } catch (error) {
        reject(error)
        return
      }
      this.execFileFn(binary, ['models', '--json'], { maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
        if (error) {
          reject(
            new AppError(
              'UNKNOWN',
              `speech.cpp モデル一覧の取得に失敗しました: ${error.message}`
            )
          )
          return
        }
        try {
          resolve(parseCatalog(JSON.parse(stdout) as SpeechCppCatalogJson, tasks))
        } catch (parseError) {
          reject(
            new AppError(
              'UNKNOWN',
              `speech.cpp モデル一覧の解釈に失敗しました: ${parseError}`
            )
          )
        }
      })
    })
  }

  /**
   * `speech pull NAME` でモデルを取得する
   *
   * CLI が SHA-256 検証・中断再開・同時取得の待機を扱う。進捗は stderr の
   * `X MB of Y MB, Z%, S MB/s` 行をパースして onProgress へ送る。
   * 同じ model の二重 pull は拒否（別プロセスの pull とは CLI 側で待機される）。
   */
  pull(model: string, onProgress: (event: SpeechCppPullProgressEvent) => void): Promise<void> {
    if (this.activePulls.has(model)) {
      return Promise.reject(
        new AppError('INVALID_ARGUMENT', `モデル取得は既に実行中です: ${model}`)
      )
    }

    return new Promise((resolve, reject) => {
      let binary: string
      try {
        binary = this.requireBinary()
      } catch (error) {
        reject(error)
        return
      }
      this.log(`speech.cpp: pull ${model}`)
      const child = this.spawnFn(binary, ['pull', model], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      })
      this.activePulls.set(model, child)
      let stderrTail = ''

      const finish = (error: string | null, cancelled = false) => {
        this.activePulls.delete(model)
        this.cancelledPulls.delete(model)
        onProgress({
          model,
          percent: error ? -1 : 100,
          done: true,
          error: error ?? undefined,
          cancelled: cancelled || undefined
        })
        if (error) {
          reject(new AppError('DOWNLOAD_FAILED', error))
        } else {
          resolve()
        }
      }

      child.stderr?.on('data', (data) => {
        const text = data.toString()
        stderrTail = (stderrTail + text).slice(-4000)
        for (const line of text.split(/[\r\n]+/)) {
          const match = line.match(PROGRESS_LINE)
          if (match) {
            onProgress({
              model,
              percent: parseFloat(match[5]),
              bytesDownloaded: toBytes(match[1], match[2]),
              totalBytes: toBytes(match[3], match[4]),
              speed: toBytes(match[6], match[7])
            })
          }
        }
      })
      child.stdout?.on('data', (data) => {
        this.log(`[speech.cpp pull] ${data.toString().trim()}`)
      })
      child.on('error', (error) => finish(`モデル取得プロセスを開始できません: ${error.message}`))
      child.on('exit', (code) => {
        if (this.cancelledPulls.delete(model)) {
          this.log(`speech.cpp: pull 中断済み ${model}`)
          finish(null, true)
          return
        }
        if (code === 0) {
          this.log(`speech.cpp: pull 完了 ${model}`)
          finish(null)
        } else {
          const detail = stderrTail.trim().split('\n').pop() ?? `exit ${code}`
          finish(`モデル取得に失敗しました（${model}）: ${detail}`)
        }
      })
    })
  }

  /** 実行中の pull を中断する。部分ファイルは残り、次回 pull が再開する */
  cancelPull(model: string): void {
    const child = this.activePulls.get(model)
    if (!child) return
    this.log(`speech.cpp: pull 中断 ${model}`)
    this.cancelledPulls.add(model)
    if (process.platform === 'win32' && child.pid) {
      this.spawnFn('taskkill', ['/pid', String(child.pid), '/f', '/t'], { stdio: 'ignore' })
    } else {
      child.kill('SIGTERM')
    }
  }

  /** `speech rm NAME` でモデルの fetch 済みファイルを削除する */
  remove(model: string): Promise<void> {
    return new Promise((resolve, reject) => {
      let binary: string
      try {
        binary = this.requireBinary()
      } catch (error) {
        reject(error)
        return
      }
      this.log(`speech.cpp: rm ${model}`)
      this.execFileFn(binary, ['rm', model], {}, (error, _stdout, stderr) => {
        if (error) {
          reject(
            new AppError(
              'UNKNOWN',
              `モデル削除に失敗しました（${model}）: ${stderr || error.message}`
            )
          )
          return
        }
        resolve()
      })
    })
  }
}
