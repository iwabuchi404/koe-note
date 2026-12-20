/**
 * KamoX による実機 E2E スモーク
 *
 * 目的: ブラウザ相当のテストではなく、Electron アプリを実際に起動し、
 * 「UI リニューアル後の録音・文字起こし・セッション操作が実機で壊れていないか」を証明する。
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
 * DOM スナップショットに文字列（data-testid 等）が含まれるか
 *
 * KamoX の Electron アダプタで isVisible などの action は
 * 要素が存在しなくても success を返す（実質 no-op）ため、
 * 要素の存在判定には /check-ui の HTML を使う。
 */
async function domContains(needle) {
  try {
    const ui = await api('/check-ui', 'POST', {}, 25_000)
    return (ui.data?.dom?.html ?? '').includes(needle)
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
    // speech.cpp 環境では Python サーバーは起動しない。
    // 代わりに speech.cpp 側の準備完了ログを正常系として扱う
    if (lines.some((l) => l.includes('speech.cpp: 準備完了'))) {
      ok('サーバー状態通知', 'speech.cpp 準備完了（Python サーバーは未使用）')
      return
    }
    if (Date.now() >= deadline) break
    await sleep(3000)
  }

  if (statuses.length === 0) {
    // speech.cpp 環境では Python サーバーはオンデマンド起動のため、
    // 起動直後の時点ではどちらのサーバーログも存在しないのが正常。
    // 文字起こしの実動作は後続の録音・再文字起こしチェックで検証する
    warn('サーバー状態通知', '起動時点でサーバーログなし（speech.cpp 環境では正常。実動作は後続チェックで検証）')
  } else {
    ng('サーバー状態通知', `最終状態が ${statuses[statuses.length - 1]}（通知 ${statuses.length} 回）`)
  }
}

// ---------------------------------------------------------------------------
// 2.5 セッション操作（左ペイン + 「⋯」メニュー）の検証
// ---------------------------------------------------------------------------

/**
 * 左ペインの検索欄でセッション id を絞り込み、項目を開く。
 * 検索は fileName（セッションは id）にもマッチする。
 */
async function openSession(sessionId) {
  step(`セッションを一覧から開く（${sessionId}）`)

  // 一覧の描画を待つ（録音終了直後はリフレッシュ中で未描画のことがある）
  let listReady = false
  for (let i = 0; i < 15; i++) {
    if (await domContains('data-testid="conversation-item"')) {
      listReady = true
      break
    }
    await sleep(1000)
  }
  if (!listReady) return false

  step('  検索バーでセッションを絞り込み')
  const filled = await element('.search-input', 'fill', sessionId, 10000).catch(() => null)
  if (!filled) return false
  await sleep(1500)

  let opened = false
  for (let attempt = 1; !opened && attempt <= 2; attempt++) {
    opened = await element('.sess >> nth=0', 'click', undefined, 15000).catch(() => null)
    if (!opened) {
      step(`  クリック再試行 (${attempt}/2)… 4秒待ち`)
      await sleep(4000)
    }
  }
  return !!opened
}

/** 検索欄の絞り込みを解除する（後続チェックが一覧を見るため） */
async function clearConversationSearch() {
  await element('.search-input', 'fill', '', 10000).catch(() => null)
  await sleep(1000)
}

/**
 * post ビューの「⋯」メニューを開く。
 * メニューボタンが描画されるまで最大10秒待ってからクリックする。
 */
async function openConversationMenu() {
  for (let i = 0; i < 10; i++) {
    if (await domContains('data-testid="conversation-menu"')) break
    await sleep(1000)
  }
  const clicked = await element('[data-testid="conversation-menu"]', 'click', undefined, 10000).catch(() => null)
  if (!clicked) return false
  await sleep(400)
  return true
}

/**
 * 生成した v2 セッションを左ペインから開き、
 * 「⋯」メニューの再文字起こしで post-*.json が作られるかを見る。
 * UI の遷移は DOM で確認し、成果物は fs で検証する。
 *
 * opts.engine を指定するとエンジンセレクタで切り替えてから実行する
 * （speech.cpp の場合はモデルセレクタも出るので opts.model で選ぶ）。
 */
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
  const opened = await openSession(sessionId)
  if (!opened) {
    warn(label, `セッション行を開けなかった: ${sessionId}`)
    return
  }
  await sleep(2000)

  // 「⋯」→「再文字起こし…」でパネルを開く
  if (!(await openConversationMenu())) {
    ng('「⋯」メニュー', 'メニューボタンを開けなかった')
    return
  }
  const toPanel = await element('[data-testid="menu-retranscribe"]', 'click', undefined, 8000).catch(() => null)
  if (!toPanel || !(await domContains('data-testid="retranscribe-panel"'))) {
    ng('「⋯」メニュー', '再文字起こしパネルが開かない')
    return
  }
  ok('「⋯」メニュー → 再文字起こし', 'パネルが表示された')

  // エンジン/モデルの切り替え（指定時のみ）
  if (engine) {
    const selected = await element('[data-testid="engine-select"]', 'select', engine).catch(() => null)
    if (!selected) {
      ng(`${label}の実行`, 'エンジンセレクタを操作できなかった')
      return
    }
    await sleep(500)
    if (model) {
      const modelSelected = await element('[data-testid="model-select"]', 'select', model).catch(() => null)
      if (!modelSelected) {
        ng(`${label}の実行`, 'モデルセレクタを操作できなかった')
        return
      }
      await sleep(300)
    }
  }

  step(`${label}を実行（post キュー → post-*.json を最大${timeoutMs / 1000}秒待ち）`)
  const clicked = await element('[data-testid="retranscribe-go"]', 'click').catch(() => null)
  if (!clicked) {
    ng(`${label}の実行`, '開始ボタンをクリックできなかった')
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

  // UI 側: 「⋯」メニューに「後処理 / …」項目が増えたか
  if (await openConversationMenu()) {
    const html = await domHtml()
    if (html.includes('後処理')) {
      ok('transcript 一覧の更新', '「後処理 / …」項目がメニューに表示された')
    } else {
      warn('transcript 一覧の更新', 'メニューに「後処理」が見つからない（成果物は生成済み）')
    }
    // メニューを閉じる
    await element('[data-testid="conversation-menu"]', 'click').catch(() => null)
  }

  await clearConversationSearch()
}

/**
 * F2: live transcript の欠けチャンク補完を検証する
 *
 * checkSessionRetranscription の直後（セッションが開いた状態）に呼ぶ。
 * 「⋯」メニューに「欠けを補完（n件）」項目が出るはずで、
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

  // 新UI: 補完は「⋯」メニュー項目（欠けを持つ live transcript を自動検出）
  if (!(await openConversationMenu())) {
    ng(`${label}の準備`, 'メニューを開けなかった')
    return
  }

  const html = await domHtml()
  if (missingExpected === 0) {
    if (!html.includes('data-testid="menu-fill"')) {
      ok(`${label}項目`, '欠けなしのため非表示（正しい）')
    } else {
      warn(`${label}項目`, '欠けなしだが項目が表示された')
    }
    await element('[data-testid="conversation-menu"]', 'click').catch(() => null)
    return
  }

  if (!html.includes('data-testid="menu-fill"')) {
    ng(`${label}項目`, `欠け ${missingExpected} 件あるのに項目が表示されない`)
    return
  }
  const countOk = html.includes(`欠けを補完（${missingExpected}件）`)
  ok(`${label}項目`, countOk ? `欠け ${missingExpected} 件を表示` : '表示（件数不一致の可能性）')

  const clicked = await element('[data-testid="menu-fill"]', 'click').catch(() => null)
  if (!clicked) {
    ng(`${label}の実行`, '補完項目をクリックできなかった')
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
 * 「⋯」メニューの「音声を書き出す…」から実行し、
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

  if (!(await openSession(sessionId))) {
    ng(label, 'セッションを開けなかった')
    return
  }
  await sleep(1500)

  // 「⋯」→「音声を書き出す…」でパネルを開く
  if (!(await openConversationMenu())) {
    ng(label, 'メニューを開けなかった')
    return
  }
  const toPanel = await element('[data-testid="menu-export"]', 'click', undefined, 8000).catch(() => null)
  if (!toPanel || !(await domContains('data-testid="export-panel"'))) {
    ng(label, '書き出しパネルが開かない')
    return
  }
  await sleep(400)

  // 複数ソースのときは対象トラックを選ぶ
  if (sourceId) {
    const sel = await element('[data-testid="export-source"]', 'select', sourceId, 8000).catch(() => null)
    if (!sel) {
      ng(label, 'ソースセレクタを操作できなかった')
      return
    }
    await sleep(500)
  }

  const clicked = await element('[data-testid="export-go"]', 'click').catch(() => null)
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

  // UI の完了トースト（2秒で消えるので拾えなければ warn）
  const html = await domHtml()
  if (html.includes('class="toast"')) {
    ok(`${label}のUI`, '書き出し完了トーストが表示された')
  } else {
    warn(`${label}のUI`, 'toast が DOM にない（ファイルは生成済み）')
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
  { source = SOURCE, seconds = RECORD_SECONDS, expectSourceIds = null } = {}
) {
  // v2: 録音の成果物は <workspace>/sessions/<id>/ に集約される
  const sessionsDir = path.join(recordingsDir, 'sessions')
  const beforeSessions = new Set(fsReadDir(sessionsDir))

  // ログは実行ごとに蓄積されるため、待ち時の判定はベースラインからの差分で見る
  const baseline = await logCounts()

  // UP-3: 開始導線は状態で分かれる。
  //   会話選択中 … タイトルバーの「● 新しい会話」＋ ▾ メニュー
  //   未選択     … 中央ペイン空状態の音源ラジオ＋「新しい会話を開始」
  // どちらが出ているかを先に確かめてから操作する。
  // 存在判定は /check-ui の DOM で行う（element の exists 系 action は
  // 要素が無くても success を返し得るため）。testid は属性として HTML に残る。
  const emptyStart = await domContains('data-testid="new-conversation-empty"')

  // 音源はタイトルバーなら ▾ メニューの先頭3件（マイク / PC 音声 / 両方）、
  // 空状態なら empty-source-* ラジオで選ぶ。
  // 'separate' は UI 上の3番目（両方=separate トラック録音）に対応する。
  const emptySourceTestid = { microphone: 'empty-source-microphone', desktop: 'empty-source-desktop', separate: 'empty-source-both' }[source]
  const sourceIndex = { microphone: 0, desktop: 1, separate: 2 }[source]
  if (emptyStart) {
    if (emptySourceTestid) {
      step('音源を選択（空状態ラジオ）')
      const picked = await element(`[data-testid="${emptySourceTestid}"]`, 'click', undefined, 8000).catch(() => null)
      if (!picked) throw new Error(`空状態の音源 ${emptySourceTestid} を選べなかった`)
      await sleep(500)
    }
  } else if (sourceIndex !== undefined) {
    step('音源を選択（▾ メニュー）')
    const caret = await element('[data-testid="new-conversation-menu"]', 'click', undefined, 10000).catch(() => null)
    if (!caret) throw new Error('「新しい会話」の ▾ ボタンが見つからない')
    await sleep(800)
    const picked = await element(`.srcmenu-item >> nth=${sourceIndex}`, 'click', undefined, 8000).catch(() => null)
    if (!picked) throw new Error(`音源メニューの ${sourceIndex} 番目を選べなかった`)
    await sleep(500)
  }

  step(`録音開始（${source}, ${seconds}秒）`)
  const startAt = Date.now()
  if (emptyStart) {
    await element('[data-testid="new-conversation-empty"]', 'click')
  } else {
    await element('[data-testid="new-conversation"]', 'click')
  }
  step(`録音中… ${seconds}秒`)
  await sleep(seconds * 1000)
  step('録音停止')
  await element('[data-testid="stop-recording"]', 'click', undefined, 20000)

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
    await verifyTranscriptJson(dir, session, t)
  }

  return createdPaths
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
    // 外部サーバー使用時は stdout を拾えないため、transcript 保存の
    // 証跡（t.saved）と status=completed をもって実行済みとみなす。
    if (t.ok && ((t.completed > 0 && t.silent > 0) || (t.completed === 0 && (t.saved ?? 0) > 0))) {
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
    // main 側の transcript ファイル保存ログ。外部サーバー（external）使用時は
    // サーバー stdout を拾えないため、これが文字起こし実行の実質的な証跡になる。
    // 0セグメント（無音）でも transcript 自体は保存される。
    saved: lines.filter((l) => l.includes('transcript 保存:')).length,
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
    const saved = Math.max(0, counts.saved - baseline.saved)
    const silent = Math.max(0, counts.silent - baseline.silent)
    const failed = Math.max(0, counts.failed - baseline.failed)

    if (appended > lastAppended) {
      const remaining = Math.max(0, Math.round((deadline - Date.now()) / 1000))
      step(`  文字起こし追記 ${appended} 件 / サーバー完了 ${completed} 件 / 残り ${remaining}秒`)
      lastAppended = appended
    }

    // チャンク全体の処理が終了したら判定に進める。
    // アプリがサーバーを起動した場合は stdout の完了ログ（completed）が見えるが、
    // 外部サーバー使用時は見えないため transcript 保存（saved）でも判定する。
    if (completed > 0 || appended > 0 || saved > 0) {
      return {
        ok: true,
        appended,
        completed,
        saved,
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
    detail: `${maxSeconds}秒以内に文字起こしの完了証跡（サーバーログ or transcript 保存）が出なかった`,
    appended: Math.max(0, counts.appended - baseline.appended),
    completed: Math.max(0, counts.completed - baseline.completed),
    saved: Math.max(0, counts.saved - baseline.saved)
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
// ---------------------------------------------------------------------------
// 2.6 コンテキストノート（右ペイン）: メモ追加・コピー・session.json 永続化の検証
// ---------------------------------------------------------------------------
async function checkContextNote(sessionDir) {
  const label = 'コンテキストノート'
  const sessionId = path.basename(sessionDir)
  // 直前のチェックで別セッションが開かれていることがあるため開き直す
  const opened = await openSession(sessionId)
  if (!opened) {
    warn(label, `セッション行を開けなかった: ${sessionId}`)
    return
  }
  await sleep(1500)

  // 右ペインにノートのコピーバーがあるか（NS-3 以降はスプリットボタン）
  if (!(await domContains('data-testid="copy-for-ai"'))) {
    ng(label, 'コピーバーが DOM にない')
    return
  }
  ok(`${label}の表示`, '右ペインにノートが出ている')

  // ＋メモ → 入力 → blur で session.json に永続化されるか
  step('  ＋メモでブロック追加 → 入力 → blur')
  const addClicked = await element('[data-testid="add-memo-block"]', 'click', undefined, 8000).catch(() => null)
  if (!addClicked) {
    ng(label, '＋メモボタンを押せなかった')
    return
  }
  await sleep(600)
  // 新規メモの textarea はブロック id 依存の testid のため class で引く
  const memoText = 'E2E動作確認メモ'
  const typed = await element('textarea.cmemo', 'fill', memoText, 8000).catch(() => null)
  if (!typed) {
    ng(label, 'メモ入力欄が見つからない')
    return
  }
  // blur させるため中央ペイン側をクリック
  await element('.search-input', 'click', undefined, 5000).catch(() => null)
  await sleep(2000)

  const sessionJson = path.join(sessionDir, 'session.json')
  try {
    const session = JSON.parse(fs.readFileSync(sessionJson, 'utf8'))
    const packs = session.meta?.contextPacks ?? []
    const memos = packs.flatMap((p) => (p.blocks ?? []).filter((b) => b.type === 'memo'))
    if (memos.some((b) => typeof b.text === 'string' && b.text.includes(memoText))) {
      ok(`${label}のメモ永続化`, 'session.json の contextPacks に保存された')
    } else {
      ng(`${label}のメモ永続化`, 'contextPacks にメモブロックがない')
    }
  } catch (error) {
    ng(`${label}のメモ永続化`, `session.json を読めない: ${error.message}`)
  }

  // 「AI 用にコピー」ボタンが出ていて押せるか（内容はユニットテストで検証済み）
  const copyClicked = await element('[data-testid="copy-for-ai"]', 'click', undefined, 8000).catch(() => null)
  if (copyClicked) {
    ok(`${label}のコピー`, 'AI 用にコピーを実行できた')
  } else {
    ng(`${label}のコピー`, 'copy-for-ai ボタンを押せなかった')
  }
}

async function main() {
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

  // S8: ステータスバーに文字起こし状態が出ているか。
  // 表示は非同期に確定し、内容は環境依存（準備OK / サーバー停止 /
  // モデル未インストール）のため、いずれかの有効な状態ラベルが
  // 出るまでポーリングする。「確認中…」が残る場合は異常。
  const HEALTH_LABELS = ['準備OK', 'サーバー停止', 'モデル未インストール']
  for (let i = 0; i < 15; i++) {
    const html = await domHtml()
    const found = HEALTH_LABELS.find((l) => html.includes(l))
    if (found) {
      ok('ステータスバー', `文字起こし状態「${found}」を表示`)
      break
    }
    if (i === 14) {
      if (!html.includes('data-testid="transcription-status"')) {
        ng('ステータスバー', 'transcription-status が DOM にない')
      } else {
        ng('ステータスバー', '状態が確定しない（確認中…のまま）')
      }
    }
    await sleep(1000)
  }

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
      await checkContextNote(created[0])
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