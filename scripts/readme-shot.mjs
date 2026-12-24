/**
 * readme-shot - README 用スクリーンショット撮影（実コンテンツ）
 *
 * PC 音声ソースで録音しながら tts-audio fixture をスピーカー再生し、
 * 実際の日本語文字起こしが載った画面を撮影する。
 *
 * 前提: 別ターミナルで `npx kamox electron` が起動済みであること。
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const PORT = process.env.KAMOX_PORT ?? '3000'
const BASE = `http://localhost:${PORT}`
const OUT_DIR = path.resolve('scripts/visual-check/shots-readme')
const FIXTURES = ['02-news', '01-daily', '08-colloquial'].map((n) =>
  path.resolve(`tests/fixtures/tts-audio/${n}.mp3`)
)
const RECORD_SECONDS = 30

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function api(p, method = 'GET', body, timeoutMs = 10_000) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(`${BASE}${p}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal
    })
    return JSON.parse(await res.text())
  } finally {
    clearTimeout(timer)
  }
}

async function element(selector, action, value, timeoutMs = 15_000) {
  const res = await api('/playwright/element', 'POST', { selector, action, timeout: timeoutMs }, timeoutMs + 5000)
  if (!res.success) throw new Error(`${selector} ${action} 失敗: ${res.error}`)
  return res.data ?? true
}

async function domContains(needle) {
  const ui = await api('/check-ui', 'POST', {}, 25_000)
  return (ui.data?.dom?.html ?? '').includes(needle)
}

async function screenshot(name) {
  const ui = await api('/check-ui', 'POST', {}, 25_000)
  const s = ui.data?.screenshot
  if (!s) throw new Error('screenshot なし')
  const src = fs.existsSync(s) ? s : path.resolve('.kamox/screenshots', s)
  const dest = path.join(OUT_DIR, name)
  fs.copyFileSync(src, dest)
  console.log(`SHOT ${name} <- ${src}`)
  return ui
}

/** PowerShell MediaPlayer で mp3 を順次再生（録音と並行して走らせる） */
function playFixtures() {
  const list = FIXTURES.map((f) => `'${f.replace(/'/g, "''")}'`).join(',')
  const ps = `
Add-Type -AssemblyName presentationCore
$files = @(${list})
foreach ($f in $files) {
  $player = New-Object System.Windows.Media.MediaPlayer
  $player.Open([Uri]::new($f))
  Start-Sleep -Milliseconds 800
  $player.Play()
  while ($player.Position -lt $player.NaturalDuration.TimeSpan) { Start-Sleep -Milliseconds 300 }
  $player.Close()
}
`
  return spawn('powershell', ['-NoProfile', '-Command', ps], { stdio: 'ignore' })
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true })

  // 1. 初期画面を撮影
  await sleep(1000)
  await screenshot('01-home.png')
  console.log('home shot done')

  // 2. 音源選択（空状態 or メニュー）
  const emptyStart = await domContains('data-testid="new-conversation-empty"')
  console.log(`empty state: ${emptyStart}`)
  if (emptyStart) {
    await element('[data-testid="empty-source-desktop"]', 'click', undefined, 8000).catch((e) => console.log('src click warn:', e.message))
    await sleep(500)
  } else {
    await element('[data-testid="new-conversation-menu"]', 'click', undefined, 10000).catch((e) => console.log('menu warn:', e.message))
    await sleep(800)
    await element('.srcmenu-item >> nth=1', 'click', undefined, 8000).catch((e) => console.log('srcmenu warn:', e.message))
    await sleep(500)
  }

  // 3. 録音開始と同時に音声再生
  console.log('start recording + playback')
  const player = playFixtures()
  await sleep(1200) // 再生が先に始まるよう少し待つ
  if (emptyStart) {
    await element('[data-testid="new-conversation-empty"]', 'click')
  } else {
    await element('[data-testid="new-conversation"]', 'click')
  }
  await sleep(RECORD_SECONDS * 1000)
  await element('[data-testid="stop-recording"]', 'click', undefined, 20000)
  console.log('recording stopped')

  // 4. 文字起こし完了待ち（DOM に本文テキストが出るまで）
  const deadline = Date.now() + 90_000
  let done = false
  while (Date.now() < deadline) {
    if (await domContains('経済対策')) { done = true; break }
    await sleep(3000)
  }
  console.log(`transcription visible: ${done}`)
  await sleep(2000)
  player.kill()

  // 5. 会話画面を撮影
  await screenshot('02-conversation.png')

  console.log('DONE')
  process.exit(0)
}

main().catch((e) => {
  console.error('FAILED:', e.message)
  process.exit(1)
})
