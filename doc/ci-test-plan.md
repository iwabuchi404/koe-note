# KoeNote CI 整備・テスト整理プラン（仕様・手順・進捗）

（2026-12-15 作成。実装手順・厳守事項は `doc/ci-test-handoff.md` を参照）

状態: **全ステップ完了（CT-1〜CT-5 実施済み）**

---

## 1. 目的と方針

今後の大規模改修（`speech.cpp` 既定化・新モデル対応・UI/設定再整理・無音分割・AI 連携・話者分離）を安全に回すためのガードレールを先に整える。

### 基本方針
1. **不要テスト・デッドコードを先に削る**: 参照ゼロの旧仕様残骸を最初に削除し、修正対象を減らしてから型エラー解消・分割・高速化に進む。
2. **テストの責務分離と高速化**: 通常テスト（ユニット＋スモーク）と実 ASR サーバー依存の精度ベンチマーク（`ttsAccuracy.test.ts`）を分離し、純粋関数・main 系は `node` 環境で高速に回す。
3. **CI はゼロから作り直す**: 現行 `.github/workflows/ci.yml`（46 行）に継ぎ足すのではなく、現行構成（TypeScript / Vitest / Webpack / Electron Builder / `speech-bin` / Python 契約テスト）に合わせてクリーンに再設計する。
4. **ESLint は今回スコープ外**: 本プランでは ESLint 設定・ルール導入・CI 組み込みは行わない（`typecheck + test + build + python契約テスト` に集中する）。

---

## 2. 現状の課題（2026-12-15 実測）

| 領域 | 現状の課題 |
|---|---|
| 不要物（参照ゼロ） | `chunkWindow.ts` / `AudioChunkCalculator.ts` / `chunkReport.ts` / `recordingManifest.ts` / `library/types.ts` がプロダクト未参照（テスト 4 本・74 tests・約 620 行のみが参照） |
| テスト型エラー | `npm run typecheck` のうち `tsconfig.test.json` が **21 件の型エラー**（`src` 側の `tsconfig.json` は 0 エラー）。`tsconfig.test.json` に削除済み `playwright.config.ts` も残存 |
| 精度ベンチ混在 | `npm test` に `tests/integration/ttsAccuracy.test.ts` が混入しており、ローカルサーバー稼働時に毎回 38 秒消費＆`tests/fixtures/tts-audio/results-*.json` を自動生成して作業ツリーを汚す |
| 環境オーバーヘッド・ノイズ | `vitest.config.ts` が全 48 ファイルを `jsdom` で実行（環境起動コスト計 ~259s 相当）。`tests/setup.ts` に `HTMLMediaElement.prototype.play/pause` モックが無く大量の stderr スタックトレースを出力 |
| 肥大化テスト | `tests/unit/ConversationPane.test.tsx` が **1,059 行** に肥大化（型エラー 17 件が集中） |
| CI 抜け漏れ | `.github/workflows/ci.yml` が `push.branches: [main, 'refactor/**']` のみで `feat/**` で未実行、`concurrency` 未設定、`whisper-server/tests/test_protocol.py` 未実行、`package` ジョブが毎回走って重い |

---

## 3. 詳細仕様（CT-1 〜 CT-5）

### CT-1：不要テスト 4 本と未使用 `src/` ファイル 5 本の削除

#### 削除対象（削除前に必ず grep でプロダクトコードからの参照ゼロを再確認すること）
| 種別 | パス | 理由 |
|---|---|---|
| テスト | `tests/unit/chunkViews.test.ts` | 旧 ChunkViews UI 用の表示上限ロジック |
| プロダクト | `src/renderer/features/recording/services/chunkWindow.ts` | 同上（プロダクト未参照） |
| テスト | `tests/unit/AudioChunkCalculator.test.ts` | `src/shared/audioFormat.ts` に置換済み |
| プロダクト | `src/renderer/shared/utils/AudioChunkCalculator.ts` | 同上（プロダクト未参照） |
| テスト | `tests/unit/chunkReport.test.ts` | 旧 v1 `manifest.json` + `.trans.txt` 突合用 |
| プロダクト | `src/shared/chunkReport.ts` | 同上（プロダクト未参照） |
| テスト | `tests/unit/recordingManifest.test.ts` | `chunkReport.ts` からのみ参照されていた旧 v1 スキーマ（現行は `session.ts`） |
| プロダクト | `src/shared/recordingManifest.ts` | 同上（`session.ts` 内のコメント言及のみ。コメントは必要なら簡潔に調整） |
| プロダクト | `src/renderer/features/library/types.ts` | どこからも未参照の未使用型定義 |

#### 完了条件
- 上記 9 ファイルを削除し、`src/shared/audioFormat.ts` や `src/shared/session.ts` 等のコメント以外に壊れた参照がないこと
- `npx tsc --noEmit -p tsconfig.json` および `npm run build` が通過すること

---

### CT-2：テスト構成の整理・高速化・ノイズ除去

#### 仕様
1. **精度ベンチマークテスト（`ttsAccuracy.test.ts`）の分離**
   - `vitest.config.ts` の既定 `exclude` に `**/tests/integration/ttsAccuracy.test.ts` を追加し、通常の `npm test` / `npm run test:ci` で自動実行されないようにする。
   - `package.json` のテストスクリプトを以下に統一・整理する:
     - `test`: `vitest run`（ユニット＋スモーク全件。`ttsAccuracy` 除外）
     - `test:ci`: `vitest run`（CI 用。`test` と同じ基準に統一）
     - `test:unit`: `vitest run tests/unit`（既存互換のため維持）
     - `test:accuracy`: `vitest run --config vitest.accuracy.config.ts` または `vitest run tests/integration/ttsAccuracy.test.ts` を確実に実行できる形（`exclude` に阻まれないよう別 config か CLI 指定で実走確認すること）
     - `verify`: `npm run typecheck && npm test`
   - `tests/integration/ttsAccuracy.test.ts` の結果 JSON 出力先を `tests/fixtures/tts-audio/` から `.gitignore` 対象のディレクトリ（例: `test-results/tts-accuracy/`、無ければ `mkdirSync(..., { recursive: true })`）へ変更し、`.gitignore` に `test-results/` を追記する。
2. **Vitest の実行環境分離（`node` vs `jsdom`）**
   - `vitest.config.ts` の既定 `environment` を `'node'` に変更し、DOM が必要なテスト（`tests/**/*.tsx` および `jsdom` が必要な `.ts` があれば個別に `// @vitest-environment jsdom` または `environmentMatchGlobs`）のみ `jsdom` で実行する。
   - `tests/unit/` の `.ts` テストのうち `window` / `document` / `localStorage` に依存するファイル（例: `desktopAudioSource.test.ts` 等）があれば、動かして確認し、必要なものだけ `// @vitest-environment jsdom` を明示する。
   - `tests/setup.ts` は `typeof window !== 'undefined'` ガードが既にあるため、`node` 環境では DOM モックがスキップされる。
3. **stderr / stdout ノイズの除去**
   - `tests/setup.ts` の `typeof window !== 'undefined'` ブロック内で、`HTMLMediaElement.prototype.play`（`vi.fn().mockResolvedValue(undefined)`）と `HTMLMediaElement.prototype.pause`（`vi.fn()`）と `HTMLMediaElement.prototype.load`（`vi.fn()`）をモックする（`configurable: true, writable: true` とし、個別テストが上書きできること）。
   - `tests/unit/TitleBar.test.tsx` 等で `MockElectronAPI` 由来の `console.log('Mock ...')` がテスト出力を埋めている箇所を確認し、テスト実行時の不要な `console.log` ノイズを抑える（本番挙動に影響させないこと）。
4. **`tsconfig.test.json` の整理**
   - 存在しない `playwright.config.ts` を `include` から削除する。

#### 完了条件
- `npm test` が `ttsAccuracy.test.ts` を含まずに全件 pass し、`HTMLMediaElement.prototype.pause` の stderr エラーが 0 件になること
- 実行時間（特に `environment` 時間）が改善していること
- `test:accuracy` コマンドが `vitest` にテストファイルとして正しく認識されること（サーバー未起動環境ではスキップまたは接続待ちにならず安全に動作すること）

---

### CT-3：テスト型エラーの全解消 ＆ `ConversationPane.test.tsx` の分割

#### 仕様
1. **`tests/mocks/electronAPI.ts` の型追従**
   - `ElectronAPI` に必須定義されている `saveSettings: vi.fn().mockResolvedValue(true)` を追加する（他メソッドの戻り値型も含め `ElectronAPI` と完全一致させる）。
2. **個別ユニットテストの型エラー修正**
   - `tests/unit/conversation.test.ts`: `AudioEncoding` に存在しない `bitRate` プロパティ指定を正しい型へ修正。
   - `tests/unit/conversationList.test.ts`: `SessionTranscriptRef` に必須の `sourceId`, `language` を補完。
   - `tests/unit/speechCppLive.test.ts`: `release` の型推論が `never` になる箇所を明示型付け（`let release: (() => void) | undefined` 等）で修正。
3. **`tests/unit/ConversationPane.test.tsx`（1,059 行）の分割 ＆ 型エラー 17 件解消**
   - 共通のモック定義・セッション/トランスクリプト生成ヘルパー・`renderPane` ハーネスを `tests/helpers/conversationPaneHarness.tsx`（または同等のヘルパー）へ切り出す。
   - 本体テスト（既存 20 ケース）を関心事ごとに 3〜4 ファイルへ分割する（1 ファイル目安 250〜350 行）:
     - `tests/unit/ConversationPane.live.test.tsx`: 録音開始→ライブ表示→終了、ST-1 音源表示・エラーバナー、ST-4 自動スクロール制御・会話中タイトル/メモ、MT-3 ワンキー印
     - `tests/unit/ConversationPane.playback.test.tsx`: 再生帯クリック/ドラッグシーク、ST-3 2トラック同期再生・行クリック即再生・倍速・ショートカット・印付き行ツールバー再生
     - `tests/unit/ConversationPane.menu.test.tsx`: ST-2 ジョブ完了自動リロード、S7 `⋯` メニュー（transcript 切替・コピー・削除）、ST-5 重複解消・複数ソース再文字起こし
     - `tests/unit/ConversationPane.edit.test.tsx`: S10 タイトル生成/編集、S6 印一覧・まとめるコピー、MT-5 発言インライン修正
   - モック呼び出し検証は `vi.mocked(api.xxx)` を使い、暗黙 `any` や `mode: 'live' | 'post'` の型不一致をすべて解消する。
   - **厳守**: 既存 20 ケースの検証内容・アサーションは 1 件も削らず完全に引き継ぐこと。分割後、元の `tests/unit/ConversationPane.test.tsx` を削除する。

#### 完了条件
- `npm run typecheck`（`tsconfig.json` + `tsconfig.test.json`）が **エラー 0** で通過すること
- `npm test` が全件 pass し、削除した CT-1 の 74 件以外のテスト件数が減っていないこと（640 - 74 - 8(ttsAccuracy) = **558 tests** が基準）

---

### CT-4：GitHub Actions CI をゼロから再設計（`.github/workflows/ci.yml`）

#### 仕様
既存の `.github/workflows/ci.yml` を破棄し、以下の 3 ジョブ構成で新規作成する。

1. **トリガー & `concurrency`**
   - `on`:
     - `push`: `branches: [main, 'feat/**', 'fix/**', 'refactor/**']`
     - `pull_request`: 全 PR 対象
   - `concurrency`:
     - `group: ci-${{ github.workflow }}-${{ github.ref }}`
     - `cancel-in-progress: true`
2. **Job 1: `verify`（常時実行・メインガード）**
   - `runs-on: windows-latest`
   - `actions/checkout@v4` + `actions/setup-node@v4`（`node-version: 22`, `cache: npm`）
   - `npm ci`
   - `npm run typecheck`
   - `npm run test:ci`
   - `npm run build`
3. **Job 2: `python-contract`（常時実行・超軽量）**
   - `runs-on: ubuntu-latest`
   - `actions/checkout@v4` + `actions/setup-python@v5`（`python-version: '3.11'`）
   - `pip install websockets pytest`（`whisper-server/src/whisper_server/transcriber.py` は `faster_whisper` を遅延 import しているため、契約テストの実行に重い ML 依存は不要）
   - `pytest whisper-server/tests/test_protocol.py`
   - ※ ローカルに Python 環境がある場合は実際に `test_protocol.py` がこの最小依存で通るか事前検証し、もし追加の軽量依存が必要なら正確に反映する。
4. **Job 3: `package`（PR / `main` のみ実行・配布物検証）**
   - `needs: verify`
   - `if: github.event_name == 'pull_request' || github.ref == 'refs/heads/main'`
   - `runs-on: windows-latest`
   - `npm ci` → `npm run build`
   - `actions/cache@v4` で `speech-bin` をキャッシュ（キーは `scripts/fetch-speech-bin.mjs` のハッシュベース）し、キャッシュミス時のみ `npm run fetch:speech-bin` を実行
   - `npx electron-builder --dir --win`
   - `release/win-unpacked/resources/speech-bin/speech.exe` の存在検証（PowerShell）
5. **`.github/workflows/e2e.yml` の点検**
   - `workflow_dispatch` の self-hosted E2E ワークフローとして維持。`ci.yml` と矛盾するコメントや壊れたコマンドが無いかだけ確認する（不要な改造はしない）。

#### 完了条件
- `.github/workflows/ci.yml` の YAML 構文が妥当であること
- `verify` で実行する 3 コマンド（`typecheck`, `test:ci`, `build`）がローカルで全て成功すること

---

### CT-5：統合検証・ドキュメント更新

#### 確認項目
1. `npm run verify`（`typecheck` + `test`）がエラー 0・全件 pass すること
2. `npm run build`（main / preload / renderer）がエラー 0 で通ること
3. 実行時間とログ（stderr に未実装エラー等のノイズが出ないこと）を記録
4. `whisper-server/tests/test_protocol.py` の動作確認（ローカルに Python がある場合）
5. 本ドキュメントの §4 進捗表・§5 作業ログを更新

---

## 4. ステップと進捗

| # | 内容 | 完了条件 | 進捗 |
|---|---|---|---|
| CT-1 | 不要テスト 4 本＋未使用 `src/` 5 本の削除 | 参照ゼロ確認、削除後 `tsc` / `build` 通過 | 完了 |
| CT-2 | テスト分離（`ttsAccuracy`）・環境分離（`node`/`jsdom`）・ノイズ除去 | `npm test` pass、stderr ノイズ 0、`tsconfig.test.json` 整理 | 完了 |
| CT-3 | テスト型エラー 21 件解消 ＆ `ConversationPane.test.tsx` 分割 | `npm run typecheck` エラー 0、既存テスト観点 100% 維持 | 完了 |
| CT-4 | `.github/workflows/ci.yml` ゼロ再構築 | 3 ジョブ構成 YAML 作成、ローカル同コマンド通過 | 完了 |
| CT-5 | 統合検証 ＆ 進捗・ログ更新 | `npm run verify` / `npm run build` 全通過 | 完了 |

---

## 5. 作業ログ

- 2026-12-15 プラン作成（全 48 テストファイルの参照解析・`npm run verify` 実測に基づき CT-1〜CT-5 を策定。ESLint はスコープ外で合意）
- 2026-12-15 CT-1 完了: テスト 4 本（`chunkViews` / `AudioChunkCalculator` / `chunkReport` / `recordingManifest`）と未使用 `src/` 5 本（`chunkWindow.ts` / `AudioChunkCalculator.ts` / `chunkReport.ts` / `recordingManifest.ts` / `features/library/types.ts`）を削除。`session.ts`・`audioFormat.ts` の削除ファイルを指すコメントを調整。`npx tsc --noEmit -p tsconfig.json` エラー 0、`npm run build` 成功（webpack 3 warnings のみ）
- 2026-12-15 CT-2 完了: `vitest.config.ts` を `environment: 'node'` 既定に変更し `ttsAccuracy.test.ts` を exclude。`vitest.accuracy.config.ts` 新設と `test:accuracy` 追加（実測 8 tests / 22秒 / pass）。レポート出力を `test-results/tts-accuracy/` に変更し `.gitignore` に `test-results/` 追加。`package.json` のテストスクリプトを整理（`test`/`test:ci` = `vitest run`、`test:unit` = `tests/unit`）。jsdom が必要な 12 ファイルに `// @vitest-environment jsdom` を付与（`*.tsx` 9 本 + `ConversationHeaderMeta.test.tsx` + `modelRemove.test.ts` + `postTranscriptionClient.test.ts`）。`tests/setup.ts` に `HTMLMediaElement` の `play/pause/load` モック追加。`MockElectronAPI.ts` の `console.log` をテスト時のみ抑止。`tsconfig.test.json` から `playwright.config.ts` を削除。`npm test`: 43 files / 558 passed / 6.25s / stderr ノイズ 0
- 2026-12-15 CT-3 完了: `tests/mocks/electronAPI.ts` に `saveSettings` 追加・`speechStartServer` の戻り値を型に一致。`conversation.test.ts`（`bitRate` → `mp3BitrateKbps`）・`conversationList.test.ts`（`sourceId`/`language` 補完）・`speechCppLive.test.ts`（`release` をオブジェクトプロパティで保持）の型エラーを修正。`ConversationPane.test.tsx`（1,059 行・20 ケース）を `tests/helpers/conversationPaneHarness.tsx` + 4 ファイル（`ConversationPane.live.test.tsx` 8件 / `.playback` 3件 / `.menu` 4件 / `.edit` 5件）に分割し、`vi.mocked` でモック検証を型付け。元ファイル削除。`npm run typecheck` エラー 0、`npm test` 46 files / 558 passed、`npm run build` 成功
- 2026-12-15 CT-4 完了: `.github/workflows/ci.yml` を 3 ジョブ（`verify`: typecheck / test:ci / build、`python-contract`: pytest `test_protocol.py`、`package`: PR/main のみ・`speech-bin` を `actions/cache@v4` でキャッシュ）構成へ再作成。トリガーに `feat/**` / `fix/**` / `refactor/**` と全 PR、`concurrency`（cancel-in-progress）を追加。YAML 構文検証 OK。`python-contract` の最小依存（`websockets` + `pytest`）でローカル `test_protocol.py` 6 passed。`e2e.yml` は矛盾なしのため未変更。`npm run typecheck` / `npm run test:ci`（46 files / 558 passed / 11.07s）/ `npm run build` すべて成功
- 2026-12-15 CT-5 完了（統合検証）:
  - `npm run verify`: exit 0、typecheck エラー 0、46 test files / **558 tests passed**、Duration **10.64s**（transform 7.67s / setup 22.33s / collect 27.65s / tests 14.52s / environment 30.84s / prepare 21.25s）
  - stderr: 合計 15,692 bytes。`Not implemented` 0 件、`Mock ` ログ 0 件、`HTMLMediaElement` エラー 0 件。残るのは React の `act(...)` 警告 16 件（`App.smoke` / `MainLayout` / `StatusBar` の 3 ファイル、既存の非同期初期化由来）
  - `npm run build`: exit 0（webpack 3 warnings = バンドルサイズのみ、22.3s 前後 / 最終計測 13.7s、stderr 0 bytes）
  - `pytest whisper-server/tests/test_protocol.py`: 6 passed（`websockets` + `pytest` の最小依存で実行）
  - 未確認: GitHub Actions 上での実際の実行（ローカル環境のみで検証）
