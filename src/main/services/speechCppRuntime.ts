/**
 * speechCppRuntime - speech.cpp サーバーの共有ランタイム
 *
 * `speech serve` は1プロセス1 recognition モデルかつ 1リクエストずつ
 * しか捌けない（spike 実測）。post 文字起こしキューとライブ文字起こしで
 * 同じプロセスを使い回すため、シングルトンと POST 直列化をここに集約する。
 */
import { SpeechCppServerService, defaultResolveSpeechCppBinary } from './speechCppServer'
import { isPortInUse, resolveProjectRoot } from './whisperServer'
import { writeLog } from './appLog'

let server: SpeechCppServerService | null = null
// speech.cpp へのリクエストを直列化するチェーン
// （post ジョブとライブチャンクが同時に来ても1つずつ処理する）
let requestChain: Promise<unknown> = Promise.resolve()

/** 共有サーバーインスタンス（遅延生成） */
export function getSpeechCppServer(): SpeechCppServerService {
  if (!server) {
    server = new SpeechCppServerService({
      resolveBinary: () => defaultResolveSpeechCppBinary(resolveProjectRoot(__dirname)),
      isPortInUse
    })
  }
  return server
}

/** speech.cpp へのリクエストを直列化して実行する */
export function enqueueSpeechCppRequest<T>(fn: () => Promise<T>): Promise<T> {
  const next = requestChain.then(fn, fn)
  requestChain = next.then(
    () => undefined,
    () => undefined
  )
  return next
}

/** アプリ終了時に speech.cpp 子プロセスを止める */
export async function disposeSpeechCppRuntime(): Promise<void> {
  server?.setQuitting(true)
  await server?.stop().catch((error) => {
    writeLog(`speech.cpp 停止エラー: ${error}`)
  })
  server = null
}
