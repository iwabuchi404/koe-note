/**
 * マイク使用許可（OS のプライバシー設定）の取得
 *
 * Electron の systemPreferences.getMediaAccessStatus は Windows 全体の設定しか見ない。
 * Store 版（MSIX/appx）はパッケージ単位の同意を持ち、未回答（Prompt）だと
 * 同意ダイアログが出ないまま getUserMedia が「無音のストリーム」を返す。
 * そのため Store 版のときだけ同意ストアのレジストリを直接読む。
 * 経緯と実測は doc/store-mic-permission-plan.md
 */
import { execFile } from 'child_process'
import path from 'path'
import type { MicrophoneAccess } from '@shared/types'

const CONSENT_STORE_KEY =
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone'

/**
 * インストールフォルダ名からパッケージファミリー名（PFN）を組み立てる
 *
 * フォルダ名は `Name_Version_Arch_ResourceId_PublisherId`
 * （例: frogworks404.KoeNote_1.0.2.0_x64__aze6zz7g49j8j）。
 * パッケージ名に `_` は使えないため `_` 区切りで分解できる。
 */
export function packageFamilyNameFromExecPath(execPath: string): string | null {
  // execPath は ...\WindowsApps\<フォルダ>\app\KoeNote.exe
  const parts = path.win32.normalize(execPath).split('\\')
  const index = parts.findIndex(p => p.toLowerCase() === 'windowsapps')
  const folder = index >= 0 ? parts[index + 1] : undefined
  if (!folder) return null
  const fields = folder.split('_')
  if (fields.length !== 5 || !fields[0] || !fields[4]) return null
  return `${fields[0]}_${fields[4]}`
}

/** `reg query` の出力から Value（REG_SZ）を取り出す */
export function parseConsentValue(regOutput: string): string | null {
  const match = regOutput.match(/^\s*Value\s+REG_SZ\s+(\S+)\s*$/m)
  return match ? match[1] : null
}

/** 同意ストアの値を許可状態へ変換する */
export function consentValueToAccess(value: string | null): MicrophoneAccess {
  if (value === 'Allow') return 'granted'
  // Prompt は full trust アプリでは同意ダイアログが出ないため実質拒否
  if (value === 'Deny' || value === 'Prompt') return 'denied'
  return 'unknown'
}

/** レジストリから値を読む（キーが無い・失敗時は null） */
const queryConsentValue = (pfn: string): Promise<string | null> =>
  new Promise(resolve => {
    execFile(
      'reg',
      ['query', `${CONSENT_STORE_KEY}\\${pfn}`, '/v', 'Value'],
      { windowsHide: true, timeout: 5000 },
      (error, stdout) => resolve(error ? null : parseConsentValue(stdout))
    )
  })

export interface MicrophoneAccessDeps {
  platform: NodeJS.Platform
  windowsStore: boolean
  execPath: string
  getMediaAccessStatus: () => string
  queryConsentValue: (pfn: string) => Promise<string | null>
}

/** 許可状態を返す。判定できないときは unknown（録音は止めない） */
export async function getMicrophoneAccess(deps: MicrophoneAccessDeps): Promise<MicrophoneAccess> {
  if (deps.platform !== 'win32' && deps.platform !== 'darwin') return 'unknown'

  const status = deps.getMediaAccessStatus()
  if (status === 'denied' || status === 'restricted') return 'denied'
  if (deps.platform === 'darwin' || !deps.windowsStore) {
    // mac の not-determined は getUserMedia 時に OS のダイアログが出るため止めない
    return status === 'granted' ? 'granted' : 'unknown'
  }

  const pfn = packageFamilyNameFromExecPath(deps.execPath)
  if (!pfn) return 'unknown'
  return consentValueToAccess(await deps.queryConsentValue(pfn))
}

/** 実環境の依存で組み立てる */
export const createMicrophoneAccessDeps = (
  getMediaAccessStatus: () => string
): MicrophoneAccessDeps => ({
  platform: process.platform,
  windowsStore: process.windowsStore === true,
  execPath: process.execPath,
  getMediaAccessStatus,
  queryConsentValue
})

/** OS のマイク設定画面の URI */
export function microphoneSettingsUri(platform: NodeJS.Platform): string | null {
  if (platform === 'win32') return 'ms-settings:privacy-microphone'
  if (platform === 'darwin') return 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone'
  return null
}
