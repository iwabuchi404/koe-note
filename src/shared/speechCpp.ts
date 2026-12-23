/**
 * speechCpp - speech.cpp エンジンの共有定義（Phase 3）
 *
 * speech.cpp は OpenAI 互換 HTTP サーバー（`speech serve`）として
 * 子プロセスで動かす。入力は WAV のみ（16/24/32-bit PCM または f32、
 * 任意レートでサーバー側が自動リサンプル）。
 * 詳細: doc/research-speechcpp.md
 */

/** 文字起こしエンジン識別子 */
export const TRANSCRIPTION_ENGINES = {
  SPEECH_CPP: 'speech.cpp'
} as const

export type TranscriptionEngineId =
  (typeof TRANSCRIPTION_ENGINES)[keyof typeof TRANSCRIPTION_ENGINES]

/** 既定の文字起こしエンジン */
export const DEFAULT_TRANSCRIPTION_ENGINE: TranscriptionEngineId = TRANSCRIPTION_ENGINES.SPEECH_CPP

/** エンジンの表示名（設定画面・ステータスバーで共通） */
export const TRANSCRIPTION_ENGINE_LABELS: Record<TranscriptionEngineId, string> = {
  'speech.cpp': 'speech.cpp'
}

/**
 * 旧エンジン等の未知の識別子を含む保存データを表示するためのフォールバック。
 * transcript 等に残る過去のエンジン名を壊さず表示できるようにする。
 */
export function transcriptionEngineLabel(engine: string): string {
  return (TRANSCRIPTION_ENGINE_LABELS as Record<string, string>)[engine] ?? engine
}

/** speech.cpp サーバーの既定ポート（127.0.0.1 バインド） */
export const SPEECH_CPP_PORT = 8780

/** UI カタログ用のモデル定義（speech.cpp モデル名 ↔ 表示名） */
export interface SpeechCppModelDef {
  /** `speech serve` / API の model メンバーに渡す名前 */
  id: string
  /** 表示名 */
  label: string
  /** 短い補足説明（UI のモデル管理で表示可） */
  note?: string
  /** 非商用ライセンス限定モデルか（例: klab-asr-v1.0） */
  nonCommercial?: boolean
}

/**
 * speech.cpp v0.18.1 の全 15 ASR（recognition）モデル。
 * 優先順＝日本語実用候補 → 多言語主要候補 → 会話/ストリーミング/大型。
 */
export const SPEECH_CPP_MODELS: readonly SpeechCppModelDef[] = [
  { id: 'kanaria-v1.0', label: 'Kanaria v1.0（軽量・高速・日本語）' },
  { id: 'haas-ja-v1.0', label: 'Haas-ja v1.0（標準・高速・日本語）' },
  { id: 'haas-ja-v1.0-dialogue', label: 'Haas-ja v1.0 Dialogue（日本語会話特化）' },
  { id: 'parakeet-tdt_ctc-0.6b-ja', label: 'Parakeet 0.6B JA（高速・日本語）' },
  { id: 'parakeet-tdt_ctc-0.6b-ja-dialogue', label: 'Parakeet 0.6B JA Dialogue（日本語会話特化）' },
  { id: 'reazonspeech-v2', label: 'ReazonSpeech v2（日本語・長時間対応）' },
  { id: 'cohere-transcribe-2.0', label: 'Cohere Transcribe 2.0（高精度・14言語）' },
  { id: 'cohere-transcribe-2.0-nano', label: 'Cohere Transcribe 2.0 Nano（軽量・14言語）' },
  { id: 'qwen3-asr-0.6b', label: 'Qwen3-ASR 0.6B（軽量・30言語）' },
  { id: 'qwen3-asr-1.7b', label: 'Qwen3-ASR 1.7B（高精度・30言語）' },
  { id: 'parakeet-tdt-0.6b-v3', label: 'Parakeet 0.6B v3（25欧州言語）' },
  { id: 'nemotron-3.5-asr-streaming-0.6b', label: 'Nemotron 3.5 Streaming 0.6B（低遅延・28言語）' },
  { id: 'nemotron-3.5-asr-streaming-0.6b-ja-dialogue', label: 'Nemotron 3.5 Streaming JA Dialogue（低遅延・日本語会話）' },
  { id: 'nemotron-3.5-transcribe', label: 'Nemotron 3.5 Transcribe（超大型19GB・40言語）' }
]

/**
 * カタログから明示的に除外するモデル名。
 * KLab-ASR v1.0 は CC BY-NC 4.0（商用利用不可）のため配布対象から外す。
 * speech.exe のカタログには残るが UI には出さない。
 */
export const EXCLUDED_SPEECH_CPP_MODEL_IDS: readonly string[] = ['klab-asr-v1.0']

/** 既定モデル（軽量・高速・日本語・Apache 2.0） */
export const DEFAULT_SPEECH_CPP_MODEL = 'kanaria-v1.0'

// ---- `speech models --json` の応答（必要分のみ型化） ----

/** カタログ内の1ファイル（量子化タイプごとに1つ） */
export interface SpeechCppCatalogFile {
  /** 量子化タイプ（q8_0 / q6_k / f16 / f32 …） */
  type: string
  /** リポジトリ内のファイル名 */
  file: string
  size: number
  sha256: string
  url: string
  /** ローカルキャッシュ上のパス */
  path: string
  /** fetch 済みか */
  fetched: boolean
  /** 中断中の部分ダウンロードのバイト数（0=なし） */
  partial: number
}

export interface SpeechCppCatalogModel {
  /** `speech pull/rm/serve` に渡す名前（`:TYPE` で量子化指定可） */
  name: string
  repository: string
  revision: string
  /** 'recognition' が ASR。ほか synthesis/detection/diarization 等 */
  task: string
  languages: string[]
  files: SpeechCppCatalogFile[]
}

export interface SpeechCppCatalogJson {
  version: string
  /** モデルキャッシュのルート */
  directory: string
  models: SpeechCppCatalogModel[]
  /** 現行カタログが名指さない古いファイル */
  old: string[]
}

// ---- UI 向け統合ビュー ----

/**
 * 量子化タイプごとのファイル状態。
 * `speech models --json` の files[] に相当する。
 */
export interface SpeechCppModelVariant {
  type: string
  sizeBytes: number
  fetched: boolean
  partialBytes: number
}

/**
 * モデル管理画面に出す1行分。量子化は「既定タイプ」基準で集約する
 * （`speech pull NAME` は CLI が既定タイプを選んで fetch する）
 */
export interface SpeechCppModelInfo {
  name: string
  /** 表示名。カタログ外モデルは name のまま */
  label: string
  task: string
  languages: string[]
  /** 既定タイプの量子化タグ（例 'q8_0'）。ファイル未定義なら null */
  type: string | null
  /** 既定タイプのファイルサイズ */
  sizeBytes: number
  /** 既定タイプが fetch 済みか */
  fetched: boolean
  /** 中断中の部分ダウンロード（バイト） */
  partialBytes: number
  /** 全量子化バリエーション（既定タイプを先頭に files[] 順） */
  variants: SpeechCppModelVariant[]
  /** 非商用ライセンス限定モデルか */
  nonCommercial?: boolean
}

/** `'name:type'` 形式のモデル指定を分解する（type 未指定は null） */
export function parseSpeechCppModelSpec(spec: string): { name: string; type: string | null } {
  const separator = spec.indexOf(':')
  if (separator < 0) {
    return { name: spec.trim(), type: null }
  }
  return {
    name: spec.slice(0, separator).trim(),
    type: spec.slice(separator + 1).trim() || null
  }
}

/**
 * 指定モデル（`NAME` または `NAME:TYPE`）が fetch 済みか判定する。
 * type 未指定は既定モデルまたはいずれかの variant が fetch 済みなら true。
 */
export function isSpeechCppModelFetched(
  models: readonly SpeechCppModelInfo[],
  spec: string
): boolean {
  const { name, type } = parseSpeechCppModelSpec(spec)
  const model = models.find((candidate) => candidate.name === name)
  if (!model) return false
  const variants = model.variants ?? []
  if (type) {
    return variants.find((variant) => variant.type === type)?.fetched ?? false
  }
  return model.fetched || variants.some((variant) => variant.fetched)
}

/**
 * インストール済み speech.cpp モデルの選択肢を列挙する。
 * - 既定タイプが fetched: `name`
 * - 別量子化が fetched: `name:type`（ラベルに量子化を付記）
 */
export function listInstalledSpeechCppModels(
  models: readonly SpeechCppModelInfo[]
): Array<{ id: string; label: string }> {
  const options: Array<{ id: string; label: string }> = []
  for (const model of models) {
    const variants = model.variants ?? []
    if (model.fetched) {
      options.push({ id: model.name, label: model.label })
    }
    for (const variant of variants) {
      if (!variant.fetched) continue
      if (model.fetched && variant.type === model.type) continue
      options.push({
        id: `${model.name}:${variant.type}`,
        label: `${model.label}（${variant.type}）`
      })
    }
  }
  return options
}

/** pull 進捗の push イベント（main → renderer） */
export interface SpeechCppPullProgressEvent {
  model: string
  /** 0-100。解析不能な進捗は -1（不定） */
  percent: number
  message?: string
  bytesDownloaded?: number
  totalBytes?: number
  /** bytes/sec */
  speed?: number
  /** 完了・失敗の最終通知 */
  done?: boolean
  error?: string
  /** ユーザー操作による中断（エラーではない） */
  cancelled?: boolean
}

// ---- かんたん設定プリセット（UI-2） ----

/**
 * かんたん設定で使う 3 段階プリセット。
 * 純粋データとしてここに置き、UI とテストの両方から参照する。
 */
export interface EasyModelPreset {
  id: 'light' | 'balanced' | 'high'
  /** カード見出し（例: 軽量・低負荷） */
  title: string
  /** 短い特徴説明 */
  summary: string
  /** 適用するエンジン */
  engine: TranscriptionEngineId
  /** speech.cpp モデル指定（NAME または NAME:TYPE） */
  modelSpec: string
  /** フォールバック表示用の目安サイズ表記（カタログ取得前など） */
  approxSize: string
  /** 言語タグ表示 */
  languageLabel: string
}

export const EASY_MODEL_PRESETS: readonly EasyModelPreset[] = [
  {
    id: 'light',
    title: '軽量・低負荷',
    summary: '最速で動作。普段のメモや低スペック環境向け',
    engine: TRANSCRIPTION_ENGINES.SPEECH_CPP,
    modelSpec: 'kanaria-v1.0',
    approxSize: '約 270 MB',
    languageLabel: '日本語'
  },
  {
    id: 'balanced',
    title: '中精度・中負荷',
    summary: '速度と認識精度のバランスが良い日本語標準モデル',
    engine: TRANSCRIPTION_ENGINES.SPEECH_CPP,
    modelSpec: 'haas-ja-v1.0',
    approxSize: '約 630 MB',
    languageLabel: '日本語'
  },
  {
    id: 'high',
    title: '高精度・高負荷',
    summary: '高精度・多言語対応。重要な会議や英語混じりの会話向け',
    engine: TRANSCRIPTION_ENGINES.SPEECH_CPP,
    modelSpec: 'cohere-transcribe-2.0:q4_k',
    approxSize: '約 1.17 GB',
    languageLabel: '日本語・多言語（14言語）'
  }
]

/**
 * モデルと選択中 variant から保存・pull・serve に渡す spec（`NAME` or `NAME:TYPE`）を作る。
 * 既定タイプ（`model.type`）と同じ variant なら冗長な `:TYPE` を付けず `NAME` のまま返す。
 */
export function formatSpeechCppModelSpec(
  model: Pick<SpeechCppModelInfo, 'name' | 'type'>,
  variantType: string | null
): string {
  if (variantType === null || variantType === model.type) return model.name
  return `${model.name}:${variantType}`
}

/**
 * 現在の (engine, modelSpec) がいずれかのプリセットと完全一致すればそれを返す。
 * 一致しなければ null（＝詳細設定のカスタムモデル）。
 */
export function findMatchingEasyPreset(
  engine: TranscriptionEngineId,
  modelSpec: string
): EasyModelPreset | null {
  for (const preset of EASY_MODEL_PRESETS) {
    if (preset.engine === engine && preset.modelSpec === modelSpec) return preset
  }
  return null
}

/**
 * 指定 variantType に該当する variant を返す。
 * variantType が null の場合は既定タイプ（`model.type`）→ `variants[0]` の優先順で解決する。
 */
export function getSpeechCppVariant(
  model: SpeechCppModelInfo,
  variantType: string | null
): SpeechCppModelVariant | null {
  const variants = model.variants ?? []
  if (variants.length === 0) return null
  const target = variantType ?? model.type ?? variants[0].type
  return variants.find((v) => v.type === target) ?? null
}
