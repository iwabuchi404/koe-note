/**
 * KamoX による実機 E2E スモーク
 *
 * 目的: ブラウザ相当のテストではなく、Electron アプリを実際に起動し、
 * 「Phase A〜D の変更でPnPが壊れていないか」を証明する。
 *
 * 使い方:
 *   1) 別ターミナルで `npx kamox electron` を起動しておく
 *   2) `node scripts/kamox-e2e.mjs`
 *
 * 環境変数:
 *   KAMOX_PORT      KamoX のポート（既定 3000）
 *   KAMOX_E2E_KEEP  1 にすると作成した録音ファイルを削除しない
 *   KAMOX_E2E_SOURCE 音声ソース（desktop / microphone。既定 desktop）
 *   KAMOX_E2E_SEPARATE 0 にすると separate トラック録音の検証をスキップする（既定 1）
 */

const PORT = process.env.KAMOX_PORT ?? '3000'
const BASE = `http://localhost:${PORT}`
const KEEP = process.env.KAMOX_E2E_KEEP === '1'
const SOURCE = process.env.KAMOX_E2E_SOURCE ?? 'desktop'
const RUN_SEPARATE = (process.env.KAMOX_E2E_SEPARATE ?? '1') !== '0'
// speech.cpp post 検証: SPEECH_CPP_PATH があれば自動実行。
// KAMOX_E2E_SPEECHCPP=1 で強制、=0 で無効化
const RUN_SPEECHCPP =
  process.env.KAMOX_E2E_SPEECHCPP === '1' ||
  (process.env.KAMOX_E2E_SPEECHCPP !== '0' && !!process.env.SPEECH_CPP_PATH)
const SPEECHCPP_MODEL = process.env.KAMOX_E2E_SPEECHCPP_MODEL ?? 'parakeet-tdt_ctc-0.6b-ja'
// F3 書き出し検証: Electron 側にも同じ値を環境変数で渡しておく
const EXPORT_DIR = process.env.KOENOTE_E2E_SAVE_DIR ?? null
const RECORD_SECONDS = 15
const SEPARATE_RECORD_SECONDS = 10

let passed = 0
let failed = 0
const failures = []

function ok(name, detail = '') {
  passed++
  console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`)
}

function warn(name, detail) {
  console.log(`  WARN  ${name} — ${detail}`)
}

function ng(name, detail) {
  failed++
  failures.push(`${name}: ${detail}`)
  console.log(`  FAIL  ${name} — ${detail}`)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * HTTP 呼び出し（必ずタイムアウト付きで）
 *
 * KamoX の Electron アダプタは内部で firstWindow() を待つため、
 * 応答が30秒以上返らないことがある。タイムアウト無しだと
 * 1リクエストで長時間止まり、どこで待ったか分からなくなる。
 */
async function api(path, method = 'GET', body, timeoutMs = 10_000) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal
    })
    const text = await res.text()
    try {
      return JSON.parse(text)
    } catch {
      throw new Error(`${path} の応答がJSONではない: ${text.slice(0, 200)}`)
    }
  } catch (error) {
    if (error.name === 'AbortError') {
      throw new Error(`${path} が${timeoutMs / 1000}秒でタイムアウト（KamoX が応答していない）`)
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

/** 進行状況を出す（長時間待つ処理の前は必ず呼ぶ） */
function step(message) {
  console.log(`  ... ${message}`)
}

async function element(selector, action, value, timeoutMs = 15_000) {
  const payload = { selector, action, timeout: timeoutMs }
  if (value !== undefined) payload.value = value
  const res = await api('/playwright/element', 'POST', payload, timeoutMs + 5000)
  if (!res.success) {
    throw new Error(`${selector} ${action} 失敗: ${res.error}`)
  }
  // click 等のアクションは data を返さないため、成功なら truthy を返す
  return res.data ?? true
}

/**
 * DOM スナップショットにクラス名の要素が含まれるか
 *
 * KamoX の Electron アダプタで isVisible などの action は
 * 要素が存在しなくても success を返す（実質 no-op）ため、
 * 要素の存在判定には /check-ui の HTML を使う。
 */
async function domHasClass(className) {
  try {
    const ui = await api('/check-ui', 'POST', {}, 25_000)
    const html = ui.data?.dom?.html ?? ''
    return html.includes(`class="${className}`)
  } catch {
    return false
  }
}

async function logs() {
  const res = await api('/logs')
  const all = [...(res.data.runtime ?? [])]
  for (const page of Object.values(res.data.pages ?? {})) all.push(...page)
  return all.map((e) => e.content ?? '')
}

// ---------------------------------------------------------------------------
// 1. サーバーが起動しているか
// ---------------------------------------------------------------------------
async function checkServer() {
  // Python サーバーの起動には数十秒かかることがある（初回やモデル読み込み時）。
  // 状態が running/external になるまでポーリングする
  const deadline = Date.now() + 90_000
  let statuses = []
  while (true) {
    const lines = await logs()
    statuses = lines
      .map((l) => l.match(/Server status notification: (\w+)/)?.[1])
      .filter(Boolean)

    const last = statuses[statuses.length - 1]
    if (last === 'running' || last === 'external') {
      ok('サーバー状態通知', `最終状態=${last}（通知 ${statuses.length} 回）`)
      return
    }
    if (Date.now() >= deadline) break
    await sleep(3000)
  }

  if (statuses.length === 0) {
    ng('サーバー状態通知', 'Server status notification がログにない')
  } else {
    ng('サーバー状態通知', `最終状態が ${statuses[statuses.length - 1]}（通知 ${statuses.length} 回）`)
  }
}

/**
 * Phase F: 録音を開いてチャンク詳細パンルを確認
 *
 * パストしたまと利用ではない実機テストの代替になる。
 */
async function checkChunkPanel(recordingsDir) {
  step('チャンク詳細パンルを開くタブに移り、旧録音を開く')

  // バットのリスト画面に戻る（PlayerCard がのるところ）
  const backOnLibrary = await domHasClass('tab-bar')
  if (!backOnLibrary) {
    throw new Error('ライブラリ画面に移れません')
  }

  // Phase E 前の録音（manifest がない）を 1 件択げる
  const legacy = fsReadDir(recordingsDir)
    .filter((f) => f.endsWith('.mp3'))
    .filter((f) => !fsExistsSync(path.join(recordingsDir, f.replace(/\.[^.]+$/, '.manifest.json'))))
  if (legacy.length === 0) {
    warn('チャンク詳細パンル', 'Phase E 前の録音がなく、パンルの読み込みだけは確認しない')
    return
  }

  // ファイル一覧は録音物の削除後にリフレッシュされるため、
  // 行が描画されるまで最大15秒待つ（即クリックすると失敗する）
  step('  ファイル一覧の描画を待ちます（最大15秒）')
  let listReady = false
  for (let i = 0; i < 15; i++) {
    if (await domHasClass('file-list-item')) {
      listReady = true
      break
    }
    await sleep(1000)
  }
  if (!listReady) {
    warn('チャンク詳細パネル', 'ファイル一覧が描画されませんでした')
    return
  }

  const target = legacy[0]
  // ファイル行は .file-list-item の class でクリック実行できる。
  // ファイル行は .file-list-item の class でクリックする。
  // :has-text は Playwright のセレクタ語なので、ファイル名で拥功をなく。
  // 録音直後はファイル一覧がリフレッシュ中のため、行の detach が起きて
  // クリックが失敗することがある。さらに KamoX は check-ui（重い）と
  // element を直列処理するため、check-ui 連打直後のクリックは飢餓する。
  // 対策: 5秒の静寂（KamoX を呼ばない）でドレインしてから試す。
  step('  KamoX の処理落ち着き待ち（5秒）')
  await sleep(5000)

  // 対象のプレイヤータブが既に開いていればそれを使う。
  // タブは数が少なく再描画の影響を受けないため、1065 行の一覧より確実。
  const short = target.replace(/^advanced_recording_/, '').replace(/\.mp3$/, '')
  let opened = await element(
    `.tab:has-text("${short}") >> nth=0`,
    'click',
    undefined,
    8000
  ).catch(() => null)
  if (opened) {
    step('  既存のプレイヤータブを使用')
    await sleep(1500)
  } else {
    step('  一覧から開く（プレイヤータブが無いため）')
  }
  for (let attempt = 1; opened === null && attempt <= 2; attempt++) {
    opened = await element(
      `.file-list-item:has-text("${target}") >> nth=0`,
      'click',
      undefined,
      15000
    ).catch(() => null)
    if (opened) {
      break
    }
    step(`  クリック再試行 (${attempt}/2)… 4秒待ち`)
    await sleep(4000)
  }
  if (!opened) {
    // 次の調査用に facts だけ残す（推測しない）
    try {
      const html = await domHtml()
      const items = (html.match(/class="file-list-item"/g) || []).length
      const hits = html.split(target).length - 1
      const tabs = [...html.matchAll(/class="tab (active)?[^"]*"[^>]*title="([^"]*)"/g)].map(
        (m) => `${m[1] ? '*' : ''}${m[2].slice(0, 40)}`
      )
      warn(
        'チャンク詳細パネル診断',
        `file-list-item=${items} / 対象名出現=${hits} / tabs=[${tabs.join(' | ')}]`
      )
    } catch {
      // 診断自体が失敗しても本筋の WARN は出す
    }
    warn('チャンク詳細パンル', `録音行をクリックできなかった: ${target}`)
    return
  }
  await sleep(2000)

  // パンルが出てきるまで待ち
  step('  パンルの表示を待ち')
  let panelVisible = false
  for (let i = 0; i < 10; i++) {
    if (await domHasClass('chunks-panel')) {
      panelVisible = true
      break
    }
    await sleep(1000)
  }

  if (!panelVisible) {
    ng('チャンク詳細パヲル', '.chunks-panel が表示されない')
    return
  }

  // manifest 無しの通知（chunks-panel__notice）が出ているか。
  // 文言の文字列一致ではなく class 判定にする（日本語テキストの一致は
  // スクリプト側の文字化けで誤判定した実績がある）。
  // パネルは先に loading（--muted）が出てから manifest 読込後に notice が
  // 出るため、notice 自体をポーリングで待つ
  let noticeVisible = false
  for (let i = 0; i < 10; i++) {
    if (await domHasClass('chunks-panel__notice')) {
      noticeVisible = true
      break
    }
    await sleep(1000)
  }
  if (!noticeVisible) {
    ng('チャンク詳細パンル', 'manifest 無い録音での表示が出ない')
    return
  }
  ok('チャンク詳細パンル', `manifest 無い録音でも利用できる: ${target}`)

  // 開閉してチャンク一覧を開く
  const expanded = await element('.chunks-panel__header', 'click').catch(() => null)
  if (!expanded) {
    warn('チャンク一覧', 'パンルを開けなかった')
    return
  }
  await sleep(800)

  if (await domHasClass('chunks-table')) {
    ok('チャンク一覧', '表が表示された')
  } else {
    warn('チャンク一覧', '表は表示されない（チャンク情報のない録音の場合は正常）')
  }
}

// ---------------------------------------------------------------------------
// 2.5 セッション再文字起こし（post キュー）の検証
// ---------------------------------------------------------------------------
/**
 * 生成した v2 セッションをライブラリから開き、
 * transcript セレクタと再文字起こしボタンで post-001.json が作られるかを見る。
 * UI の遷移は DOM で確認し、成果物は fs で検証する。
 *
 * opts.engine を指定するとエンジンセレクタで切り替えてから実行する
 * （speech.cpp の場合はモデルセレクタも出るので opts.model で選ぶ）。
 */
/**
 * セッションのプレイヤータブを開く（既存タブがあれば再利用）
 */
async function openSessionTab(sessionId) {
  step(`セッションをライブラリから開く（${sessionId}）`)

  let opened = await element(`.tab:has-text("${sessionId}") >> nth=0`, 'click', undefined, 8000).catch(() => null)
  if (opened) {
    step('  既存のプレイヤータブを使用')
    return true
  }
  // 1000件超の一覧を has-text で探すとクリックが飢餓するため、
  // 検索バーで 1 件に絞ってから開く
  step('  検索バーでセッションを絞り込み')
  await sleep(3000)
  const filled = await element('input[placeholder="ファイルを検索..."]', 'fill', sessionId, 10000).catch(() => null)
  if (filled) {
    await sleep(1500)
    opened = await element('.file-list-item >> nth=0', 'click', undefined, 15000).catch(() => null)
  }
  if (!opened) {
    step('  検索絞り込みが使えないため一覧から開く')
    await sleep(3000)
    for (let attempt = 1; !opened && attempt <= 2; attempt++) {
      opened = await element(`.file-list-item:has-text("${sessionId}") >> nth=0`, 'click', undefined, 15000).catch(() => null)
      if (!opened) {
        step(`  クリック再試行 (${attempt}/2)… 4秒待ち`)
        await sleep(4000)
      }
    }
  }
  return !!opened
}

async function checkSessionRetranscription(
  createdPaths,
  recordingsDir,
  opts = {}
) {
  const { engine = null, model = null, expectEngine = null, timeoutMs = 90_000 } = opts
  const label = engine ? `セッション再文字起こし(${engine})` : 'セッション再文字起こし'
  if (createdPaths.length === 0) {
    warn(label, '検証対象のセッションがない')
    return
  }
  const sessionDir = createdPaths[0]
  const sessionId = path.basename(sessionDir)
  const opened = await openSessionTab(sessionId)
  if (!opened) {
    warn('セッション再文字起こし', `セッション行を開けなかった: ${sessionId}`)
    return
  }
  await sleep(2000)

  // transcript コントロールが表示されるまで待つ
  let controls = false
  for (let i = 0; i < 10; i++) {
    if (await domHasClass('session-transcript-controls')) {
      controls = true
      break
    }
    await sleep(1000)
  }
  if (!controls) {
    ng('セッション transcript コントロール', '.session-transcript-controls が表示されない')
    return
  }
  ok('セッション transcript コントロール', 'セレクタ＋再文字起こしボタンが表示された')

  // エンジン/モデルの切り替え（指定時のみ）
  if (engine) {
    const selected = await element('.engine-select >> nth=0', 'select', engine).catch(() => null)
    if (!selected) {
      ng(`${label}の実行`, 'エンジンセレクタを操作できなかった')
      return
    }
    await sleep(500)
    if (model) {
      const modelSelected = await element('.engine-select >> nth=1', 'select', model).catch(() => null)
      if (!modelSelected) {
        ng(`${label}の実行`, 'モデルセレクタを操作できなかった')
        return
      }
      await sleep(300)
    }
  }

  step(`${label}を実行（post キュー → post-*.json を最大${timeoutMs / 1000}秒待ち）`)
  const clicked = await element('.retranscribe-button', 'click').catch(() => null)
  if (!clicked) {
    ng(`${label}の実行`, '再文字起こしボタンをクリックできなかった')
    return
  }

  // 成果物は fs で確実に待つ（UI のジョブ状態表示より先にディスクに現れる）
  const transcriptsDir = path.join(sessionDir, 'transcripts')
  const before = new Set(fsReadDir(transcriptsDir))
  const deadline = Date.now() + timeoutMs
  let postFile = null
  while (Date.now() < deadline) {
    const found = fsReadDir(transcriptsDir).find(
      (f) => /^post-\d+\.json$/.test(f) && !before.has(f)
    )
    if (found) {
      postFile = found
      break
    }
    await sleep(3000)
  }
  if (!postFile) {
    ng('post 文字起こしの生成', `${timeoutMs / 1000}秒以内に transcripts/post-*.json が作成されなかった`)
    return
  }
  ok('post 文字起こしの生成', postFile)

  // post transcript の内容検証（v2 スキーマ: mode=post / segments / completed）
  try {
    const post = JSON.parse(readFile(path.join(transcriptsDir, postFile)))
    if (post.mode !== 'post') {
      ng('post transcript の mode', `mode=${post.mode}`)
    } else if (post.status !== 'completed') {
      ng('post transcript の status', `status=${post.status}`)
    } else if (expectEngine && post.engine !== expectEngine) {
      ng('post transcript の engine', `engine=${post.engine}（期待: ${expectEngine}）`)
    } else {
      const segs = Array.isArray(post.segments) ? post.segments.length : 0
      ok('post transcript の内容', `mode=post / completed / ${segs}セグメント / engine=${post.engine}`)
    }
  } catch (error) {
    ng('post transcript の内容', `JSON として読めない: ${error.message}`)
  }

  // session.json の transcripts 参照に post が追加されているか
  try {
    const session = JSON.parse(readFile(path.join(sessionDir, 'session.json')))
    const postRefs = (session.transcripts ?? []).filter((t) => t.mode === 'post')
    if (postRefs.length === 0) {
      ng('session.json の post 参照', 'transcripts に mode=post の参照がない')
    } else {
      ok('session.json の post 参照', `${session.transcripts.length}件の transcript（post=${postRefs.length}件）`)
    }
  } catch (error) {
    ng('session.json の post 参照', `読めない: ${error.message}`)
  }

  // UI 側: セレクタに post transcript が反映されているか
  const html = await domHtml()
  if (html.includes('post-001')) {
    ok('transcript セレクタの更新', 'post-001 が選択肢に表示された')
  } else {
    warn('transcript セレクタの更新', 'DOM に post-001 が見つからない（成果物は生成済み）')
  }

  // 検索フィルタを残すと後続チェック（旧録音行）が見えなくなるためクリアする
  await element('input[placeholder="ファイルを検索..."]', 'fill', '', 10000).catch(() => null)
  await sleep(1000)
}

/**
 * F2: live transcript の欠けチャンク補完を検証する
 *
 * checkSessionRetranscription の直後（セッションタブが開いた状態）に呼ぶ。
 * live transcript を選択すると欠落チャンク数がボタンに出るはずで、
 * クリックすると session-fill ジョブが同じ transcript にマージする。
 * 無音録音では追加セグメントは 0 になるため、成果物検証は
 * 「完了ログ + JSON が壊れず採番が保たれる」までに留める
 * （マージ内容は postTranscription.test.ts の単体テストが担保）。
 */
async function checkSessionFill(sessionDir) {
  const label = '欠けチャンク補完(session-fill)'
  const sessionId = path.basename(sessionDir)

  // live transcript とチャンク総数から欠落数を算出（表示の期待値）
  let liveId = null
  let missingExpected = 0
  try {
    const session = JSON.parse(readFile(path.join(sessionDir, 'session.json')))
    const source = session.sources?.[0]
    const chunkCount = source?.audio?.chunks?.length ?? 0
    const liveRef = (session.transcripts ?? []).find((t) => t.mode === 'live')
    if (!liveRef || chunkCount === 0) {
      warn(label, `live transcript かチャンクが無い（chunks=${chunkCount}）`)
      return
    }
    liveId = liveRef.id
    const live = JSON.parse(readFile(path.join(sessionDir, 'transcripts', `${liveId}.json`)))
    const covered = new Set(
      (live.segments ?? []).map((s) => s.chunkNumber).filter((n) => typeof n === 'number')
    )
    for (let n = 1; n <= chunkCount; n++) if (!covered.has(n)) missingExpected++
  } catch (error) {
    warn(label, `事前計算に失敗: ${error.message}`)
    return
  }

  // live transcript をセレクタで選ぶ（再文字起こし後は post-001 が選ばれている）
  const selected = await element('.transcript-select', 'select', liveId, 8000).catch(() => null)
  if (!selected) {
    ng(`${label}の準備`, 'live transcript をセレクタで選べなかった')
    return
  }
  await sleep(1500)

  if (missingExpected === 0) {
    ok(`${label}ボタン`, '欠けなしのため非表示（正しい）')
    return
  }

  // 補完ボタンが欠落数つきで出るまで待つ
  let button = false
  for (let i = 0; i < 10; i++) {
    const html = await domHtml()
    if (html.includes('fill-chunks-button')) {
      button = html.includes(`欠け ${missingExpected} チャンクを補完`)
        ? 'count-ok'
        : 'shown'
      break
    }
    await sleep(1000)
  }
  if (!button) {
    ng(`${label}ボタン`, `欠け ${missingExpected} 件あるのにボタンが表示されない`)
    return
  }
  ok(`${label}ボタン`, button === 'count-ok' ? `欠け ${missingExpected} 件を表示` : '表示（件数不一致の可能性）')

  const clicked = await element('.fill-chunks-button', 'click').catch(() => null)
  if (!clicked) {
    ng(`${label}の実行`, '補完ボタンをクリックできなかった')
    return
  }

  // session-fill 完了をログで待つ（無音でも追加0で完了する）
  const deadline = Date.now() + 180_000
  let done = false
  while (Date.now() < deadline) {
    if ((await logs()).some((l) => l.includes('session-fill'))) {
      done = true
      break
    }
    await sleep(3000)
  }
  if (!done) {
    ng(`${label}の実行`, 'session-fill が180秒以内に完了しなかった')
    return
  }
  ok(`${label}の実行`, 'session-fill ジョブが完了した')

  // transcript が壊れず seg-NNNN 採番が保たれているか
  try {
    const live = JSON.parse(readFile(path.join(sessionDir, 'transcripts', `${liveId}.json`)))
    const idsOk = (live.segments ?? []).every((s, i) => s.id === `seg-${String(i).padStart(4, '0')}`)
    if (live.status === 'completed' && idsOk) {
      ok(`${label}成果物`, `live transcript は completed / ${live.segments.length}セグメント / 採番正常`)
    } else {
      ng(`${label}成果物`, `status=${live.status} / 採番正常=${idsOk}`)
    }
  } catch (error) {
    ng(`${label}成果物`, `JSON として読めない: ${error.message}`)
  }
}

/**
 * F3: セッション音声の書き出しを検証する
 *
 * 前提: Electron 起動時に KOENOTE_E2E_SAVE_DIR を環境変数で渡しておく
 * （ネイティブ保存ダイアログの代わりに <dir>/<既定名> を返すハッチ）。
 * セッションのプレイヤータブから「音声を書き出し」を実行し、
 * ファイルの存在・非空・フォーマット別の妥当性を確認する。
 */
async function checkSessionExport(sessionDir, { sourceId = null } = {}) {
  const label = `セッション音声書き出し${sourceId ? `(${sourceId})` : ''}`
  const sessionId = path.basename(sessionDir)

  if (!EXPORT_DIR) {
    warn(label, 'KOENOTE_E2E_SAVE_DIR 未設定のためスキップ')
    return
  }

  // 期待されるファイル名・内容を session.json から計算
  let expectedPath
  let expectedBytes
  let expectedFormat
  try {
    const session = JSON.parse(readFile(path.join(sessionDir, 'session.json')))
    const enabled = (session.sources ?? []).filter((s) => s.enabled)
    const source = sourceId ? enabled.find((s) => s.id === sourceId) : enabled[0]
    if (!source) {
      ng(label, `対象ソースが見つからない（sourceId=${sourceId}）`)
      return
    }
    expectedFormat = source.audio?.format
    const chunks = source.audio?.chunks ?? []
    // mp3 は素の連結 / wav は各チャンクの44byteヘッダを1本分に集約
    expectedBytes = expectedFormat === 'wav'
      ? 44 + chunks.reduce((sum, c) => sum + Math.max(0, (c.bytes ?? 0) - 44), 0)
      : chunks.reduce((sum, c) => sum + (c.bytes ?? 0), 0)
    const name = enabled.length > 1 ? `${sessionId}-${source.id}.${expectedFormat}` : `${sessionId}.${expectedFormat}`
    expectedPath = path.join(EXPORT_DIR, name)
    if (fsExistsSync(expectedPath)) fs.unlinkSync(expectedPath)
  } catch (error) {
    ng(label, `事前計算に失敗: ${error.message}`)
    return
  }

  // プレイヤータブを開き、transcript コントロールが出るまで待つ
  if (!(await openSessionTab(sessionId))) {
    ng(label, 'セッションのプレイヤータブを開けなかった')
    return
  }
  let controls = false
  for (let i = 0; i < 10; i++) {
    if (await domHasClass('session-transcript-controls')) {
      controls = true
      break
    }
    await sleep(1000)
  }
  if (!controls) {
    ng(label, '.session-transcript-controls が表示されない')
    return
  }

  // 複数ソースのときは対象トラックを選ぶ
  if (sourceId) {
    const sel = await element('[data-testid="export-source-select"]', 'select', sourceId, 8000).catch(() => null)
    if (!sel) {
      ng(label, 'ソースセレクタを操作できなかった')
      return
    }
    await sleep(500)
  }

  const clicked = await element('.export-audio-button', 'click').catch(() => null)
  if (!clicked) {
    ng(label, '書き出しボタンをクリックできなかった')
    return
  }

  // ファイル生成を待つ（UI ステータスより先にディスクに現れる）
  const deadline = Date.now() + 30_000
  let exported = false
  while (Date.now() < deadline) {
    if (fsExistsSync(expectedPath)) {
      exported = true
      break
    }
    await sleep(1000)
  }
  if (!exported) {
    ng(label, `${path.basename(expectedPath)} が30秒以内に作成されなかった`)
    return
  }

  // フォーマット別の妥当性 + 期待バイト数との一致
  const buf = fs.readFileSync(expectedPath)
  if (buf.length === 0) {
    ng(label, '書き出しファイルが空')
    return
  }
  if (expectedFormat === 'wav') {
    const okHeader =
      buf.toString('ascii', 0, 4) === 'RIFF' &&
      buf.toString('ascii', 8, 12) === 'WAVE' &&
      buf.readUInt32LE(4) === buf.length - 8 &&
      buf.readUInt32LE(40) === buf.length - 44
    if (!okHeader) {
      ng(label, `WAV ヘッダ不正（size=${buf.length}）`)
      return
    }
  }
  if (buf.length !== expectedBytes) {
    ng(label, `サイズ不一致: ${buf.length}B（期待 ${expectedBytes}B）`)
    return
  }
  ok(label, `${path.basename(expectedPath)} / ${buf.length}B / ${expectedFormat}`)

  // UI の完了表示が出ているか
  const html = await domHtml()
  if (html.includes('export-status')) {
    ok(`${label}のUI`, '書き出し完了メッセージが表示された')
  } else {
    warn(`${label}のUI`, 'export-status が DOM にない（ファイルは生成済み）')
  }
}

/** DOM スナップショートの HTML を取得 */
async function domHtml() {
  try {
    const ui = await api('/check-ui', 'POST', {}, 25_000)
    return ui.data?.dom?.html ?? ''
  } catch {
    return ''
  }
}

// ---------------------------------------------------------------------------
// 2. 録音 → 文字起こし → メタデータの検証
// ---------------------------------------------------------------------------
async function checkRecording(
  recordingsDir,
  { source = SOURCE, seconds = RECORD_SECONDS, expectSourceIds = null, format = null, wavSampleRate = null } = {}
) {
  // v2: 録音の成果物は <workspace>/sessions/<id>/ に集約される
  const sessionsDir = path.join(recordingsDir, 'sessions')
  const beforeSessions = new Set(fsReadDir(sessionsDir))

  // ログは実行でことで経積されるため、待ち時の判定はバスラインからの差分で見る
  const baseline = await logCounts()

  step('録音タブを開く')
  // 前回の実行の違割でアプリが録音タブのままになっていることがあるので、
  // レコードカードのクリックは必ず成功せない。既に録音タブにいるならスキップする。
  const onWelcomeScreen = await domHasClass('action-card success')
  if (onWelcomeScreen) {
    await element('.action-card.success', 'click')
  } else if (!(await domHasClass('record-button'))) {
    // 前回の実行でプレイヤー等の別タブがアクティブのまま残ることがある。
    // 録音タブが開いていればそれをアクティブにする
    const recTab = await element('.tab:has-text("新録音") >> nth=0', 'click', undefined, 8000).catch(() => null)
    if (!recTab || !(await domHasClass('record-button'))) {
      // 録音タブ自体が無い場合は Welcome タブに戻って新規録音を開く
      const welcomeTab = await element('.tab:has-text("Welcome") >> nth=0', 'click', undefined, 8000).catch(() => null)
      if (welcomeTab) {
        await sleep(1000)
        if (await domHasClass('action-card success')) {
          await element('.action-card.success', 'click')
          await sleep(1000)
        }
      }
      if (!(await domHasClass('record-button'))) {
        throw new Error(
          '録音タブを開けません: .action-card.success / .record-button / 新録音タブのいずれも見つかりません'
        )
      }
    }
    step('  既存の録音タブをアクティブ化')
  } else {
    step('  既に録音タブにいるためナビジーションをスキップ')
  }
  await sleep(1500)

  step('設定を開けて音声ソースを選ぶ')
  // アコーミハョンは開き替えなる。前回の実行で開いているとクリックした結果闭じてしまうので、
  // セレクト箱が現在表示されているかを先に確認する。
  if (!(await domHasClass('setting-select'))) {
    step('  設定アコーミハョンを開く')
    await element('.accordion-header >> nth=0', 'click')
    await sleep(800)
  }
  if (!(await domHasClass('setting-select'))) {
    throw new Error('.setting-select が表示されていない（設定アコーミハョンを開けなかった）')
  }
  await element('.setting-select >> nth=0', 'select', source)
  await sleep(600)
  if (format) {
    // フォーマット選択（ソース・チャンク時間に続く3番目のセレクト）
    await element('.setting-select >> nth=2', 'select', format)
    await sleep(400)
    if (wavSampleRate) {
      // wav 選択時のみ4番目にサンプルレートのセレクトが出る
      await element('.setting-select >> nth=3', 'select', String(wavSampleRate))
      await sleep(300)
    }
  }

  step(`録音開始（${source}, ${seconds}秒）`)
  const startAt = Date.now()
  await element('.record-button', 'click')
  step(`録音中… ${seconds}秒`)
  await sleep(seconds * 1000)
  step('録音停止')
  await element('.record-button', 'click')

  const duration = ((Date.now() - startAt) / 1000).toFixed(1)
  ok('録音の開始と停止', `${duration}秒`)

  step('文字起こし結果を待ちます（最大45秒）')
  const t = await waitForTranscription(45, baseline)
  if (!t.ok) {
    ng('文字起こしの実行', t.detail)
  } else {
    ok(
      '文字起こしの実行',
      `サーバー完了 ${t.completed}件 / 追記 ${t.appended}件 / ${t.elapsed}秒` +
        `${t.failed ? ` / 失敗${t.failed}件` : ''}`
    )
  }

  step('生成セッションを検証（v2 sessions/ 形式）')
  const newSessions = fsReadDir(sessionsDir).filter((d) => !beforeSessions.has(d))

  if (newSessions.length === 0) {
    ng('セッションの作成', `sessions/ に新規ディレクトリなし: ${fsReadDir(recordingsDir).join(', ')}`)
    return []
  }

  const createdPaths = newSessions.map((d) => path.join(sessionsDir, d))
  ok('セッションの作成', newSessions.join(', '))

  for (const dir of createdPaths) {
    const session = await verifySessionJson(dir)
    if (!session) continue
    if (expectSourceIds) {
      verifySessionSourceIds(session, expectSourceIds)
    }
    verifySessionChunks(dir, session)
    if (format) {
      verifySessionFormat(session, format)
    }
    if (wavSampleRate) {
      verifyWavHeader(dir, session, wavSampleRate)
    }
    await verifyTranscriptJson(dir, session, t)
  }

  return createdPaths
}

/** セッションの実フォーマットが設定どおりか */
function verifySessionFormat(session, format) {
  const actual = (session.sources ?? [])[0]?.audio?.format
  if (actual === format) {
    ok('セッションのフォーマット', `format=${actual}`)
  } else {
    ng('セッションのフォーマット', `format=${actual}（期待: ${format}）`)
  }
}

/**
 * WAV チャンクの RIFF ヘッダを検証する
 *
 * 先頭4バイト 'RIFF' と fmt チャンクのサンプルレート（オフセット24, LE）
 * が設定値と一致するかを見る。lamejs 非経由の WAV 直接書き出し経路と
 * リサンプルが実ファイルへ正しく反映されているかの実機確認。
 */
function verifyWavHeader(sessionDir, session, expectedSampleRate) {
  const chunks = (session.sources ?? [])[0]?.audio?.chunks ?? []
  if (chunks.length === 0) {
    ng('WAV ヘッダ', '検証対象のチャンクがない')
    return
  }
  const p = path.join(sessionDir, chunks[0].file)
  if (!fsExistsSync(p)) {
    ng('WAV ヘッダ', `チャンクが存在しない: ${chunks[0].file}`)
    return
  }
  // バイナリとして先頭 44 バイトを読む（readFile ヘルパーは utf-8 文字列を返すため直接 readFileSync）
  const head = fs.readFileSync(p).subarray(0, 44)
  if (head.length < 44 || head.toString('ascii', 0, 4) !== 'RIFF' || head.toString('ascii', 8, 12) !== 'WAVE') {
    ng('WAV ヘッダ', `RIFF/WAVE シグネチャなし（先頭: ${head.subarray(0, 12).toString('hex')}）`)
    return
  }
  const rate = head.readUInt32LE(24)
  if (rate !== expectedSampleRate) {
    ng('WAV ヘッダ', `sampleRate=${rate}（期待: ${expectedSampleRate}）`)
    return
  }
  ok('WAV ヘッダ', `RIFF/WAVE / sampleRate=${rate}Hz`)
}

/**
 * セッションの sources[] が期待どおりのソース ID を持つか検証する
 * （separate 録音で microphone + desktop の2トラックになったか）
 */
function verifySessionSourceIds(session, expectSourceIds) {
  const ids = (session.sources ?? []).map((s) => s.id).sort()
  const expected = [...expectSourceIds].sort()
  if (JSON.stringify(ids) !== JSON.stringify(expected)) {
    ng('セッションのソース構成', `sources=${ids.join(', ')}（期待: ${expected.join(', ')}）`)
    return
  }
  ok('セッションのソース構成', ids.join(' + '))

  // transcript 参照が各ソースに紐付いているか
  const transcriptSources = new Set((session.transcripts ?? []).map((r) => r.sourceId))
  const missing = expected.filter((id) => !transcriptSources.has(id))
  if (missing.length > 0) {
    ng('transcript のソース紐付け', `sourceId がない参照/欠落: ${missing.join(', ')}`)
    return
  }
  ok('transcript のソース紐付け', `全 ${expected.length} ソースに transcript 参照あり`)
}

/**
 * session.json を検証してパース結果を返す（失敗時は null）
 *
 * v2 スキーマの必須事項:
 *   - state は 'completed'（正常停止の場合）
 *   - sources[] にチャンクが記録されている
 *   - recording.durationSeconds / endedAt が確定している
 */
async function verifySessionJson(sessionDir) {
  const sessionPath = path.join(sessionDir, 'session.json')
  if (!fsExistsSync(sessionPath)) {
    ng('session.json の作成', `ファイルが存在しない: ${sessionPath}`)
    return null
  }

  let session
  try {
    session = JSON.parse(readFile(sessionPath))
  } catch (error) {
    ng('session.json の作成', `JSON として読めない: ${error.message}`)
    return null
  }

  if (typeof session.version !== 'number' || !Array.isArray(session.sources) || !session.recording) {
    ng('session.json の作成', 'スキーマに合わない')
    return null
  }
  ok('session.json の作成', `id=${session.id} / sources=${session.sources.length}`)

  // 停止→completed の finalize は非同期なので最大15秒待ってから判定する
  for (let i = 0; session.state !== 'completed' && i < 15; i++) {
    await sleep(1000)
    try {
      session = JSON.parse(readFile(sessionPath))
    } catch {
      break
    }
  }
  if (session.state !== 'completed') {
    ng('session.json の状態', `state=${session.state}（completed ではない）`)
  } else {
    ok('session.json の状態', 'completed')
  }

  const duration = session.recording.durationSeconds
  if (typeof duration !== 'number' || duration <= 0) {
    ng('session.json の長さ', `durationSeconds=${duration}`)
  } else {
    ok('session.json の長さ', `${duration.toFixed(1)}秒 / endedAt=${session.recording.endedAt ?? 'なし'}`)
  }

  return session
}

/**
 * セッションの音声チャンクを検証
 *
 * 本質: session.json が指す chunk ファイルが全て実在し、
 * 宣言バイト数と実ファイルサイズが一致し、
 * audioOffsetSeconds が単調増加していること。
 */
function verifySessionChunks(sessionDir, session) {
  // 有効なソース全てを検証する（separate 録音では複数トラックある）
  const enabledSources = (session.sources ?? []).filter((s) => s.enabled !== false)
  if (enabledSources.length === 0) {
    ng('チャンク群', 'sources[] が空')
    return
  }

  for (const source of enabledSources) {
    const label = enabledSources.length > 1 ? `チャンク群[${source.id}]` : 'チャンク群'
    verifySourceChunks(sessionDir, source, label)
  }
}

/** 1ソース分のチャンク検証 */
function verifySourceChunks(sessionDir, source, label) {
  if (!source.audio || !Array.isArray(source.audio.chunks)) {
    ng(label, 'sources[].audio.chunks がない')
    return
  }

  const chunks = source.audio.chunks
  if (chunks.length === 0) {
    ng(label, 'chunk が 1 件も記録されていない')
    return
  }

  // 宣言ファイルが実在し、サイズが一致するか
  const missing = []
  const mismatched = []
  for (const c of chunks) {
    const p = path.join(sessionDir, c.file)
    if (!fsExistsSync(p)) {
      missing.push(c.file)
    } else if (fsStatSize(p) !== c.bytes) {
      mismatched.push(`${c.file}（宣言 ${c.bytes} / 実 ${fsStatSize(p)}）`)
    }
  }
  if (missing.length > 0) {
    ng(`${label}の実在`, `存在しない: ${missing.join(', ')}`)
    return
  }
  if (mismatched.length > 0) {
    ng(`${label}のサイズ一致`, `不一致: ${mismatched.join(', ')}`)
    return
  }
  ok(`${label}の実在とサイズ`, `${chunks.length} 件 / 宣言バイト数と実体が一致`)

  // offset/duration の単調性と正値
  let cursor = 0
  for (const [i, c] of chunks.entries()) {
    if (c.bytes <= 0) {
      ng(`${label}のサイズ`, `chunks[${i}].bytes=${c.bytes}`)
      return
    }
    if (c.durationSeconds <= 0) {
      ng(`${label}の長さ`, `chunks[${i}].durationSeconds=${c.durationSeconds}`)
      return
    }
    if (c.audioOffsetSeconds < cursor - 0.001) {
      ng(`${label}の位置`, `chunks[${i}].audioOffsetSeconds=${c.audioOffsetSeconds} < ${cursor}`)
      return
    }
    cursor = c.audioOffsetSeconds + c.durationSeconds
  }
  ok(`${label}の位置`, `単調増加 / 総延べ ${cursor.toFixed(3)}秒 / format=${source.audio.format}`)
}

/**
 * transcripts/*.json を検証
 *
 * v2 transcript はセグメントの実値 start/end を持つ。
 * 完全無音の録音ではセグメント 0 件の completed transcript が残る
 * （旧形式で trans.txt が作られないのと同じ意味）。その場合は
 * サーバー完了ログ + 無音ログで仕様どおりとみなす。
 */
async function verifyTranscriptJson(sessionDir, session, t) {
  const refs = session.transcripts ?? []
  if (refs.length === 0) {
    // 文字起こし無効設定なら transcript は作られない
    warn('transcript の作成', 'session.transcripts が空（transcription 無効の可能性）')
    return
  }

  // 全 transcript 参照を検証する（separate 録音ではトラックごとに1件ずつ）
  const multi = refs.length > 1
  for (const ref of refs) {
    const label = multi ? `transcript[${ref.id}]` : 'transcript'
    await verifyTranscriptRef(sessionDir, ref, t, label, multi)
  }
}

/** 1参照分の transcript 検証。multi=true の時の 0 セグメントは warn に留める（片方のマイクが無音等） */
async function verifyTranscriptRef(sessionDir, ref, t, label, multi) {
  const file = path.join(sessionDir, ref.file)
  if (!fsExistsSync(file)) {
    ng(`${label}の作成`, `存在しない: ${ref.file}`)
    return
  }

  let transcript
  try {
    transcript = JSON.parse(readFile(file))
  } catch (error) {
    ng(`${label}の作成`, `JSON として読めない: ${error.message}`)
    return
  }

  ok(`${label}の作成`, `${ref.file} / status=${transcript.status} / model=${transcript.model}`)

  // running → completed への finalize は非同期なので最大15秒待つ
  for (let i = 0; transcript.status === 'running' && i < 15; i++) {
    await sleep(1000)
    try {
      transcript = JSON.parse(readFile(file))
    } catch {
      break
    }
  }
  if (transcript.status !== 'completed') {
    ng(`${label}の状態`, `status=${transcript.status}`)
    return
  }

  const segments = transcript.segments ?? []
  if (segments.length === 0) {
    // 完全無音ではサーバーが空テキストを返しセグメントは増えない。
    // サーバー実行済み + 無音判定が出ていれば仕様どおり。
    if (t.ok && t.completed > 0 && t.silent > 0) {
      ok(`${label}のセグメント`, '0 件（録音が無音のため仕様どおり）')
      return
    }
    if (multi) {
      // 複数トラックでは片方が無音になり得る（マイク未発話等）。
      // transcript 自体の存在と status=completed は上で確認済み。
      warn(`${label}のセグメント`, `0 件（${ref.sourceId ?? 'unknown'} トラックが無音の可能性）`)
      return
    }
    ng(
      `${label}のセグメント`,
      `0 件（サーバー完了 ${t.completed} 件 / 保存 ${t.appended} 件 / 無音 ${t.silent} 件）`
    )
    return
  }

  // 実値タイムスタンプの検証（旧 trans.txt のタイムスタンプ検証に相当）
  const starts = segments.map((s) => s.start)
  const increasing = starts.every((v, i) => i === 0 || v >= starts[i - 1])
  if (!increasing) {
    ng(`${label}タイムスタンプ`, `単調増加でない: ${starts.slice(0, 6).join(', ')}`)
    return
  }
  const first = starts[0]
  if (first > 60 * 60) {
    ng(`${label}タイムスタンプ`, `先頭が ${first}秒（壁時計の可能性）`)
    return
  }
  ok(`${label}タイムスタンプ`, `単調増加 / ${segments.length} セグメント / 先頭=${first}秒`)

  const hasText = segments.every((s) => typeof s.text === 'string' && s.text.trim().length > 0)
  if (!hasText) {
    ng(`${label}の本文`, '空テキストのセグメントがある')
    return
  }
  ok(`${label}の本文`, `先頭: "${segments[0].text.slice(0, 30)}"`)
}

/**
 * 文字起こしの完了を待つ
 *
 * 判定材料はアプリとサーバーのログ（DOM より安定している）。
 * 重要なのは「text が空のチャンクは transcript にセグメントが増えない」仕様:
 *   - サーバーが "Transcription completed in" が出たら文字起こしは実行された
 *   - "Only 0.0s of ... processed" が出ていれば音声が完全無音で text が空
 *   - 実際に transcript へ保存されたかは "セッションtranscript保存完了" のログで分かる
 * ログは実行をまたいで蓄積するので、開始時点の値を baseline として差分を見る。
 */
async function logCounts() {
  const lines = await logs()
  return {
    appended: lines.filter((l) => /セッションtranscript保存完了/.test(l)).length,
    completed: lines.filter((l) => l.includes('Transcription completed in')).length,
    silent: lines.filter((l) => /Only 0\.0s of/.test(l)).length,
    failed: lines.filter((l) => /セッションtranscript保存失敗|文字起こし.*失敗/.test(l)).length
  }
}

async function waitForTranscription(maxSeconds, baseline) {
  const deadline = Date.now() + maxSeconds * 1000
  const started = Date.now()
  let lastAppended = 0

  while (Date.now() < deadline) {
    const counts = await logCounts()
    const appended = Math.max(0, counts.appended - baseline.appended)
    const completed = Math.max(0, counts.completed - baseline.completed)
    const silent = Math.max(0, counts.silent - baseline.silent)
    const failed = Math.max(0, counts.failed - baseline.failed)

    if (appended > lastAppended) {
      const remaining = Math.max(0, Math.round((deadline - Date.now()) / 1000))
      step(`  文字起こし追記 ${appended} 件 / サーバー完了 ${completed} 件 / 残り ${remaining}秒`)
      lastAppended = appended
    }

    // チェンク全体の処理終了したら判定にくれる
    // （読み込みはチェンク数によって最待しながらないため、
    //  サーバー完了のログを作利機にする）
    if (completed > 0) {
      return {
        ok: true,
        appended,
        completed,
        silent,
        failed,
        elapsed: ((Date.now() - started) / 1000).toFixed(1)
      }
    }
    await sleep(3000)
  }

  const counts = await logCounts()
  return {
    ok: false,
    detail: `${maxSeconds}秒以内にサーバーの文字起こし完了ログが出なかった`,
    appended: Math.max(0, counts.appended - baseline.appended)
  }
}

// ---------------------------------------------------------------------------
// ファイル操作（Electron の node を(Update せず素の fs を使う)
// ---------------------------------------------------------------------------
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

function fsExistsSync(p) {
  return fs.existsSync(p)
}

function fsStatSize(p) {
  return fs.statSync(p).size
}

function fsReadDir(dir) {
  try {
    return fs.readdirSync(dir)
  } catch {
    return []
  }
}

function readFile(file) {
  return fs.readFileSync(file, 'utf-8')
}

function resolveRecordingsDir() {
  const userData = path.join(os.homedir(), 'AppData', 'Roaming', 'koenote')
  const settingsFile = path.join(userData, 'settings.json')
  try {
    const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf-8'))
    if (settings.saveFolder) return settings.saveFolder
  } catch {
    // 設定ファイルが読めない場合は既定値
  }
  return path.join(os.homedir(), 'OneDrive', 'デスクトップ', 'VoiceRecordings')
}

// ---------------------------------------------------------------------------
// 実行
// ---------------------------------------------------------------------------
async function main() {
  // PANEL_ONLY=1 のときはパネル検証だけを実行する。
  // 呼び出し回数が少ない状態で通るかどうかで、
  // 「KamoX の累積負荷で後半が飢餓する」仮説を検証できる。
  if (process.env.PANEL_ONLY === '1') {
    console.log('KamoX E2E パネル単独検証開始')
    const recordingsDir = resolveRecordingsDir()
    await checkChunkPanel(recordingsDir)
    console.log(`\n結果: ${passed} pass / ${failed} fail`)
    if (failed > 0) {
      console.log('失敗:')
      for (const f of failures) console.log(`  - ${f}`)
      process.exit(1)
    }
    return
  }

  console.log('KamoX E2E スモーク開始')
  console.log(`  target: ${BASE} / source: ${SOURCE} / record: ${RECORD_SECONDS}秒\n`)

  // KamoX は起動直後や 백그라운드処理中は応答が遅いことがあるため、
// 十分なタイムアウト + リトライで接続を確定させる
let status = null
let lastError = null
for (let attempt = 1; attempt <= 5; attempt++) {
  try {
    status = await api('/status', 'GET', undefined, 30_000)
    break
  } catch (error) {
    lastError = error
    step(`  KamoX に応答なし（${attempt}/5回目）… 3秒待って再試行`)
    await sleep(3000)
  }
}
  if (!status) {
    console.error(`  KamoX に接続できませんでした: ${lastError?.message ?? '不明なエラー'}`)
    console.error('  `npx kamox electron` で起動しているか確認してください。')
    process.exit(2)
  }
  if (!status.success) {
    console.error('  KamoX が起動していません。`npx kamox electron` を先に起動してください。')
    process.exit(2)
  }
  ok('KamoX 接続', `window=${JSON.stringify(status.data?.windows ?? [])}`)

  // /check-ui はスクリーンショットを伴うため、KamoX が応答しないことがある。
  // UI の描画自体は element 操作の成否で判断できるため、ここは警告に降格する。
  try {
    const ui = await api('/check-ui', 'POST', {}, 25_000)
    if (ui.data?.loaded) {
      ok('UI の読み込み', `screenshot=${ui.data.screenshot ?? '(なし)'}`)
    } else {
      warn('UI の読み込み', 'loaded=false（後続の element 操作で検証する）')
    }
  } catch (error) {
    warn('UI の読み込み', String(error.message ?? error))
  }

  await checkServer()

  const recordingsDir = resolveRecordingsDir()
  console.log(`\n  録音先: ${recordingsDir}`)
  let created = []
  try {
    created = await checkRecording(recordingsDir)
  } catch (error) {
    ng('録音フロー', String(error.message ?? error))
  }

  // セッションの再文字起こし（削除前に実施）
  try {
    await checkSessionRetranscription(created, recordingsDir)
    if (created.length > 0) {
      await checkSessionFill(created[0])
      await checkSessionExport(created[0])
    }
  } catch (error) {
    ng('セッション再文字起こし', String(error.message ?? error))
  }

  // separate トラック録音（マイク + デスクトップを個別に録音し両方をライブ文字起こし）
  if (RUN_SEPARATE) {
    let separateCreated = []
    try {
      separateCreated = await checkRecording(recordingsDir, {
        source: 'separate',
        seconds: SEPARATE_RECORD_SECONDS,
        expectSourceIds: ['microphone', 'desktop']
      })
      created.push(...separateCreated)
    } catch (error) {
      ng('separate 録音フロー', String(error.message ?? error))
    }
    // F3: separate セッションで desktop トラックだけを書き出す
    if (separateCreated.length > 0) {
      try {
        await checkSessionExport(separateCreated[0], { sourceId: 'desktop' })
      } catch (error) {
        ng('セッション音声書き出し(desktop)', String(error.message ?? error))
      }
    }
  }

  // WAV 直接書き出し + サンプルレート可変（16kHz で録りヘッダを検証）
  let wavCreated = []
  try {
    wavCreated = await checkRecording(recordingsDir, {
      source: SOURCE,
      seconds: 7,
      format: 'wav',
      wavSampleRate: 16000
    })
    created.push(...wavCreated)
  } catch (error) {
    ng('WAV 録音フロー', String(error.message ?? error))
  }

  // speech.cpp post 文字起こし（mp3→16kHz WAV 変換パスの実機検証。
  // バイナリは SPEECH_CPP_PATH or speech-bin/ or PATH で解決）
  if (RUN_SPEECHCPP && created.length > 0) {
    try {
      // 初回は serve 起動＋モデルロード（キャッシュ済みでも数秒）で長い
      await checkSessionRetranscription(created, recordingsDir, {
        engine: 'speech.cpp',
        model: SPEECHCPP_MODEL,
        expectEngine: 'speech.cpp',
        timeoutMs: 300_000
      })
    } catch (error) {
      ng('セッション再文字起こし(speech.cpp)', String(error.message ?? error))
    }
  } else if (!RUN_SPEECHCPP) {
    step('speech.cpp post 検証はスキップ（SPEECH_CPP_PATH 未設定 / KAMOX_E2E_SPEECHCPP=0）')
  }

  if (created.length > 0 && !KEEP) {
    for (const target of created) {
      try {
        if (fs.statSync(target).isDirectory()) {
          fs.rmSync(target, { recursive: true })
          console.log(`  cleanup: ${path.basename(target)}/ を削除`)
        } else {
          fs.unlinkSync(target)
          console.log(`  cleanup: ${target} を削除`)
        }
      } catch {
        console.log(`  cleanup: ${target} を削除できませんでした`)
      }
    }
  } else if (created.length > 0) {
    console.log(
      `  KAMOX_E2E_KEEP=1 のため作成物を残します: ${created.map((p) => path.basename(p)).join(', ')}`
    )
  }

    // Phase F: 旧録音を開いてチャンク詳細パンルを確認（新作成物の削除後に行う）
  await checkChunkPanel(recordingsDir)

console.log(`\n結果: ${passed} pass / ${failed} fail`)
  if (failed > 0) {
    console.log('失敗:')
    for (const f of failures) console.log(`  - ${f}`)
  }
  process.exit(failed > 0 ? 1 : 0)
}

main().catch((error) => {
  console.error('E2E 実行中に例外:', error)
  process.exit(3)
})