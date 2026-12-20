// NS-1〜5 の実機視覚検証: ノートペインのコピーバー・▾メニュー・シート
import fs from 'node:fs'
import path from 'node:path'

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
  } else console.log(`[shot] ${name}: パス不明`)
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

const results = []
const check = (name, pass, note = '') => {
  results.push({ name, pass })
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${note ? ` — ${note}` : ''}`)
}

// アプリ起動待ち
for (let i = 0; i < 30; i++) {
  if (await has('data-testid=')) break
  await sleep(1000)
}

// 1. 会話一覧の最初の行を開く
try {
  await click('[data-testid="conversation-item"]', 15000)
  await sleep(2000)
} catch {
  // 空状態なら検証できない
  console.log('FAIL 会話行が開けない（一覧が空？）')
  process.exit(1)
}

// 2. ノートペインの新しい構成
check('見出しが「ノート」', await has('>ノート</h3>'))
check('コピーバー [AI用にコピー]', await has('data-testid="copy-for-ai"'))
check('▾ ボタン', await has('data-testid="copy-options-toggle"'))
check('ステータス行', await has('data-testid="copy-status"'))
check('旧要素なし: base-preset-select', !(await has('base-preset-select')))
check('旧要素なし: custom-prompt-toggle', !(await has('custom-prompt-toggle')))
check('ライブ印ボタンなし: mkbtn', !(await has('mkbtn')))
await shot('ns-1-note-pane')

// 3. ▾ メニューを開く
try {
  await click('[data-testid="copy-options-toggle"]')
  await sleep(800)
  check('▾ メニューに用途ラジオ', await has('data-testid="copy-preset-summary"'))
  check('▾ メニューに全文チェック', await has('data-testid="include-full-transcript"'))
  check('▾ メニューに指示を調整', await has('data-testid="open-prompt-sheet"'))
  await shot('ns-2-copy-menu')

  // 4. 用途変更 → ステータス反映
  await click('[data-testid="copy-preset-decisions"]')
  await sleep(600)
  check('用途変更がステータスに反映', await has('決定・TODO 抽出'))
  await shot('ns-3-preset-changed')

  // 5. プレビューシート
  await click('[data-testid="copy-options-toggle"]')
  await sleep(500)
  await click('[data-testid="open-preview-sheet"]')
  await sleep(800)
  check('プレビューシートが開く', await has('data-testid="copy-preview"'))
  check('シートはオーバーレイ(.xsheet)', await has('xsheet'))
  await shot('ns-4-preview-sheet')
  await click('[data-testid="preview-close"]')
  await sleep(500)
  check('シートが閉じる', !(await has('data-testid="copy-preview"')))

  // 6. 指示を調整シート
  await click('[data-testid="copy-options-toggle"]')
  await sleep(500)
  await click('[data-testid="open-prompt-sheet"]')
  await sleep(800)
  check('指示シートが開く', await has('data-testid="custom-prompt-input"'))
  await shot('ns-5-prompt-sheet')
  await click('[data-testid="custom-prompt-close"]')
} catch (e) {
  console.log(`FAIL 操作エラー: ${e.message}`)
}

const pass = results.filter((r) => r.pass).length
console.log(`\n=== ${pass}/${results.length} PASS ===`)
process.exit(results.every((r) => r.pass) ? 0 : 1)
