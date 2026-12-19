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
function xbodyHeight(html) {
  const m = html.match(/class="xsection-body"[^>]*style="[^"]*height:\s*(\d+)px/)
  return m ? parseInt(m[1]) : null
}
const html = await dom()
const h0 = xbodyHeight(html)
const testid = html.match(/data-testid="([a-z-]+-resize)"/)?.[1]
console.log('resize testid:', testid ?? 'なし', '| height before:', h0)
if (testid && h0 != null) {
  // ハンドルの位置を要素の bounding box から推定できないため、
  // xsection-body のスタイル高さとペイン位置から計算: 右ペインは幅270pxで右端、xは window-135 あたり
  // 代わりに要素セレクタで位置取得はできないのでマウスドラッグは右ペイン中央xで試行
  // innerWidth は 1100(mid) → 右ペイン x 範囲は 830..1100。中央 x≈965
  // ハンドル y: セクション下端。不明なので要素の中心を使うため playwright 経由で bounding を使う手段がない。
  // ここでは /playwright/element の drag アクションがあるか試す
  const r = await api('/playwright/element', 'POST', {
    selector: `[data-testid="${testid}"]`, action: 'drag', value: '0,60', timeout: 5000,
  }).catch((e) => ({ success: false, error: String(e) }))
  console.log('element drag:', r.success, (r.error ?? '').slice(0, 80))
  await sleep(500)
  const h1 = xbodyHeight(await dom())
  console.log('height after:', h1)
  if (h1 != null && h0 != null && h1 !== h0) console.log('PASS: セクション高さ変化')
  else console.log('要マウス座標ドラッグ（要素drag未対応の可能性）')
}
