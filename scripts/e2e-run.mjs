/**
 * e2e-run - KamoX + Electron + E2E を一括起動するオーケストレータ
 *
 * 使い方:
 *   npm run e2e                 # KamoX 起動 → E2E → 終了処理まで自動
 *   npx kamox electron          # 従来通り手動起動する場合は不要
 *
 * 環境変数はそのまま子プロセスへ引き継ぐ:
 *   KAMOX_E2E_SPEECHCPP / SPEECH_CPP_PATH / KOENOTE_E2E_SAVE_DIR /
 *   KAMOX_E2E_KEEP / KAMOX_E2E_SOURCE / KAMOX_E2E_SEPARATE / KAMOX_PORT
 *
 * CI（self-hosted runner）でもローカルでもこの1コマンドで完結する。
 */
import { spawn, execSync } from 'node:child_process'

const PORT = process.env.KAMOX_PORT ?? '3000'
const STATUS_URL = `http://localhost:${PORT}/status`
const BOOT_TIMEOUT_MS = 180_000 // kamox が buildCommand(npm run build)を走らせる分長め

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** KamoX が応答を返すまで待つ（0=ready, 1=timeout） */
async function waitForKamox() {
  const deadline = Date.now() + BOOT_TIMEOUT_MS
  while (Date.now() < deadline) {
    try {
      const res = await fetch(STATUS_URL, { signal: AbortSignal.timeout(5000) })
      if (res.ok) return true
    } catch {
      // まだ listen していない
    }
    await sleep(2000)
  }
  return false
}

/** Windows はプロセスツリーごと taskkill するのが確実 */
function killTree(child) {
  if (!child?.pid) return
  try {
    if (process.platform === 'win32') {
      execSync(`taskkill /pid ${child.pid} /f /t`, { stdio: 'ignore' })
    } else {
      child.kill('SIGTERM')
    }
  } catch {
    // 既に終了している
  }
}

async function main() {
  console.log(`[e2e-run] kamox electron を起動します（port ${PORT}）`)
  const kamox = spawn('npx', ['kamox', 'electron'], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: process.env
  })

  let kamoxExited = false
  kamox.on('exit', () => {
    kamoxExited = true
  })

  // process.exit は finally を実行しないため、終了コードを変数で持ち出して
  // cleanup 後に exit する
  let exitCode = 1
  try {
    const ready = await waitForKamox()
    if (!ready) {
      console.error(`[e2e-run] KamoX が ${BOOT_TIMEOUT_MS / 1000}秒以内に応答しませんでした`)
      exitCode = 2
      return
    }
    if (kamoxExited) {
      console.error('[e2e-run] KamoX が起動直後に終了しました')
      exitCode = 2
      return
    }
    console.log('[e2e-run] KamoX 応答確認 — E2E を開始します')

    const e2e = spawn(process.execPath, ['scripts/kamox-e2e.mjs'], {
      stdio: 'inherit',
      env: process.env
    })
    exitCode = await new Promise((resolve) => {
      e2e.on('exit', (code) => resolve(code ?? 1))
    })
  } finally {
    console.log('[e2e-run] KamoX / Electron を終了します')
    killTree(kamox)
    process.exit(exitCode)
  }
}

process.on('SIGINT', () => process.exit(130))
main().catch((error) => {
  console.error(`[e2e-run] ${error.message}`)
  process.exit(1)
})
