/**
 * 文字起こし言語の共有定義
 *
 * 多言語モデル（Cohere Transcribe 2.0 / Qwen3-ASR / Nemotron など）を
 * 活かせるよう、UI・録音設定・ジョブで同じ言語コードを使う。
 */

export const TRANSCRIPTION_LANGUAGES = [
  { code: 'auto', label: '自動検出' },
  { code: 'ja', label: '日本語' },
  { code: 'en', label: '英語（English）' },
  { code: 'zh', label: '中国語（中文）' },
  { code: 'ko', label: '韓国語（한국어）' },
  { code: 'fr', label: 'フランス語（Français）' },
  { code: 'de', label: 'ドイツ語（Deutsch）' },
  { code: 'es', label: 'スペイン語（Español）' },
  { code: 'pt', label: 'ポルトガル語（Português）' },
  { code: 'it', label: 'イタリア語（Italiano）' },
  { code: 'ru', label: 'ロシア語（Русский）' },
  { code: 'ar', label: 'アラビア語（العربية）' },
  { code: 'vi', label: 'ベトナム語（Tiếng Việt）' },
  { code: 'th', label: 'タイ語（ไทย）' }
] as const

export type TranscriptionLanguage = (typeof TRANSCRIPTION_LANGUAGES)[number]['code']

const LANGUAGE_CODES: ReadonlySet<string> = new Set(
  TRANSCRIPTION_LANGUAGES.map((language) => language.code)
)

/** 未知の値・旧設定は既定の日本語として扱う */
export function normalizeTranscriptionLanguage(value: unknown): TranscriptionLanguage {
  if (typeof value === 'string' && LANGUAGE_CODES.has(value)) {
    return value as TranscriptionLanguage
  }
  return 'ja'
}
