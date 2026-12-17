# KoeNote UI 整理 ＆ 設定・モデル画面再設計 実装エージェント向け指示書

（2026-12-15 作成。仕様の正本は `doc/ui-cleanup-plan.md`）

## 0. ミッション

`doc/ui-cleanup-plan.md` に記載された **UI-1 〜 UI-5** を順番に実装し、本体 3 ペインの小バグ解消と、設定・モデル画面の生成りノート調 2 ペイン刷新（かんたん設定 3 段階＋詳細設定の量子化選択 UI）を完了させてください。

最初に必ず以下を読んでから作業を開始すること:
1. `CLAUDE.md`
2. `doc/ui-cleanup-plan.md`（本タスクの仕様正本）
3. `src/renderer/app/styles/global.css` / `src/renderer/app/styles/shell.css`（生成りノート調のデザイン トークン）
4. `src/shared/speechCpp.ts` / `src/renderer/features/settings/SettingsContext.tsx`

---

## 1. 厳守事項

### Git / ファイル管理
- 作業ブランチは現在の **`feat/ui-renewal`** のまま進めること（別ブランチを切らない）。
- **`git push` は禁止**（ローカルコミットまで）。
- **ローカル環境固有ファイルやビルド生成物には絶対触らない・削除しない・コミットしない**:
  - `.claude/`, `.opencode/`, `.playwright-mcp/`, `.project-mixer/`, `dist/`, `nth` 等
- コミット時は必ず **`git add <明示ファイル一覧>`** を使う（`git add -A` / `git add .` 禁止）。
- ステップごと、または意味のある単位でクリーンにコミットすること。

### 設計・コード品質
- **Electron セキュリティ制約を厳守**（`contextIsolation: true`, `nodeIntegration: false`, Renderer から Node.js 直接利用禁止）。
- **TypeScript Strict**（`any` 禁止、`npm run typecheck` エラー 0）。
- **コーディングスタイル**: インデント 2 スペース、セミコロンあり、シングルクォート、日本語コメント、英語識別子。
- **外部 UI ライブラリ不使用**（CSS 直接インポートのみ）。
- **1 コンポーネント 200〜250 行目安**（巨大コンポーネントを作らない）。
- **禁止 UI**: `window.confirm` / `window.alert` の使用禁止（確認はすべてインライン確認）。絵文字の乱用、長いツールチップ、不要なオンボーディングを追加しない。
- **CSS グローバル汚染の厳禁**: 設定・モデル画面のクラス名はすべて `sm-*`（`SettingsModal.css`）または `mm-*`（`Models.css`）にスコープし、`.btn` / `.loading` / `.tab-button` 等の汎用グローバルクラスを新規定義しない。

---

## 2. 実装上の注意点（落とし穴予防）

### (1) `SettingsContext` の即時永続化と編集整合性
- 現在の `SettingsContext.tsx` を確認し、`updateTranscriptionSettings` が `localStorage` へ自動保存するか（または `saveSettings` を別途呼ぶ必要があるか）を必ず先にチェックすること。
- モデル画面（「かんたん設定」「詳細設定」）で「使用する」「ダウンロードして使う」を押したとき、アプリを再起動しても選択が消えないよう確実に `localStorage` へ永続化すること。
- 一方、「一般」画面の編集内容（デフォルトマイク・言語・作業フォルダ）は、従来どおり「保存（OK）」で確定、「キャンセル」で破棄、「デフォルトに戻す」はインライン確認後に既定値へ戻す挙動を保つこと。
- ※ 「一般」画面を編集中に「モデル」画面でモデルを切り替えた場合、`SettingsModal` の `useEffect([isOpen, settings, initialTab])` が `localRecordingSettings` や `saveFolder` を意図せずリセットしてしまわないよう、初期化 effect の依存配列に注意すること！

### (2) `NAME:TYPE` 形式のダウンロード進捗・即時適用
- `speechCppModels.ts` の `pull(spec)` / `cancelPull(spec)` / `remove(spec)` は、引数 `spec`（例: `'kanaria-v1.0'` または `'cohere-transcribe-2.0:q4_k'`）をそのまま `onSpeechCppPullProgress` の `event.model` に返す。
- したがって、かんたん設定の `cohere-transcribe-2.0:q4_k` も詳細設定の量子化選択も、`formatSpeechCppModelSpec(model, variantType)` で得た `spec` を一貫してキーに使えば、`pull` / 進捗 / `cancel` / `remove` / `onSelectModel` がすべて一致する。
- `pull` 完了時（`event.done && !event.error && !event.cancelled`）に `loadModels()` を再取得したうえで、もし「ダウンロードして使う」経由であれば `onSelectModel(event.model)` を自動実行すること。

### (3) 既存 `data-testid` 契約の保護
以下はテスト・E2E から参照されるため維持すること:
- `data-testid="statusbar"` / `transcription-status` / `statusbar-engine` / `transcription-queue` / `statusbar-error` / `open-settings`
- `data-testid="new-conversation"` / `new-conversation-menu`
- `data-testid="settings-confirm"` / `settings-confirm-go`
- 新設テスト用に `settings-nav-general`, `settings-nav-models`, `models-mode-easy`, `models-mode-advanced`, `engine-tab-speech-cpp`, `engine-tab-faster-whisper` 等を適切に付与すること。

### (4) 生成りノート調の視覚トーン
`src/renderer/app/styles/global.css` の新トークンに完全準拠すること:
- ウィンドウ/サイドバー面: `--surface-window` (`#f1f0eb`)
- メインコンテンツ/カード面: `--surface-main` (`#fdfcf8`)
- ホバー面: `--surface-hover` (`#e8e7e1`)
- 罫線: `--color-border` (`#dcd9d0`) — 太い枠線や三重ボックスは避け、面の差と繊細な 1px 罫線で構成する
- 文字: `--text-primary` (`#28282a`) / `--text-secondary` (`#75746e`) / `--text-faint` (`#b6b4ad`)
- アクセント: `--accent` (`#1d8070`) / 破壊的操作: `--recording` (`#c8463d`) / 導入済・成功: `--success` (`#3d8a57`)
- 文字サイズ: 見出し 15〜16px、セクション見出し 13px（太字）、本文・フォーム 13px、メタ・バッジ 11〜12px（旧 CSS の `1.5rem` = 24px のような過剰サイズは使わない）

### (5) スコープ外（今回やらないこと）
- Context Mixer（MCP）の更新（ユーザー判断により保留）
- 無音/VAD 分割・話者分離・AI 連携の新機能追加
- `main` へのマージ・`git push`

---

## 3. 実行順序

1. **UI-1**: `shell.css` の未定義 CSS 変数 3 種修正、`global.css` スクロールバー刷新、`StatusBar.tsx` のエンジン表示クリック導線、`TitleBar.tsx` / `SettingsContext.tsx` のマイク既定表記日本語化
2. **UI-2**: `src/shared/speechCpp.ts` に `EASY_MODEL_PRESETS` と `formatSpeechCppModelSpec` / `findMatchingEasyPreset` / `getSpeechCppVariant` を追加＋ユニットテスト。`src/renderer/features/models/useSpeechCppModels.ts` 共通フックを実装
3. **UI-3**: `SettingsModal.tsx` を 2 ペイン骨格へ刷新＋`GeneralSettingsTab.tsx` 新設＋`SettingsModal.css` ノート調全面刷新（デッド CSS 全削除）
4. **UI-4**: `ModelsSettingsTab.tsx`・`EasyModelSelector.tsx`・`AdvancedModelManager.tsx`・`SpeechCppModelManager.tsx`（量子化 UI・フィルタ・「使用する」ボタン）・`KotobaModelsList.tsx`（1 リスト統合）・`Models.css` を実装し、旧 2 段目タブ・衝突 CSS ファイル 6 本を削除
5. **UI-5**: テスト更新・追加（プリセット×v0.18.1 フィクスチャ整合回帰テスト含む）→ `npm run verify`・`npm run build` 全通過確認 → `doc/ui-cleanup-plan.md` の進捗・作業ログを更新

---

## 4. 完了条件・報告フォーマット

すべて完了したら、以下を満たしていることを確認して報告すること:
1. `npm run verify` が exit 0（`typecheck` エラー 0、全テスト pass）
2. `npm run build` が exit 0
3. `git status` で不要なファイル（`dist/` やローカル設定ファイル等）がステージ・コミットされていないこと
4. `doc/ui-cleanup-plan.md` の進捗テーブルと作業ログが最新化されていること

報告内容:
- 完了したステップ（UI-1〜UI-5）と主な変更ファイル
- 検証結果（`npm run verify` のテスト数、`npm run build` 結果）
- 旧ファイル削除の一覧
- 実機（`npm run dev` 等）で目視確認してほしいポイントや残課題
