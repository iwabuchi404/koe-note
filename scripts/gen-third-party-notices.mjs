/**
 * THIRD-PARTY-NOTICES.md 生成スクリプト
 *
 * データソース:
 * - npm 本番依存の列挙: package-lock.json（dev:true を除く全パッケージ）
 * - 各パッケージの著作権表示・ライセンス本文: node_modules 内の実ファイル（実測）
 * - speech.cpp / ggml / cpp-httplib / miniaudio: scripts/_lic/ の正典 LICENSE
 *   （speech.cpp v0.18.1 および nyosegawa/ggml fork の実ファイルから取得したもの）
 * - LGPL-3.0: scripts/_lic/lgpl-3.0.txt（gnu.org 正典）
 * - LGPL-2.1: scripts/_lic/lgpl-2.1.txt（Electron 同梱 LICENSES.chromium.html 内の正典全文から抽出）
 * - GPL-3.0: scripts/_lic/gpl-3.0.txt（SPDX license-list-data の正典テキスト）
 *
 * 実行: node scripts/gen-third-party-notices.mjs
 * （前提: npm ci 済みで node_modules が存在すること）
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const read = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8').trim() : null)
const readJson = (p) => {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'))
  } catch {
    return null
  }
}

const LICENSE_CANDIDATES = [
  'LICENSE', 'LICENSE.md', 'LICENSE.txt', 'LICENSE-MIT', 'LICENCE', 'LICENCE.md',
  'license', 'license.md', 'LICENSE-MIT.txt', 'COPYING'
]

/** node_modules 内のライセンスファイル本文を返す */
const licFileAt = (pkgDir) => {
  for (const cand of LICENSE_CANDIDATES) {
    const r = read(path.join(pkgDir, cand))
    if (r) return r
  }
  return null
}

/**
 * ライセンス本文から著作権表示行を抽出する。
 * - "Copyright (c) ..." を最優先、行頭 "Copyright ..." を次点とする
 * - Apache-2.0 の定義行（shall mean 等）は除外
 * - 見つからなければ package.json の author にフォールバック
 */
const extractCopyright = (licText, pkgJson) => {
  if (licText) {
    const lines = licText.split('\n').map((l) => l.trim())
    const isNoise = (l) =>
      /shall mean|Licensor|designated|attribution of|the name of|notice that is included|included in or attached/i.test(l) ||
      // Apache-2.0 本文中の「copyright license to reproduce...」（権利許諾の定義文）を除外
      /^copyright\s+(license|law)s?\s/i.test(l) ||
      // Apache-2.0 付録の雛形行（プレースホルダで実体の著作権者を示さない）を除外
      /\[yyyy\]|\[name of copyright owner\]/i.test(l)
    // 年号付きの著作権表示を最優先（Apache 等の定義文の誤検出を防ぐ）
    const withYear = lines.filter((l) => /copyright\s*(\(c\)|©)?\s*\d{4}/i.test(l) && !isNoise(l))
    const withC = lines.filter((l) => /copyright\s*(\(c\)|©)/i.test(l) && !isNoise(l))
    const headC = lines.filter((l) => /^copyright/i.test(l) && !isNoise(l))
    const hit = withYear[0] ?? withC[0] ?? headC[0]
    if (hit) {
      const flat = hit.replace(/\s+/g, ' ')
      // 長大な1行（フォント等の列挙型）は最初の著作権表示で切る
      if (flat.length > 120) {
        const m = flat.match(/^(copyright\s+(\(c\)\s*)?\d{4}\s+[^.]*)/i)
        if (m) return m[1].replace(/\s+$/, '')
        return flat.slice(0, 117) + '...'
      }
      return flat
    }
  }
  const author = pkgJson?.author
  if (author) {
    const name =
      typeof author === 'string'
        ? author.replace(/<[^>]*>|\([^)]*\)/g, '').trim()
        : author.name
    if (name) return `${name}（package.json author より。ライセンスファイルに著作権行なし）`
  }
  return '（著作権表示を確認できず）'
}

// 著作権表示の個別オーバーライド（ライセンスファイル・package.json のいずれにも
// 著作権行がないパッケージについて、確認できた事実のみを記す）
const copyrightOverrides = {
  '@eshaz/web-worker': '（ライセンス本文・package.json に著作権表示なし。リポジトリオーナー: eshaz — https://github.com/eshaz/web-worker）'
}

// ---- package-lock.json から本番依存を列挙 ----
const lock = readJson('package-lock.json')
if (!lock) {
  console.error('package-lock.json が見つかりません')
  process.exit(1)
}
const npmPackages = []
for (const [key, meta] of Object.entries(lock.packages)) {
  if (!key.startsWith('node_modules/')) continue
  if (meta.dev === true) continue
  let name = key.slice('node_modules/'.length)
  if (name.includes('node_modules/')) name = name.split('node_modules/').pop()
  const pkgJson = readJson(path.join(key, 'package.json'))
  const licText = licFileAt(key)
  npmPackages.push({
    name,
    version: meta.version ?? pkgJson?.version ?? '?',
    license: meta.license ?? pkgJson?.license ?? '（license フィールドなし）',
    copyright: copyrightOverrides[name] ?? extractCopyright(licText, pkgJson),
    licText,
    dir: key
  })
}
npmPackages.sort((a, b) => a.name.localeCompare(b.name))

const ELECTRON_VER = readJson('node_modules/electron/package.json')?.version ?? '?'
const today = '2026-12-23'

// ---- 同梱コンポーネント（curated: npm 以外・特記が必要なもの）----
const components = [
  {
    name: 'Electron', version: ELECTRON_VER, license: 'MIT',
    copyright: 'Copyright (c) Electron contributors / OpenJS Foundation',
    source: 'https://github.com/electron/electron',
    note: 'デスクトップアプリ基盤。同梱の LICENSE.electron.txt・LICENSES.chromium.html も配布物に含まれる'
  },
  {
    name: 'ffmpeg（Electron 同梱 ffmpeg.dll）', version: `Electron ${ELECTRON_VER} 同梱版`, license: 'LGPL-2.1+',
    copyright: 'Copyright (c) FFmpeg developers',
    source: 'https://ffmpeg.org/ （ビルド詳細は LICENSES.chromium.html 参照）',
    note: 'Electron が同梱する動的リンクライブラリ。差し替え可能（LGPL の再リンク要件を満たす構成）'
  },
  {
    name: 'speech.cpp', version: '0.18.1', license: 'MIT',
    copyright: 'Copyright (c) 2026 Sakasegawa',
    source: 'https://github.com/nyosegawa/speech.cpp',
    note: '文字起こしエンジン。speech-bin/ 以下に speech.exe・speech.dll として同梱'
  },
  {
    name: 'ggml（nyosegawa/ggml fork）', version: 'speech.cpp 0.18.1 同梱版', license: 'MIT',
    copyright: 'Copyright (c) 2023-2026 The ggml authors',
    source: 'https://github.com/nyosegawa/ggml',
    note: 'speech-bin 同梱の ggml*.dll。CUDA/cuDNN 等の NVIDIA コンポーネントは含まない（CPU/Vulkan ビルド）'
  },
  {
    name: 'cpp-httplib（speech.cpp vendor）', version: 'speech.cpp 0.18.1 同梱版', license: 'MIT',
    copyright: 'Copyright (c) 2017 yhirose',
    source: 'https://github.com/yhirose/cpp-httplib',
    note: 'speech.exe に静的リンクされる HTTP サーバー/クライアントライブラリ'
  },
  {
    name: 'miniaudio（speech.cpp vendor）', version: 'speech.cpp 0.18.1 同梱版', license: 'Unlicense または MIT-0（選択式）',
    copyright: 'Copyright 2026 David Reid',
    source: 'https://github.com/mackron/miniaudio',
    note: 'speech.exe に静的リンクされるオーディオ入出力ライブラリ。パブリックドメイン（Unlicense）または MIT No Attribution のいずれかを選択可能'
  }
]

// ---- 特記コンポーネント（npm 依存だが個別の注記が必要）----
const specialNotes = {
  '@breezystack/lamejs': '録音音声の MP3 エンコード。LGPL-3.0 が適用される。再リンク差し替えのため動的な JS モジュールとして同梱',
  'mpg123-decoder': 'MP3 デコード（WASM）。ラッパーは MIT（Ethan Halsall）、内蔵される mpg123 本体は LGPL-2.1。npm パッケージに LICENSE ファイルは同梱されないが package.json が MIT を明示',
  '@wasm-audio-decoders/common': 'mpg123-decoder の依存。npm パッケージに LICENSE ファイルは同梱されないが package.json が MIT を明示',
  '@fontsource/ibm-plex-sans-jp': 'UI フォント（IBM Plex Sans JP）。OFL-1.1'
}

// ---- ダウンロード式モデル（同梱しない）----
const models = [
  ['kanaria-v1.0', 'Kanaria v1.0（Parakeet Inc.）', 'Apache-2.0（ModernBERT-Ja-70M 部分は MIT）', 'ReazonSpeech k2 v2 / ModernBERT-Ja-70M 由来'],
  ['haas-ja-v1.0 / haas-ja-v1.0-dialogue', 'Haas-ja v1.0 系（Third Intelligence / dialogue は DeNA）', 'Apache-2.0', ''],
  ['cohere-transcribe-2.0 / cohere-transcribe-2.0-nano', 'Cohere Transcribe 2.0 系（Cohere Labs）', 'Apache-2.0', ''],
  ['reazonspeech-v2', 'ReazonSpeech v2（reazon-research）', 'Apache-2.0', ''],
  ['qwen3-asr-0.6b / qwen3-asr-1.7b', 'Qwen3-ASR 系（Qwen team）', 'Apache-2.0', ''],
  ['parakeet-tdt_ctc-0.6b-ja / -dialogue / parakeet-tdt-0.6b-v3', 'Parakeet 系（NVIDIA / dialogue は DeNA）', 'CC BY 4.0', ''],
  ['nemotron-3.5-asr-streaming-0.6b / -ja-dialogue / nemotron-3.5-transcribe', 'Nemotron 系（NVIDIA / ja-dialogue は DeNA）', 'OpenMDW License Agreement 1.1', '']
]

// ---- ドキュメント組み立て ----
const lines = []
lines.push('# THIRD-PARTY-NOTICES')
lines.push('')
lines.push('KoeNote は以下の第三者ソフトウェアを利用しています。')
lines.push(`本書作成日: ${today}`)
lines.push('')
lines.push('KoeNote 本体のライセンスは MIT License です（リポジトリの LICENSE 参照）。')
lines.push('')
lines.push('## 同梱コンポーネント一覧（主要）')
lines.push('')
lines.push('| 名前 | バージョン | ライセンス | 著作権表示 | 入手元 |')
lines.push('|---|---|---|---|---|')
for (const c of components) {
  lines.push(`| ${c.name} | ${c.version} | ${c.license} | ${c.copyright} | ${c.source} |`)
}
lines.push('')
lines.push('### 補足')
lines.push('')
for (const c of components) {
  lines.push(`- **${c.name}**: ${c.note}`)
}
lines.push('')
lines.push('## npm 本番依存パッケージ一覧（package-lock.json から自動列挙）')
lines.push('')
lines.push('アプリに同梱される npm パッケージの全件です（開発専用の devDependencies は含みません）。')
lines.push('著作権表示は各パッケージ同梱のライセンスファイルから抽出しています。')
lines.push('')
lines.push('| パッケージ | バージョン | ライセンス | 著作権表示 |')
lines.push('|---|---|---|---|')
for (const p of npmPackages) {
  lines.push(`| ${p.name} | ${p.version} | ${p.license} | ${p.copyright.replace(/\|/g, '\\|')} |`)
}
lines.push('')
lines.push('### npm 依存に関する補足')
lines.push('')
for (const [name, note] of Object.entries(specialNotes)) {
  lines.push(`- **${name}**: ${note}`)
}
lines.push('')
lines.push('## ダウンロード式モデル（本製品には同梱していません）')
lines.push('')
lines.push('以下の音声認識モデルは、アプリ内のモデル管理画面からユーザーが任意にダウンロードするものであり、')
lines.push('**配布物には含まれません**。利用にあたっては各モデルのライセンスに従ってください。')
lines.push(`ライセンス帰属は ${today} に speech.cpp 公式ドキュメント（docs/models.md の Licenses 表）で確認しました。`)
lines.push('')
lines.push('| モデル識別子 | 名称 | ライセンス | 備考 |')
lines.push('|---|---|---|---|')
for (const [id, name, lic, note] of models) {
  lines.push(`| ${id} | ${name} | ${lic} | ${note} |`)
}
lines.push('')
lines.push('---')
lines.push('')
lines.push('## ライセンス全文')
lines.push('')

const section = (title, body, preamble) => {
  lines.push(`### ${title}`)
  lines.push('')
  if (preamble) {
    lines.push(preamble)
    lines.push('')
  }
  lines.push('```')
  lines.push(body.trim())
  lines.push('```')
  lines.push('')
}

// ---- 正典ライセンス（curated）----
const lgpl30 = read('scripts/_lic/lgpl-3.0.txt')
const lgpl21 = read('scripts/_lic/lgpl-2.1.txt')
const gpl30 = read('scripts/_lic/gpl-3.0.txt')
const speechcppLic = read('scripts/_lic/speechcpp-LICENSE.txt')
const ggmlLic = read('scripts/_lic/ggml-LICENSE.txt')
const httplibLic = read('scripts/_lic/cpp-httplib-LICENSE.txt')
const miniaudioLic = read('scripts/_lic/miniaudio-LICENSE.txt')

section('MIT License（Electron）', licFileAt('node_modules/electron') ?? '')
if (lgpl21) section('GNU Lesser General Public License v2.1（ffmpeg / mpg123 本体）', lgpl21)
if (lgpl30) section('GNU Lesser General Public License v3.0（@breezystack/lamejs）', lgpl30)
if (gpl30) section('GNU General Public License v3.0（LGPL-3.0 が参照合体）', gpl30)
if (speechcppLic) section('MIT License（speech.cpp）', speechcppLic, '出典: https://github.com/nyosegawa/speech.cpp/blob/v0.18.1/LICENSE')
if (ggmlLic) section('MIT License（ggml / nyosegawa fork）', ggmlLic, '出典: https://github.com/nyosegawa/ggml/blob/master/LICENSE')
if (httplibLic) section('MIT License（cpp-httplib）', httplibLic, '出典: speech.cpp v0.18.1 vendor/cpp-httplib/LICENSE')
if (miniaudioLic) section('miniaudio ライセンス（Unlicense または MIT-0 の選択式）', miniaudioLic, '出典: speech.cpp v0.18.1 vendor/miniaudio/LICENSE')

// lamejs 付属の告知ファイル
const lamejsNote = licFileAt('node_modules/@breezystack/lamejs')
if (lamejsNote) section('@breezystack/lamejs 付属のライセンスファイル（LGPL 適用の告知）', lamejsNote)

// ---- npm 依存のライセンス本文を重複排除して掲載 ----
lines.push('### npm パッケージのライセンス本文（同一本文はまとめて掲載）')
lines.push('')
lines.push('著作権表示の個別差分は「npm 本番依存パッケージ一覧」の表を参照してください。')
lines.push('')

const groups = new Map()
for (const p of npmPackages) {
  if (!p.licText) continue
  if (p.name === '@breezystack/lamejs') continue
  const norm = p.licText.replace(/\r\n/g, '\n').trim()
  const hash = crypto.createHash('sha1').update(norm).digest('hex').slice(0, 10)
  if (!groups.has(hash)) groups.set(hash, { text: norm, packages: [], licenses: new Set() })
  const g = groups.get(hash)
  g.packages.push(p.name)
  g.licenses.add(String(p.license))
}

let idx = 0
for (const g of groups.values()) {
  idx++
  const licLabel = [...g.licenses].join(' / ')
  lines.push(`#### 本文 ${idx}（${licLabel}）— 適用パッケージ: ${g.packages.join(', ')}`)
  lines.push('')
  lines.push('```')
  lines.push(g.text)
  lines.push('```')
  lines.push('')
}

// LICENSE ファイルがないパッケージの注記
const noLic = npmPackages.filter((p) => !p.licText)
if (noLic.length > 0) {
  lines.push('#### LICENSE ファイルを同梱しないパッケージ')
  lines.push('')
  for (const p of noLic) {
    const pj = readJson(path.join(p.dir, 'package.json'))
    const author = typeof pj?.author === 'string' ? pj.author : pj?.author?.name ?? '（不明）'
    lines.push(`- **${p.name}** ${p.version}: npm パッケージに LICENSE ファイルが同梱されていません。package.json の license フィールドは ${p.license}、author は ${author} です`)
  }
  lines.push('')
}

fs.writeFileSync('THIRD-PARTY-NOTICES.md', lines.join('\n') + '\n', 'utf8')
console.log('THIRD-PARTY-NOTICES.md generated:', lines.length, 'lines')
console.log('npm production packages:', npmPackages.length)
console.log('unique npm license texts:', groups.size)

// 検証出力
const missing = []
if (!lgpl21) missing.push('lgpl-2.1')
if (!lgpl30) missing.push('lgpl-3.0')
if (!gpl30) missing.push('gpl-3.0')
if (!speechcppLic) missing.push('speechcpp-LICENSE')
if (!ggmlLic) missing.push('ggml-LICENSE')
if (!httplibLic) missing.push('cpp-httplib-LICENSE')
if (!miniaudioLic) missing.push('miniaudio-LICENSE')
if (!licFileAt('node_modules/electron')) missing.push('electron')
for (const p of npmPackages) {
  if (p.copyright === '（著作権表示を確認できず）' && !copyrightOverrides[p.name]) missing.push(`copyright:${p.name}`)
}
if (missing.length > 0) {
  console.error('MISSING:', missing.join(', '))
  process.exitCode = 1
} else {
  console.log('all license texts present')
}
