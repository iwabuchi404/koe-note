const BASE = 'http://localhost:3201'
async function api(ep, method = 'GET', body) {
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
function xh(html) {
  const m = html.match(/class="xsection-body"[^>]*style="[^"]*height:\s*(\d+)px/)
  return m ? parseInt(m[1]) : null
}
const h0 = xh(await dom())
console.log('height before:', h0)
// 推定座標でドラッグ: 複数 y 候補を試す
for (const y of [648, 645, 651]) {
  await api('/playwright/mouse', 'POST', { action: 'move', x: 950, y })
  await api('/playwright/mouse', 'POST', { action: 'down' })
  await api('/playwright/mouse', 'POST', { action: 'move', x: 950, y: y + 50 })
  await api('/playwright/mouse', 'POST', { action: 'up' })
  await sleep(400)
  const h1 = xh(await dom())
  if (h1 !== h0) {
    console.log(`PASS: y=${y} でハンドルにヒット height ${h0} -> ${h1}`)
    process.exit(0)
  }
  console.log(`y=${y}: 変化なし`)
}
console.log('FAIL: ハンドルを捉えられなかった')
