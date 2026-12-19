// 視覚検証: KamoX の実績API (/playwright/element, /check-ui) のみ使用
import fs from 'node:fs'
import path from 'node:path'
import { execSync } from 'node:child_process'

const BASE = process.env.KAMOX_URL ?? 'http://localhost:3201'
const OUT = path.resolve('scripts/visual-check/shots')
fs.mkdirSync(OUT, { recursive: true })

async function api(endpoint, method = 'GET', body, timeout = 15_000) {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), timeout)
  try {
    const res = await fetch(`${BASE}${endpoint}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    })
    return await res.json()
  } finally {
    clearTimeout(t)
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function shot(name) {
  const ui = await api('/check-ui', 'POST', {}, 25_000)
  const s = ui.data?.screenshot
  if (!s) { console.log(`[shot] ${name}: なし`); return }
  const src = fs.existsSync(s) ? s : path.resolve('.kamox/screenshots', s)
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, path.join(OUT, `${name}.png`))
    console.log(`[shot] ${name}.png`)
  } else console.log(`[shot] ${name}: パス不明 ${String(s).slice(0, 80)}`)
}

async function dom() {
  const ui = await api('/check-ui', 'POST', {}, 25_000)
  return ui.data?.dom?.html ?? ''
}
async function has(needle) { return (await dom()).includes(needle) }

async function click(selector, timeoutMs = 8000) {
  const res = await api('/playwright/element', 'POST', { selector, action: 'click', timeout: timeoutMs }, timeoutMs + 5000)
  if (!res.success) throw new Error(`${selector} click: ${res.error}`)
  return true
}
async function fill(selector, value) {
  const res = await api('/playwright/element', 'POST', { selector, action: 'fill', value, timeout: 8000 }, 13000)
  if (!res.success) throw new Error(`${selector} fill: ${res.error}`)
  return true
}
async function press(key) {
  await api('/playwright/keyboard', 'POST', { action: 'press', key })
}

const scenarios = process.argv.slice(2)
const run = (n) => scenarios.length === 0 || scenarios.includes(n)
const report = []
function check(name, ok, detail = '') {
  report.push({ name, ok, detail })
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`)
}

// S1: 初期状態
if (run('init')) {
  await sleep(1500)
  await shot('01-initial')
}

// S2: 録音開始→ライブ+左ペイン
if (run('record')) {
  try {
    await click('[data-testid="new-conversation-empty"]', 5000).catch(() => click('[data-testid="new-conversation"]'))
    await sleep(3500)
    const html = await dom()
    check('録音開始: ライブツールバー表示', html.includes('data-testid="live-toolbar"'))
    check('左ペイン: 録音バッジ表示', html.includes('data-testid="rec-badge"'))
    await shot('02-recording-live')
  } catch (e) { check('録音開始', false, String(e.message ?? e).slice(0, 100)) }
}

// S3: 録音中に過去会話へ切替
if (run('nav')) {
  try {
    const html = await dom()
    const count = (html.match(/data-testid="conversation-item"/g) ?? []).length
    console.log(`  会話アイテム数: ${count}`)
    if (count > 1) {
      await click('[data-testid="conversation-item"] >> nth=1')
      await sleep(1500)
      const h2 = await dom()
      check('過去会話選択でライブ非表示', !h2.includes('data-testid="live-toolbar"'))
      check('過去会話選択で録音バッジは左ペインに残存', h2.includes('data-testid="rec-badge"'))
      await shot('03-past-while-recording')
      await click('[data-testid="conversation-item"] >> nth=0')
      await sleep(1500)
      const h3 = await dom()
      check('録音セッションに戻るとライブ表示', h3.includes('data-testid="live-toolbar"'))
      await shot('04-back-to-live')
    } else console.log('  skip: 過去会話なし')
  } catch (e) { check('ナビゲーション分離', false, String(e.message ?? e).slice(0, 100)) }
}

// S4: アプリメニュー
if (run('menu')) {
  try {
    await click('[data-testid="app-menu"]')
    await sleep(500)
    const html = await dom()
    check('アプリメニュー表示', html.includes('data-testid="app-menu-popup"'))
    await shot('05-app-menu')
    // 幅チェック: DOM 内のメニューが全幅でないかはスクリーンショットで目視
    await click('[data-testid="app-menu-open-settings"]')
    await sleep(900)
    const h2 = await dom()
    check('設定モーダル表示', /settings|設定/.test(h2) && h2.includes('modal'))
    await shot('06-settings-modal')
    await press('Escape')
    await sleep(600)
    const h3 = await dom()
    if (h3.includes('class="smodal"') || h3.includes('settings-modal')) {
      // Escape で閉じない場合は閉じるボタンを探す
      await click('.smodal-close', 3000).catch(() => {})
      await sleep(400)
    }
  } catch (e) { check('アプリメニュー', false, String(e.message ?? e).slice(0, 100)) }
}

// S5: 録音停止→会話後ビュー
if (run('stop')) {
  try {
    await click('[data-testid="stop-recording"]', 15000)
    await sleep(4000)
    const html = await dom()
    check('停止後はライブ非表示', !html.includes('data-testid="live-toolbar"'))
    check('コンテキストペイン表示', html.includes('cblock') || html.includes('add-memo-block'))
    await shot('07-post-conversation')
  } catch (e) { check('録音停止', false, String(e.message ?? e).slice(0, 100)) }
}

// S6: コンテキストペイン操作
if (run('context')) {
  try {
    await click('[data-testid="add-memo-block"]')
    await sleep(600)
    const html = await dom()
    check('メモ編集エリア表示', /<textarea[^>]*class="[^"]*cmemo/.test(html) || html.includes('cmemo'))
    await shot('08-memo-editing')
    // テキスト入力して blur (検索欄クリックでフォーカス外す)
    await fill('.cblock.memo textarea, textarea.cmemo', '視覚検証メモ: テスト入力').catch(async () => {
      await fill('textarea >> nth=0', '視覚検証メモ: テスト入力')
    })
    await click('[data-testid="conversation-search"]', 5000).catch(() => press('Tab'))
    await sleep(800)
    await shot('09-memo-committed')
    // プレビュー展開
    const h2 = await dom()
    if (h2.includes('プレビュー')) {
      await click('button:has-text("プレビュー")', 5000).catch(() => console.log('  プレビューボタン click 失敗'))
      await sleep(700)
      const h3 = await dom()
      check('プレビュー展開', h3.includes('npreview') || h3.includes('xsection'))
      await shot('10-preview-expanded')
    }
  } catch (e) { check('コンテキストペイン', false, String(e.message ?? e).slice(0, 100)) }
}

// S7: ウィンドウリサイズ
if (run('resize')) {
  for (const [name, w, h] of [['small', 850, 620], ['large', 1600, 1000], ['mid', 1100, 750]]) {
    try {
      const out = execSync(`powershell -NoProfile -ExecutionPolicy Bypass -File scripts/visual-check/resize2.ps1 -W ${w} -H ${h}`, { encoding: 'utf-8' })
      console.log(`  [resize] ${name}: ${out.trim().split(String.fromCharCode(10)).pop()}`)
    } catch (e) { console.log(`  [resize] ${name} 失敗:`, String(e).slice(0, 120)) }
    await sleep(1200)
    await shot(`11-resize-${name}`)
  }
}

// S8: ペインハンドル
if (run('panes')) {
  const html = await dom()
  const handles = html.match(/class="[^"]*(resizer|divider|drag)[^"]*"/g) ?? []
  console.log('  リサイズハンドル候補:', handles.slice(0, 4).join(', ') || 'なし')
  await shot('12-final')
}

console.log('\n=== 結果 ===')
const fails = report.filter((r) => !r.ok)
console.log(`${report.length - fails.length} pass / ${fails.length} fail`)
for (const f of fails) console.log(`  FAIL: ${f.name} — ${f.detail}`)
