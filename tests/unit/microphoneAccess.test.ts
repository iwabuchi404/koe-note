import { describe, it, expect, vi } from 'vitest'
import {
  consentValueToAccess,
  getMicrophoneAccess,
  microphoneSettingsUri,
  packageFamilyNameFromExecPath,
  parseConsentValue,
  type MicrophoneAccessDeps
} from '../../src/main/services/microphoneAccess'

const STORE_EXEC =
  'C:\\Program Files\\WindowsApps\\frogworks404.KoeNote_1.0.2.0_x64__aze6zz7g49j8j\\app\\KoeNote.exe'

const makeDeps = (over: Partial<MicrophoneAccessDeps> = {}): MicrophoneAccessDeps => ({
  platform: 'win32',
  windowsStore: true,
  execPath: STORE_EXEC,
  getMediaAccessStatus: () => 'granted',
  queryConsentValue: vi.fn().mockResolvedValue('Allow'),
  ...over
})

describe('packageFamilyNameFromExecPath', () => {
  it('インストールフォルダ名から Name_PublisherId を組み立てる', () => {
    expect(packageFamilyNameFromExecPath(STORE_EXEC)).toBe('frogworks404.KoeNote_aze6zz7g49j8j')
  })

  it('WindowsApps 配下でなければ null', () => {
    expect(packageFamilyNameFromExecPath('D:\\work\\KoeNote\\release\\KoeNote.exe')).toBeNull()
  })

  it('フォルダ名の形式が違えば null', () => {
    expect(packageFamilyNameFromExecPath('C:\\Program Files\\WindowsApps\\Foo\\app\\KoeNote.exe')).toBeNull()
  })
})

describe('parseConsentValue', () => {
  it('reg query の出力から Value を取り出す', () => {
    const out = '\r\nHKEY_CURRENT_USER\\...\\frogworks404.KoeNote_aze6zz7g49j8j\r\n    Value    REG_SZ    Prompt\r\n\r\n'
    expect(parseConsentValue(out)).toBe('Prompt')
  })

  it('Value が無ければ null', () => {
    expect(parseConsentValue('')).toBeNull()
  })
})

describe('consentValueToAccess', () => {
  it('Allow は granted、Deny / Prompt は denied、それ以外は unknown', () => {
    expect(consentValueToAccess('Allow')).toBe('granted')
    expect(consentValueToAccess('Deny')).toBe('denied')
    expect(consentValueToAccess('Prompt')).toBe('denied')
    expect(consentValueToAccess(null)).toBe('unknown')
  })
})

describe('getMicrophoneAccess', () => {
  it('Store 版はパッケージ単位の同意（Prompt）を denied と判定する', async () => {
    const deps = makeDeps({ queryConsentValue: vi.fn().mockResolvedValue('Prompt') })
    expect(await getMicrophoneAccess(deps)).toBe('denied')
    expect(deps.queryConsentValue).toHaveBeenCalledWith('frogworks404.KoeNote_aze6zz7g49j8j')
  })

  it('Store 版で Allow なら granted', async () => {
    expect(await getMicrophoneAccess(makeDeps())).toBe('granted')
  })

  it('Windows 全体で拒否されていればレジストリを読まずに denied', async () => {
    const deps = makeDeps({ getMediaAccessStatus: () => 'denied' })
    expect(await getMicrophoneAccess(deps)).toBe('denied')
    expect(deps.queryConsentValue).not.toHaveBeenCalled()
  })

  it('Store 版以外はレジストリを読まない', async () => {
    const deps = makeDeps({ windowsStore: false })
    expect(await getMicrophoneAccess(deps)).toBe('granted')
    expect(deps.queryConsentValue).not.toHaveBeenCalled()
  })

  it('PFN が組み立てられなければ unknown', async () => {
    expect(await getMicrophoneAccess(makeDeps({ execPath: 'C:\\x\\KoeNote.exe' }))).toBe('unknown')
  })

  it('mac の not-determined は止めない（unknown）', async () => {
    const deps = makeDeps({ platform: 'darwin', getMediaAccessStatus: () => 'not-determined' })
    expect(await getMicrophoneAccess(deps)).toBe('unknown')
  })

  it('Linux は unknown', async () => {
    expect(await getMicrophoneAccess(makeDeps({ platform: 'linux' }))).toBe('unknown')
  })
})

describe('microphoneSettingsUri', () => {
  it('OS ごとの設定画面 URI', () => {
    expect(microphoneSettingsUri('win32')).toBe('ms-settings:privacy-microphone')
    expect(microphoneSettingsUri('darwin')).toContain('Privacy_Microphone')
    expect(microphoneSettingsUri('linux')).toBeNull()
  })
})
