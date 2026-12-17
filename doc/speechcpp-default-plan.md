# KoeNote speech.cpp 既定化・v0.18.1 最新化・新モデル対応プラン（仕様・手順・進捗）

（2026-12-15 作成。実装手順・厳守事項は `doc/speechcpp-default-handoff.md` を参照）

状態: **完了（SC-1〜SC-5 すべて完了）**

---

## 1. 目的と合意事項

1. **既定エンジンを `speech.cpp` へ移行する**（`faster-whisper` / Kotoba-Whisper も引き続き切替・共存可能に保つ）。
2. **既定モデルを `kanaria-v1.0` にする**（280MB・軽量高速・日本語句読点あり・Apache 2.0。ユーザー合意済み）。
3. **`faster-whisper` Python サーバーの起動を遅延起動化する**（`speech.cpp` 利用時に毎回 Python サーバーが裏で起動する無駄をなくし、`faster-whisper` 選択・利用時だけ自動起動する）。
4. **`speech.cpp` バイナリを `v0.18.1` へ最新化し、全 15 ASR モデル＋多言語設定に対応する**。
5. **量子化（`NAME[:TYPE]`）は今回「内部契約＋標準量子化表示」まで**とし、UI 上の量子化セレクタや設定画面全体の再編は次の「UI・設定整理」フェーズでまとめて行う（ユーザー合意済み）。

---

## 2. 現状のコード実態（2026-12-15 調査済み）

| 箇所 | 現状 | 課題 |
|---|---|---|
| `src/shared/speechCpp.ts` | `DEFAULT_SPEECH_CPP_MODEL = 'parakeet-tdt_ctc-0.6b-ja'`、`SPEECH_CPP_MODELS` は 5 モデル固定、`DEFAULT_TRANSCRIPTION_ENGINE` 未定義 | 既定エンジン定数が無くフォールバックが各所に散在。v0.18.1 の新モデル（Kanaria / Cohere 2.0・Nano / Haas Dialogue / Nemotron 等）が未定義 |
| `SettingsContext` / `StatusBar` / `useStartConversation` / `liveTranscription` | `TRANSCRIPTION_ENGINES.FASTER_WHISPER` を直接ハードコード | 一括切替しにくく既定値がズレやすい |
| `src/main/main.ts` (L181-185) | `app.whenReady()` で無条件に `whisperServer.start()` を実行 | `speech.cpp` 既定化後も毎回 Python サーバーが立ち上がってしまう |
| `scripts/fetch-speech-bin.mjs` | `VERSION = '0.11.0'` 固定、`PLATFORM = 'windows-x64-vulkan'` 固定 | `v0.18.1` 未追従・macOS/Linux の既定判定なし |
| `src/main/services/speechCppModels.ts` | `toModelInfo` が `files[0]` のみ集約（`variants` なし） | 将来の `NAME:TYPE`（例: `cohere-transcribe-2.0:q4_k`）指定に対応できない |
| `SpeechCppModelManager.tsx` | 見出しが「speech.cpp モデル（実験的エンジン）」、言語タグが `ja` のみ表示 | 既定エンジン化と矛盾。多言語モデル・非商用モデルの情報が出ない |
| 言語設定（5 箇所） | `SupportedLanguage = 'ja' \| 'en' \| 'auto'`（`settings/types.ts`, `RecordingContext.tsx`, `recording/types.ts`, `useStartConversation.ts`, `SettingsModal.tsx`） | `useStartConversation.ts` が `ja/en/auto` 以外を `ja` に潰すため多言語モデルを活かせない |

---

## 3. 詳細仕様（SC-1 〜 SC-5）

### SC-1：`speech.cpp` 既定化 ＆ 既定モデル `kanaria-v1.0` への統一

#### 仕様
1. **共有定数の一元化（`src/shared/speechCpp.ts`）**
   - `export const DEFAULT_TRANSCRIPTION_ENGINE: TranscriptionEngineId = TRANSCRIPTION_ENGINES.SPEECH_CPP` を新設する。
   - `DEFAULT_SPEECH_CPP_MODEL` を `'kanaria-v1.0'` に変更する。
2. **フォールバックの一本化**
   - 以下のハードコード `TRANSCRIPTION_ENGINES.FASTER_WHISPER` を `DEFAULT_TRANSCRIPTION_ENGINE` へ統一する:
     - `src/renderer/features/settings/SettingsContext.tsx`（`DEFAULT_SETTINGS.transcription.engine`）
     - `src/renderer/app/components/StatusBar/StatusBar.tsx`（`settings.transcription.engine ?? DEFAULT_TRANSCRIPTION_ENGINE`）
     - `src/renderer/features/workspace/useStartConversation.ts`（`settings.transcription.engine ?? DEFAULT_TRANSCRIPTION_ENGINE`）
     - `src/main/ipc/liveTranscription.ts`（`options?.engine ?? DEFAULT_TRANSCRIPTION_ENGINE` で判定するよう修正。`options?.engine` 未指定時も `speech.cpp` 既定と一致させる）
   - **既存ユーザーの後方互換**:
     - `localStorage` に `engine: 'faster-whisper'` が既に保存されているユーザーの設定はそのまま尊重する（`SettingsContext.loadSettings` の浅マージ仕様により自動維持）。
     - `localStorage` に旧データ（`engine` フィールド無し）が入っている場合は、`DEFAULT_SETTINGS` とのマージで `speech.cpp` になる。
3. **既存ユニットテストの追従**
   - 既定エンジン／既定モデルを検証しているテスト（`tests/unit/settingsContext.test.tsx`, `tests/unit/startConversation.test.ts`, `tests/unit/StatusBar.test.tsx`, `tests/unit/RecordingContext.test.tsx` 等）を新既定値（`speech.cpp` / `kanaria-v1.0`）に更新しつつ、`faster-whisper` 選択時の動作テストも必ず残す（共存の回帰防止）。

#### 対象ファイル
- `src/shared/speechCpp.ts`
- `src/renderer/features/settings/SettingsContext.tsx`
- `src/renderer/app/components/StatusBar/StatusBar.tsx`
- `src/renderer/features/workspace/useStartConversation.ts`
- `src/main/ipc/liveTranscription.ts`
- 関連ユニットテスト

---

### SC-2：`faster-whisper` Python サーバーの遅延起動化

#### 仕様
1. **起動時の無条件自動起動を廃止（`src/main/main.ts`）**
   - `app.whenReady()` 内の無条件 `whisperServer.start()` 呼び出しを削除する（`speech.cpp` 既定利用時に Python プロセスを起動しない）。
   - `before-quit` 時の `whisperServer.stop()` はそのまま維持（起動していなければ no-op なので安全）。
2. **`main` 側の遅延起動ヘルパー（`src/main/services/whisperServer.ts`）**
   - `WhisperServerService` に `ensureRunning(): Promise<boolean>`（または同等の公開メソッド）を追加する:
     - `this.getStatus().isRunning` が `true`、または `await this.isServerReachable()` が `true` なら即 `true` を返す（外部サーバー含む）。
     - 起動処理が既に進行中であれば二重起動せず既存 Promise を合流する。
     - 未起動なら `this.start()` を実行して結果を返す。
3. **`faster-whisper` 利用経路からの遅延起動**
   - `src/main/ipc/register.ts` で `registerLiveTranscriptionIpc(ctx)` に `MainContext` を渡す。
   - `src/main/ipc/liveTranscription.ts`: `engine === TRANSCRIPTION_ENGINES.FASTER_WHISPER` の `connect` 時に `await ctx.whisperServer.ensureRunning()` を先に実行する（失敗しても既存どおり接続エラーを返す）。
   - `src/main/ipc/transcriptionJobs.ts`: `transcribeFileFor` で `engine === TRANSCRIPTION_ENGINES.FASTER_WHISPER` のジョブ実行前に `await ctx.whisperServer.ensureRunning()` を呼ぶ。
   - `src/renderer/features/transcription/useTranscriptionStatus.ts`: `engine === TRANSCRIPTION_ENGINES.FASTER_WHISPER` が選択されていて、かつインストール済みモデルが存在し、サーバーが未起動（`isRunning === false`）の場合は、1 回だけ `window.electronAPI.speechStartServer()` を非ブロッキングで自動試行する（`faster-whisper` 選択ユーザーが手動起動を強いられないようにする）。失敗時はそのまま `'server-stopped'` 状態を表示。
4. **ユニットテスト追加**
   - `WhisperServerService.ensureRunning()` のユニットテスト（既起動時 no-op、外部サーバー検出時 no-op、未起動時 start、並行呼出時の重複起動防止）。
   - `useTranscriptionStatus` / `StatusBar.test.tsx`: `speech.cpp` 選択時は `speechStartServer` を呼ばないこと、`faster-whisper` 選択＋モデルあり＋サーバー停止時は遅延起動を試行することを検証。

#### 対象ファイル
- `src/main/main.ts`
- `src/main/services/whisperServer.ts`
- `src/main/ipc/register.ts`
- `src/main/ipc/liveTranscription.ts`
- `src/main/ipc/transcriptionJobs.ts`
- `src/renderer/features/transcription/useTranscriptionStatus.ts`
- 関連ユニットテスト

---

### SC-3：`speech.cpp` バイナリ `v0.18.1` 最新化 ＆ OS 別取得対応

#### 仕様
1. **`scripts/fetch-speech-bin.mjs` の更新**
   - 既定 `VERSION` を `'0.11.0'` → **`'0.18.1'`** に更新する。
   - 既定 `PLATFORM` を実行環境の `process.platform` / `process.arch` から自動決定する関数を追加（`SPEECH_CPP_PLATFORM` 環境変数で従来どおり上書き可能）:
     - `win32` → `'windows-x64-vulkan'`
     - `darwin` (`arm64`) → `'macos-arm64-metal'`
     - `linux` (`x64`) → `'linux-x64-vulkan'`
     - その他は明示エラーで `SPEECH_CPP_PLATFORM` 指定を案内
   - 展開後の実行権限（非 Windows 環境で `chmodSync(dest, 0o755)`）を付与する。
2. **CI キャッシュ連動の確認**
   - `.github/workflows/ci.yml` の `package` ジョブは `hashFiles('scripts/fetch-speech-bin.mjs')` をキャッシュキーにしているため、`fetch-speech-bin.mjs` のバージョン更新で自動的に `v0.18.1` キャッシュへ切り替わることを確認する。

#### 対象ファイル
- `scripts/fetch-speech-bin.mjs`

---

### SC-4：`v0.18.1` 全 15 ASR モデル対応・量子化内部契約・多言語設定拡張

#### 仕様
1. **モデルメタデータ拡充（`src/shared/speechCpp.ts`）**
   - `SpeechCppModelDef` を拡張する:
     ```ts
     export interface SpeechCppModelDef {
       id: string
       label: string
       /** 短い補足説明（UI のモデル管理で表示可） */
       note?: string
       /** 非商用ライセンス限定モデルか（例: klab-asr-v1.0） */
       nonCommercial?: boolean
     }
     ```
   - `SPEECH_CPP_MODELS` を `speech.cpp v0.18.1` の全 15 recognition モデルに対応させる（優先順＝日本語実用候補→多言語主要候補→会話/ストリーミング/大型）:
     1. `kanaria-v1.0` — `Kanaria v1.0（軽量・高速・日本語）`
     2. `haas-ja-v1.0` — `Haas-ja v1.0（標準・高速・日本語）`
     3. `haas-ja-v1.0-dialogue` — `Haas-ja v1.0 Dialogue（日本語会話特化）`
     4. `parakeet-tdt_ctc-0.6b-ja` — `Parakeet 0.6B JA（高速・日本語）`
     5. `parakeet-tdt_ctc-0.6b-ja-dialogue` — `Parakeet 0.6B JA Dialogue（日本語会話特化）`
     6. `reazonspeech-v2` — `ReazonSpeech v2（日本語・長時間対応）`
     7. `cohere-transcribe-2.0` — `Cohere Transcribe 2.0（高精度・14言語）`
     8. `cohere-transcribe-2.0-nano` — `Cohere Transcribe 2.0 Nano（軽量・14言語）`
     9. `qwen3-asr-0.6b` — `Qwen3-ASR 0.6B（軽量・30言語）`
     10. `qwen3-asr-1.7b` — `Qwen3-ASR 1.7B（高精度・30言語）`
     11. `parakeet-tdt-0.6b-v3` — `Parakeet 0.6B v3（25欧州言語）`
     12. `nemotron-3.5-asr-streaming-0.6b` — `Nemotron 3.5 Streaming 0.6B（低遅延・28言語）`
     13. `nemotron-3.5-asr-streaming-0.6b-ja-dialogue` — `Nemotron 3.5 Streaming JA Dialogue（低遅延・日本語会話）`
     14. `nemotron-3.5-transcribe` — `Nemotron 3.5 Transcribe（超大型19GB・40言語）`
     15. `klab-asr-v1.0` — `KLab-ASR v1.0（日本語・句読点なし・非商用）`（`nonCommercial: true`）
   - カタログに未登録の新モデルが将来 `speech models --json` から返っても壊れず `name` をそのまま表示するフォールバックは維持する。
2. **量子化バリエーションの内部契約（`NAME[:TYPE]` 対応）**
   - `SpeechCppModelVariant` 型を追加:
     ```ts
     export interface SpeechCppModelVariant {
       type: string
       sizeBytes: number
       fetched: boolean
       partialBytes: number
     }
     ```
   - `SpeechCppModelInfo` に `variants: SpeechCppModelVariant[]` と `nonCommercial?: boolean` を追加（既存の `type` / `sizeBytes` / `fetched` / `partialBytes` は既定タイプ `files[0]` 基準で後方互換維持）。
   - 純粋関数を `src/shared/speechCpp.ts` に追加しユニットテストを書く:
     - `parseSpeechCppModelSpec(spec: string): { name: string; type: string | null }`（`'cohere-transcribe-2.0:q4_k'` → `{ name: 'cohere-transcribe-2.0', type: 'q4_k' }`、`'kanaria-v1.0'` → `{ name: 'kanaria-v1.0', type: null }`）
     - `isSpeechCppModelFetched(models: readonly SpeechCppModelInfo[], spec: string): boolean`（`type` 指定ありなら該当 variant の `fetched`、なしなら既定 `model.fetched` または `variants` 内の先頭 `fetched` を判定）
     - `listInstalledSpeechCppModels(models: readonly SpeechCppModelInfo[]): Array<{ id: string; label: string }>`（既定タイプが fetched なら `name`、別量子化が fetched なら `name:type`（ラベルに量子化付記）として選択肢を列挙）
   - `useTranscriptionStatus.ts`・`SettingsModal.tsx`・`ConversationMenu.tsx` で上記純粋関数を使うことで、将来 `NAME:TYPE` で取得したモデルもステータス判定・ドロップダウン選択・`speech serve` がそのまま動作する。
   - **UI の量子化セレクタは今回は追加しない**（次の UI・設定整理フェーズで対応）。
3. **多言語設定の拡張（`src/shared/languages.ts` 新設）**
   - `TRANSCRIPTION_LANGUAGES`（配列: `{ code, label }`）と `TranscriptionLanguage` 型、`normalizeTranscriptionLanguage(value: unknown): TranscriptionLanguage`（未知値は `'ja'` にフォールバック）を `src/shared/languages.ts` に集約する。
   - 対応言語リスト:
     - `auto`: 自動検出
     - `ja`: 日本語
     - `en`: 英語（English）
     - `zh`: 中国語（中文）
     - `ko`: 韓国語（한국어）
     - `fr`: フランス語（Français）
     - `de`: ドイツ語（Deutsch）
     - `es`: スペイン語（Español）
     - `pt`: ポルトガル語（Português）
     - `it`: イタリア語（Italiano）
     - `ru`: ロシア語（Русский）
     - `ar`: アラビア語（العربية）
     - `vi`: ベトナム語（Tiếng Việt）
     - `th`: タイ語（ไทย）
   - `settings/types.ts` の `SupportedLanguage` を `TranscriptionLanguage` の再エクスポートに変更し、`RecordingContext.tsx` / `recording/types.ts` / `useStartConversation.ts` の `'ja' | 'en' | 'auto'` ハードコードを `TranscriptionLanguage`（`normalizeTranscriptionLanguage`）へ置換する。
   - `SettingsModal.tsx` の言語 `<select>` を `TRANSCRIPTION_LANGUAGES` から生成する。
4. **`SpeechCppModelManager.tsx` の最小限の表記調整**
   - 見出しの `speech.cpp モデル（実験的エンジン）` → `speech.cpp モデル` に変更（既定エンジン化との矛盾解消）。
   - 言語バッジを `ja` 固定ではなく、`model.languages` に応じて分かりやすく表示する（例: `['ja']` → `日本語`、複数言語（≥2）→ `多言語（${model.languages.length}言語）`、空/any → 非表示）。
   - `model.nonCommercial` が `true` のモデルは控えめなバッジ `非商用のみ` を表示する。
   - 並び順は `SPEECH_CPP_MODELS` 定義順を優先し、定義外のモデルは後ろに並べる（`parseCatalog` 側または UI 側で安定ソート）。

#### 対象ファイル
- `src/shared/speechCpp.ts`
- `src/shared/languages.ts`（新設）
- `src/main/services/speechCppModels.ts`
- `src/renderer/features/settings/types.ts`
- `src/renderer/features/settings/SettingsModal.tsx`
- `src/renderer/features/recording/RecordingContext.tsx`
- `src/renderer/features/recording/types.ts`
- `src/renderer/features/workspace/useStartConversation.ts`
- `src/renderer/features/transcription/useTranscriptionStatus.ts`
- `src/renderer/features/conversation/ConversationMenu.tsx`
- `src/renderer/features/models/SpeechCppModelManager.tsx`
- ユニットテスト: `tests/unit/speechCppModels.test.ts`（拡充）, `tests/unit/speechCpp.test.ts`（純粋関数テスト新設）, `tests/unit/languages.test.ts`（新設）, `tests/unit/modelsUi.test.tsx`, `tests/unit/startConversation.test.ts`

---

### SC-5：統合検証 ＆ 実バイナリ確認

#### 確認項目
1. `npm run verify`（`typecheck` + `test`）がエラー 0・全件 pass すること
2. `npm run build`（main / preload / renderer）がエラー 0 で通ること
3. ネットワーク環境が許す場合、`npm run fetch:speech-bin` で `speech.cpp v0.18.1` を取得し、`speech-bin/speech.exe models --json` の出力が `parseCatalog` でエラーなく全 15 recognition モデルとして解釈できることを検証（取得できた `speech-bin/speech.exe` は gitignore 対象のためコミットには含まれない）
4. 本ドキュメント §4 進捗表と §5 作業ログを更新

---

## 4. ステップと進捗

| # | 内容 | 完了条件 | 進捗 |
|---|---|---|---|
| SC-1 | `speech.cpp` 既定化 ＆ 既定モデル `kanaria-v1.0` 統一 | 既定値一元化、既存設定互換維持、テスト更新・通過 | 完了 |
| SC-2 | `faster-whisper` Python サーバーの遅延起動化 | 起動時無条件 start 削除、遅延起動＋ユニットテスト通過 | 完了 |
| SC-3 | `scripts/fetch-speech-bin.mjs` の `v0.18.1` 最新化・OS 別対応 | バージョン更新・プラットフォーム自動判定・構文確認 | 完了 |
| SC-4 | v0.18.1 全 15 モデル対応・量子化内部契約・多言語設定拡張 | 純粋関数テスト追加・UI 表記更新・`verify`/`build` 通過 | 完了 |
| SC-5 | 統合検証 ＆ 実バイナリ確認（可能なら） | `npm run verify` / `npm run build` 全通過、ログ更新 | 完了 |

---

## 5. 作業ログ

- 2026-12-15 プラン作成（ユーザー合意: 既定エンジン=`speech.cpp`、`faster-whisper` 共存、既定モデル=`kanaria-v1.0`、量子化は内部契約までで UI セレクタは次の UI 整理フェーズ）
- 2026-12-15 SC-1 完了:
  - `src/shared/speechCpp.ts`: `DEFAULT_TRANSCRIPTION_ENGINE = 'speech.cpp'` 新設、`DEFAULT_SPEECH_CPP_MODEL = 'kanaria-v1.0'` 変更
  - `SettingsContext.tsx` / `StatusBar.tsx` / `useStartConversation.ts` / `src/main/ipc/liveTranscription.ts`: フォールバックを `DEFAULT_TRANSCRIPTION_ENGINE` に統一（liveTranscription は `options?.engine ?? DEFAULT_TRANSCRIPTION_ENGINE` でエンジン判定）
  - テスト更新: `settingsContext.test.tsx`（新既定値＋定数検証）、`startConversation.test.ts`（engine 未指定→speech.cpp/speechCppModel）、`StatusBar.test.tsx`（faster-whisper 検証の明示化＋既定 speech.cpp/kanaria-v1.0 表示テスト追加）。faster-whisper 選択時のテストは維持
  - 検証: `npm run verify` exit 0（typecheck エラー 0、46 files / 559 tests passed、11.32s）、`npm run build` exit 0（webpack warnings のみ）
- 2026-12-15 SC-2 完了:
  - `src/main/main.ts`: `app.whenReady()` の無条件 `whisperServer.start()` を削除
  - `src/main/services/whisperServer.ts`: `ensureRunning()` 追加（既起動/external 検出は start せず、進行中 Promise へ合流、完了後リセット）
  - `src/main/ipc/register.ts` / `liveTranscription.ts`: `registerLiveTranscriptionIpc(ctx)` に変更し、`transcription:connect` で faster-whisper 選択時のみ `ctx.whisperServer.ensureRunning()` を待機（speech.cpp 時は呼ばない）
  - `src/main/ipc/transcriptionJobs.ts`: `transcribeFileFor` の faster-whisper 経路で実行前に `ensureRunning()`
  - `src/renderer/features/transcription/useTranscriptionStatus.ts`: faster-whisper 選択＋モデル導入済み＋サーバー未起動時に `speechStartServer()` を1回だけ非ブロッキング試行、成功後は状態を再取得、失敗時は `server-stopped` のまま
  - テスト追加: `tests/unit/whisperServer.test.ts`（4件: 既起動/external/通常起動/合流）、`StatusBar.test.tsx`（遅延起動成功・失敗・モデル未導入・speech.cpp では起動しないことを検証）
  - 検証: `npm run verify` exit 0（typecheck エラー 0、47 files / 566 tests passed、8.16s）、`npm run build` exit 0（webpack warnings のみ）
- 2026-12-15 SC-3 完了:
  - `scripts/fetch-speech-bin.mjs`: 既定 `VERSION` を `0.18.1` に更新
  - `resolvePlatform()` 追加（win32→`windows-x64-vulkan`、darwin arm64→`macos-arm64-metal`、linux x64→`linux-x64-vulkan`、その他は `SPEECH_CPP_PLATFORM` 明示を案内するエラー）。`SPEECH_CPP_PLATFORM` による上書きは維持
  - 非 Windows 配置時に `chmodSync(dest, 0o755)` を付与
  - CI の `speech-bin` キャッシュキーは `hashFiles('scripts/fetch-speech-bin.mjs')` のためスクリプト更新で自動切替（ワークフロー変更不要・確認済み）
  - 検証: `node --check scripts/fetch-speech-bin.mjs` exit 0
- 2026-12-15 SC-4 完了:
  - `src/shared/speechCpp.ts`: `SpeechCppModelDef` に `note` / `nonCommercial` 追加、`SPEECH_CPP_MODELS` を v0.18.1 全 15 ASR モデルへ拡充（`klab-asr-v1.0` に `nonCommercial: true`）。`SpeechCppModelVariant` 追加、`SpeechCppModelInfo` に `variants` / `nonCommercial` 追加。純粋関数 `parseSpeechCppModelSpec` / `isSpeechCppModelFetched` / `listInstalledSpeechCppModels` を追加
  - `src/main/services/speechCppModels.ts`: `toModelInfo` で `variants` と定義メタデータ（ラベル・非商用）を写像、`parseCatalog` で `SPEECH_CPP_MODELS` 定義順＋定義外を後ろに安定ソート
  - `src/shared/languages.ts` 新設: `TRANSCRIPTION_LANGUAGES`（auto/ja/en/zh/ko/fr/de/es/pt/it/ru/ar/vi/th）と `normalizeTranscriptionLanguage`（未知値は `ja`）
  - `settings/types.ts` の `SupportedLanguage` を `TranscriptionLanguage` の別名に変更。`RecordingContext.tsx` / `recording/types.ts` / `useStartConversation.ts` を `TranscriptionLanguage`＋`normalizeTranscriptionLanguage` に置換（多言語コードを保持）。`SettingsModal.tsx` の言語 `<select>` を `TRANSCRIPTION_LANGUAGES` から生成
  - `useTranscriptionStatus.ts`: speech.cpp 判定を `isSpeechCppModelFetched` に変更し `NAME:TYPE` の variant fetch も判定可能に
  - `SettingsModal.tsx`: speech.cpp モデル選択肢を `listInstalledSpeechCppModels` に変更
  - `ConversationMenu.tsx`: speech.cpp モデル選択肢を `speechCppListModels`＋`listInstalledSpeechCppModels` から生成（既定選択は `settings.transcription.speechCppModel`）
  - `SpeechCppModelManager.tsx`: 見出しを「speech.cpp モデル」に変更、言語バッジ（`日本語` / `多言語（N言語）` 等）、`非商用のみ` バッジを追加
  - テスト追加/更新: `tests/unit/speechCpp.test.ts`（純粋関数・15モデル）、`tests/unit/languages.test.ts`、`speechCppModels.test.ts`（variants・ソート・非商用）、`modelsUi.test.tsx`（見出し・バッジ・言語選択肢）、`StatusBar.test.tsx`（`NAME:TYPE` 判定）、`startConversation.test.ts`（多言語保持・未知値フォールバック）
  - 検証: `npm run verify` exit 0（typecheck エラー 0、49 files / 583 tests passed、9.55s）、`npm run build` exit 0（webpack warnings のみ）
- 2026-12-16 SC-5 完了:
  - 実バイナリ確認中に判明した前提差分: **v0.18.1 は単体 exe ではなく DLL 同梱必須**（`speech.dll` / `ggml*.dll` 13件）。exe 単体では exit `-1073741515`（0xC0000135 = DLL 不在）で起動不能。`scripts/fetch-speech-bin.mjs` を修正し、exe と同階層の `*.dll` / `*.dylib` / `*.so*` をすべて `speech-bin/` に抽出するよう変更（`speech.h` / `speech.lib` は開発用なので除外）。electron-builder は `speech-bin/` 全体を extraResources に含めるためパッケージ側は変更不要
  - 併せて判明: Git Bash 等の GNU tar は zip を扱えず `C:\...` をリモートホストと誤認する（`Cannot connect to C: resolve failed`）。Windows では `C:\Windows\System32\tar.exe`（bsdtar）を明示指定するよう修正
  - 実機検証: `npm run fetch:speech-bin` で v0.18.1（windows-x64-vulkan, 21.0MB）取得 → `speech.exe --version` = `speech.cpp 0.18.1, C API 4.6` exit 0、`speech.exe models --json` exit 0（全29モデル: recognition 15 / synthesis 8 / detection 1 / diarization 1 / enhancement 2 / dialogue 2）
  - `parseCatalog` 整合: 実機 JSON を `tests/unit/fixtures/speechcpp-models-0.18.1.json` にフィクスチャ保存し `tests/unit/speechCppRealCatalog.test.ts` 新設（5件）: 15 recognition 全件エラーなく解釈・`SPEECH_CPP_MODELS` 全15定義がカタログに存在・定義外 recognition なし・kanaria-v1.0 先頭・klab-asr-v1.0 非商用フラグ・非 recognition 除外。全 pass
  - 内部契約の実機確認: 全 recognition モデルで `model.type === files[0].type` が成立（既定タイプ=files[0] の前提通り）
  - 検証: `npm run verify` exit 0（typecheck エラー 0、50 files / 588 tests passed、22.82s）、`npm run build` exit 0（webpack warnings のみ: ws の bufferutil/utf-8-validate optional 依存）
