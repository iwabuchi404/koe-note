/**
 * THIRD-PARTY-NOTICES.md 生成スクリプト
 *
 * ライセンス本文の出典:
 * - MIT/BSD/ISC/Apache/OFL: node_modules 内の各 LICENSE ファイル（実測）
 * - LGPL-3.0: scripts/_lic/lgpl-3.0.txt（gnu.org 正典）
 * - LGPL-2.1: scripts/_lic/lgpl-2.1.txt（Electron 同梱 LICENSES.chromium.html 内の正典全文から抽出）
 * - GPL-3.0: scripts/_lic/gpl-3.0.txt（gnu.org 正典。LGPL-3.0 が参照合体するため併記）
 *
 * 実行: node scripts/gen-third-party-notices.mjs
 */
import fs from 'node:fs'
import path from 'node:path'

const read = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8').trim() : null)
const pkgVer = (pkg) => {
  try {
    return JSON.parse(fs.readFileSync(path.join('node_modules', pkg, 'package.json'), 'utf8')).version
  } catch {
    return '?'
  }
}
const licFile = (pkg) => {
  for (const cand of ['LICENSE', 'LICENSE.md', 'LICENSE-MIT', 'LICENCE']) {
    const r = read(path.join('node_modules', pkg, cand))
    if (r) return r
  }
  return null
}

const ELECTRON_VER = pkgVer('electron')
const today = '2026-12-23'

// ---- 同梱コンポーネント定義 ----
// licenseKey は後段のライセンス全文セクションと対応
const components = [
  {
    name: 'Electron', version: ELECTRON_VER, license: 'MIT',
    copyright: 'Copyright (c) Electron contributors / OpenJS Foundation',
    source: 'https://github.com/electron/electron',
    note: 'デスクトップアプリ基盤。同梱の LICENSE.electron.txt・LICENSES.chromium.html も配布物に含まれる',
    licenseKey: 'electron', licText: licFile('electron')
  },
  {
    name: 'ffmpeg（Electron 同梱 ffmpeg.dll）', version: `Electron ${ELECTRON_VER} 同梱版`, license: 'LGPL-2.1+',
    copyright: 'Copyright (c) FFmpeg developers',
    source: 'https://ffmpeg.org/ （ビルド詳細は LICENSES.chromium.html 参照）',
    note: 'Electron が同梱する動的リンクライブラリ。差し替え可能（LGPL の再リンク要件を満たす構成）',
    licenseKey: 'lgpl21'
  },
  {
    name: 'speech.cpp', version: '0.18.1', license: 'MIT',
    copyright: 'Copyright (c) speech.cpp authors（nyosegawa）',
    source: 'https://github.com/nyosegawa/speech.cpp',
    note: '文字起こしエンジン。speech-bin/ 以下に speech.exe・speech.dll・ggml 系 DLL として同梱',
    licenseKey: 'mit-speechcpp'
  },
  {
    name: 'ggml', version: 'speech.cpp 0.18.1 同梱版', license: 'MIT',
    copyright: 'Copyright (c) ggml authors（Georgi Gerganov 他）',
    source: 'https://github.com/ggml-org/ggml',
    note: 'speech.bin 同梱の ggml*.dll。CUDA/cuDNN 等の NVIDIA コンポーネントは含まない（CPU/Vulkan ビルド）',
    licenseKey: 'mit-ggml'
  },
  {
    name: '@breezystack/lamejs', version: pkgVer('@breezystack/lamejs'), license: 'LGPL-3.0',
    copyright: 'Copyright (c) LAME project / lamejs contributors',
    source: 'https://github.com/breezystack/lamejs',
    note: '録音音声の MP3 エンコード（ブラウザ内で動作する JS ポート）',
    licenseKey: 'lgpl30'
  },
  {
    name: 'mpg123-decoder', version: pkgVer('mpg123-decoder'), license: 'MIT（ラッパー）+ LGPL-2.1（内蔵 mpg123）',
    copyright: 'Copyright (c) Ethan Halsall（ラッパー）/ mpg123 contributors（デコーダ本体）',
    source: 'https://github.com/eshaz/wasm-audio-decoders',
    note: 'MP3 デコード（WASM）。ラッパーは MIT、内蔵される mpg123 本体は LGPL-2.1',
    licenseKey: 'mpg123'
  },
  {
    name: 'React / ReactDOM / scheduler', version: pkgVer('react'), license: 'MIT',
    copyright: 'Copyright (c) Meta Platforms, Inc. and affiliates',
    source: 'https://react.dev/',
    note: 'UI フレームワーク',
    licenseKey: 'mit-react', licText: licFile('react')
  },
  {
    name: 'ws', version: pkgVer('ws'), license: 'MIT',
    copyright: 'Copyright (c) 2011 Einar Otto Stangvik <einaros@gmail.com>',
    source: 'https://github.com/websockets/ws',
    note: 'WebSocket クライアント/サーバー',
    licenseKey: 'mit-ws', licText: licFile('ws')
  },
  {
    name: 'buffer', version: pkgVer('buffer'), license: 'MIT',
    copyright: 'Copyright (c) Feross Aboukhadijeh, and other contributors',
    source: 'https://github.com/feross/buffer',
    note: 'Node Buffer のブラウザポリフィル',
    licenseKey: 'mit-buffer', licText: licFile('buffer')
  },
  {
    name: 'events / process / util / base64-js / simple-yenc / loose-envify / js-tokens / @wasm-audio-decoders/common',
    version: '各 package.json 参照', license: 'MIT',
    copyright: '各権利者（ライセンス全文セクション参照）',
    source: 'npm レジストリ',
    note: 'Node ポリフィル・依存ライブラリ群',
    licenseKey: 'mit-misc'
  },
  {
    name: 'ieee754', version: pkgVer('ieee754'), license: 'BSD-3-Clause',
    copyright: 'Copyright 2008 Fair Oaks Labs, Inc.',
    source: 'https://github.com/feross/ieee754',
    note: 'buffer の依存（浮動小数点変換）',
    licenseKey: 'bsd-ieee754', licText: licFile('ieee754')
  },
  {
    name: 'inherits', version: pkgVer('inherits'), license: 'ISC',
    copyright: 'Copyright (c) Isaac Z. Schlueter',
    source: 'https://github.com/isaacs/inherits',
    note: 'util の依存（継承ヘルパー）',
    licenseKey: 'isc-inherits', licText: licFile('inherits')
  },
  {
    name: '@eshaz/web-worker', version: pkgVer('@eshaz/web-worker'), license: 'Apache-2.0',
    copyright: 'Copyright (c) Ethan Halsall',
    source: 'https://github.com/eshaz/web-worker',
    note: 'AudioWorklet 用 WebWorker ポリフィル',
    licenseKey: 'apache-webworker', licText: licFile('@eshaz/web-worker')
  },
  {
    name: 'IBM Plex Sans JP（@fontsource/ibm-plex-sans-jp）', version: pkgVer('@fontsource/ibm-plex-sans-jp'), license: 'OFL-1.1',
    copyright: 'Copyright 2018 IBM Corp.',
    source: 'https://github.com/ibm/plex',
    note: 'UI フォント',
    licenseKey: 'ofl-font', licText: licFile('@fontsource/ibm-plex-sans-jp')
  }
]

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
lines.push('## 同梱コンポーネント一覧')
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

// ---- ライセンス本文セクション ----
const lgpl30 = read('scripts/_lic/lgpl-3.0.txt')
const lgpl21 = read('scripts/_lic/lgpl-2.1.txt')
const gpl30 = read('scripts/_lic/gpl-3.0.txt')

const section = (title, body) => {
  lines.push(`### ${title}`)
  lines.push('')
  lines.push('```')
  lines.push(body.trim())
  lines.push('```')
  lines.push('')
}

// MIT（Electron）
section('MIT License（Electron）', components[0].licText ?? licFile('electron') ?? '')
// LGPL-2.1（ffmpeg / mpg123）
if (lgpl21) section('GNU Lesser General Public License v2.1（ffmpeg / mpg123 本体）', lgpl21)
// LGPL-3.0 + GPL-3.0（lamejs）
if (lgpl30) section('GNU Lesser General Public License v3.0（@breezystack/lamejs）', lgpl30)
if (gpl30) section('GNU General Public License v3.0（LGPL-3.0 が参照合体）', gpl30)
// lamejs 付属の LAME 注意書き
const lamejsNote = licFile('@breezystack/lamejs')
if (lamejsNote) section('@breezystack/lamejs 付属のライセンス注記（LAME 由来）', lamejsNote)
// mpg123 wrapper MIT — npm パッケージに LICENSE 同梱なし。代表 MIT 文でなく upstream 表記を使う
lines.push('### mpg123-decoder ラッパー（MIT）')
lines.push('')
lines.push('npm パッケージには LICENSE ファイルが同梱されていませんが、package.json は MIT を明示しています。')
lines.push('著作権表示: Copyright (c) Ethan Halsall。入手元: https://github.com/eshaz/wasm-audio-decoders')
lines.push('')
// MIT (react)
section('MIT License（React / ReactDOM / scheduler）', licFile('react') ?? '')
section('MIT License（ws）', licFile('ws') ?? '')
section('MIT License（buffer）', licFile('buffer') ?? '')
// MIT misc — 代表して events のものを載せ、残りは同一本文である旨を記す
lines.push('### MIT License（events / process / util / base64-js / simple-yenc / loose-envify / js-tokens / @wasm-audio-decoders/common）')
lines.push('')
lines.push('各パッケージのライセンス本文は以下の MIT License と同一です（著作権表示は各権利者）。')
lines.push('')
lines.push('```')
lines.push((licFile('events') ?? '').trim())
lines.push('```')
lines.push('')
// speech.cpp / ggml — ローカルに LICENSE が無いため canonical MIT を明記
lines.push('### MIT License（speech.cpp / ggml）')
lines.push('')
lines.push('speech.cpp（https://github.com/nyosegawa/speech.cpp）および ggml（https://github.com/ggml-org/ggml）は')
lines.push('いずれも MIT License で提供されます。speech-bin/ のバイナリ配布には LICENSE ファイルが同梱されていないため、')
lines.push('以下に MIT License の正典本文を記します。')
lines.push('')
lines.push('```')
lines.push('MIT License')
lines.push('')
lines.push('Copyright (c) speech.cpp authors / ggml authors')
lines.push('')
lines.push('Permission is hereby granted, free of charge, to any person obtaining a copy')
lines.push('of this software and associated documentation files (the "Software"), to deal')
lines.push('in the Software without restriction, including without limitation the rights')
lines.push('to use, copy, modify, merge, publish, distribute, sublicense, and/or sell')
lines.push('copies of the Software, and to permit persons to whom the Software is')
lines.push('furnished to do so, subject to the following conditions:')
lines.push('')
lines.push('The above copyright notice and this permission notice shall be included in all')
lines.push('copies or substantial portions of the Software.')
lines.push('')
lines.push('THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR')
lines.push('IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,')
lines.push('FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE')
lines.push('AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER')
lines.push('LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,')
lines.push('OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE')
lines.push('SOFTWARE.')
lines.push('```')
lines.push('')
section('BSD 3-Clause License（ieee754）', licFile('ieee754') ?? '')
section('ISC License（inherits）', licFile('inherits') ?? '')
section('Apache License 2.0（@eshaz/web-worker）', licFile('@eshaz/web-worker') ?? '')
section('SIL Open Font License 1.1（IBM Plex Sans JP）', licFile('@fontsource/ibm-plex-sans-jp') ?? '')

fs.writeFileSync('THIRD-PARTY-NOTICES.md', lines.join('\n') + '\n', 'utf8')
console.log('THIRD-PARTY-NOTICES.md generated:', lines.length, 'lines')

// 検証出力
const missing = []
if (!lgpl21) missing.push('lgpl-2.1')
if (!lgpl30) missing.push('lgpl-3.0')
if (!gpl30) missing.push('gpl-3.0（LGPL-3.0 が参照合体）')
for (const pkg of ['react', 'ws', 'buffer', 'ieee754', 'inherits', '@eshaz/web-worker', '@fontsource/ibm-plex-sans-jp', 'electron']) {
  if (!licFile(pkg)) missing.push(pkg)
}
if (missing.length > 0) {
  console.error('MISSING license texts:', missing.join(', '))
  process.exitCode = 1
} else {
  console.log('all license texts present')
}
