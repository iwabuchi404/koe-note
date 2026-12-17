/**
 * 文字起こし言語の共有定義テスト
 */
import { describe, it, expect } from 'vitest'
import {
  TRANSCRIPTION_LANGUAGES,
  normalizeTranscriptionLanguage
} from '@shared/languages'

describe('TRANSCRIPTION_LANGUAGES', () => {
  it('日本語＋主要多言語の定義順を持つ', () => {
    expect(TRANSCRIPTION_LANGUAGES.map((language) => language.code)).toEqual([
      'auto',
      'ja',
      'en',
      'zh',
      'ko',
      'fr',
      'de',
      'es',
      'pt',
      'it',
      'ru',
      'ar',
      'vi',
      'th'
    ])
  })
})

describe('normalizeTranscriptionLanguage', () => {
  it('対応言語コードはそのまま返す', () => {
    for (const { code } of TRANSCRIPTION_LANGUAGES) {
      expect(normalizeTranscriptionLanguage(code)).toBe(code)
    }
  })

  it('未知の値・非文字列は ja にフォールバックする', () => {
    for (const value of [undefined, null, 42, '', 'xx', 'EN', 'ja-JP']) {
      expect(normalizeTranscriptionLanguage(value)).toBe('ja')
    }
  })
})
