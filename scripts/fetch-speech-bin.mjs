/**
 * fetch-speech-bin - speech.cpp バイナリを GitHub Releases から取得する
 *
 * 使い方:
 *   npm run fetch:speech-bin            # 既定バージョンを取得
 *   SPEECH_CPP_VERSION=0.12.0 npm run fetch:speech-bin
 *
 * speech-bin/speech.exe を配置する（単体で動作、dll は不要）。
 * zip の展開には Windows 同梱の tar.exe（bsdtar, zip 対応）を使う。
 */
import { chmodSync, copyFileSync, existsSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { writeFile, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const VERSION = process.env.SPEECH_CPP_VERSION ?? '0.18.1'

function resolvePlatform(platform = process.platform, arch = process.arch) {
  if (platform === 'win32') return 'windows-x64-vulkan'
  if (platform === 'darwin' && arch === 'arm64') return 'macos-arm64-metal'
  if (platform === 'linux' && arch === 'x64') return 'linux-x64-vulkan'
  throw new Error(
    `未対応のプラットフォームです (platform=${platform}, arch=${arch})。` +
      'SPEECH_CPP_PLATFORM 環境変数で取得対象を明示してください（例: windows-x64-vulkan）'
  )
}

const PLATFORM = process.env.SPEECH_CPP_PLATFORM ?? resolvePlatform()
const URL = `https://github.com/nyosegawa/speech.cpp/releases/download/v${VERSION}/speech-${VERSION}-${PLATFORM}.zip`

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outDir = path.join(repoRoot, 'speech-bin')
const exeName = process.platform === 'win32' ? 'speech.exe' : 'speech'

async function main() {
  console.log(`speech.cpp v${VERSION} (${PLATFORM}) を取得します`)
  console.log(`  ${URL}`)

  const res = await fetch(URL, { redirect: 'follow' })
  if (!res.ok || !res.body) {
    throw new Error(`ダウンロード失敗: HTTP ${res.status}`)
  }

  const tmp = await mkdtemp(path.join(tmpdir(), 'speech-bin-'))
  const zipPath = path.join(tmp, 'speech.zip')
  try {
    // zip を一時ファイルへ
    const buf = Buffer.from(await res.arrayBuffer())
    await writeFile(zipPath, buf)
    console.log(`  ${(buf.length / 1e6).toFixed(1)}MB ダウンロード完了`)

    // tar（bsdtar）で展開して speech.exe だけ取り出す
    execFileSync('tar', ['-xf', zipPath, '-C', tmp], { stdio: 'inherit' })
    const candidates = [
      path.join(tmp, exeName),
      path.join(tmp, 'bin', exeName)
    ]
    const found = candidates.find((candidate) => existsSync(candidate))
    if (!found) {
      throw new Error(`zip 内に ${exeName} が見つかりません`)
    }

    mkdirSync(outDir, { recursive: true })
    const dest = path.join(outDir, exeName)
    copyFileSync(found, dest)
    if (process.platform !== 'win32') {
      chmodSync(dest, 0o755)
    }
    const size = statSync(dest).size
    if (size < 1_000_000) {
      throw new Error(`配置した ${exeName} が小さすぎます（${size}B）— 展開失敗の疑い`)
    }
    console.log(`  ${dest} に配置しました（${(size / 1e6).toFixed(1)}MB）`)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(`fetch-speech-bin: ${error.message}`)
  process.exit(1)
})
