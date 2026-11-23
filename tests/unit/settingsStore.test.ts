/**
 * settingsStore - settings.json の読み書き（Electron 非依存）
 *
 * settings:save で書いた値が settings:load で同じ値として読めること、
 * 破損ファイル・欠損フィールドが既定値に落ちることを担保する。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { readSettingsFile, writeSettingsFile } from '@main/services/settingsStore'
import type { AppSettings } from '@shared/types'

const DEFAULTS: AppSettings = {
  saveFolder: '/default/recordings',
  audioQuality: 'medium',
  defaultVolume: 0.8,
  defaultInputDevice: '',
  mp3Bitrate: 192,
  autoTranscribe: false
}

describe('settingsStore', () => {
  let dir: string
  let filePath: string

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koenote-settings-'))
    filePath = path.join(dir, 'settings.json')
  })

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('ファイルが無い場合は既定値を返す', () => {
    expect(readSettingsFile(filePath, DEFAULTS)).toEqual(DEFAULTS)
  })

  it('書いた値がそのまま読める（saveFolder 反映）', () => {
    writeSettingsFile(filePath, { ...DEFAULTS, saveFolder: 'D:\\work\\new-recs' }, DEFAULTS)
    const loaded = readSettingsFile(filePath, DEFAULTS)
    expect(loaded.saveFolder).toBe('D:\\work\\new-recs')
    // 未指定フィールドは既定値で埋まる
    expect(loaded.mp3Bitrate).toBe(192)
  })

  it('既存ファイルの一部フィールドだけがあっても既定値で埋まる', () => {
    fs.writeFileSync(filePath, JSON.stringify({ saveFolder: '/custom' }))
    const loaded = readSettingsFile(filePath, DEFAULTS)
    expect(loaded.saveFolder).toBe('/custom')
    expect(loaded.audioQuality).toBe('medium')
    expect(loaded.autoTranscribe).toBe(false)
  })

  it('破損 JSON は既定値にフォールバック', () => {
    fs.writeFileSync(filePath, '{not json')
    expect(readSettingsFile(filePath, DEFAULTS)).toEqual(DEFAULTS)
  })
})
