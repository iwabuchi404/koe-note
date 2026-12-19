// ペインリサイズのドラッグテスト
const BASE = 'http://localhost:3201'
async function api(ep, method = 'GET', body, timeout = 15000) {
  const res = await fetch(`${BASE}${ep}`, {
    method, headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
  return res.json()
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function dom() {
  const ui = await api('/check-ui', 'POST', {}, 25000)
  return ui.data?.dom?.html ?? ''
}
function colsOf(html) {
  const m = html.match(/class="cols"[^>]*style="[^"]*grid-template-columns:\s*([^";]+)/)
    ?? html.match(/grid-template-columns:\s*([^";]+)[^"]*"[^>]*class="cols"/)
  // style 属性内のパターンを広く探す
  const m2 = html.match(/grid-template-columns:\s*([0-9px .fr]+)/)
  return m?.[1] ?? m2?.[1] ?? null
}
const before = colsOf(await dom())
console.log('before:', before)

// 左ペインのハンドル: x=leftW+3 程度。before から leftW を読む
const lw = before ? parseInt(before) : 230
const hx = lw + 3
// ドラッグで +80px
let r = await api('/playwright/mouse', 'POST', { action: 'drag', x: hx, y: 400, toX: hx + 80, toY: 400 })
console.log('drag left result:', r.success, r.error ?? '')
await sleep(600)
const after = colsOf(await dom())
console.log('after :', after)
console.log(before !== after ? 'PASS: 左ペイン幅が変化' : 'FAIL: 幅不変')

// セクションリサイズハンドル（展開セクション下端）
const html = await dom()
const xm = html.match(/class="(xresize[^"]*)"/)
console.log('xsection handle class:', xm?.[1] ?? 'なし')
