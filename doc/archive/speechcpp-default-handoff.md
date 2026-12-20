# KoeNote speech.cpp 既定化・新モデル対応 — 実装エージェント向け指示書

あなたは KoeNote の `speech.cpp` 既定化・`v0.18.1` 最新化・新モデル＆多言語対応（SC-1〜SC-5）を実装する。仕様は確定しており、あなたの仕事は**仕様書に沿って 1 ステップずつ堅実にテスト・実装・検証すること**である。

---

## 1. 最初に読むもの（この順で）

1. `CLAUDE.md`（リポジトリのアーキテクチャ・必須制約・コーディング規約）
2. `doc/speechcpp-default-plan.md`（**今回の仕様・手順・進捗の正本**。迷ったらここを見る）

---

## 2. 作業ツリー・ブランチの扱い

現在 `feat/ui-renewal` ブランチ上にある。作業開始前に `git status` を確認し、以下のルールを守ること:

| 対象 | 扱い |
|---|---|
| `dist/*` | ビルド生成物。コミットに含めない（ステージしない） |
| `speech-bin/speech.exe` | gitignore 対象のバイナリ。コミットに含めない |
| `.claude/*`, `.opencode/`, `.playwright-mcp/`, `.project-mixer/`, `nth` 等 | ローカル環境ファイル・一時ファイル。**触らない・削除しない・コミットしない** |
| `doc/speechcpp-default-plan.md`, `doc/speechcpp-default-handoff.md` | 最初のコミット（または SC-1 と別コミット）でコミットしてよい |

- 作業はそのまま `feat/ui-renewal` 上（またはユーザーから別ブランチ指定があればそれに従う）で進める。
- **`git add -A` / `git add .` は禁止**。必ず変更ファイルのみを明示的にステージする。
- **`git push` はユーザーの明示指示があるまで絶対に行わない。**

---

## 3. 進め方（1 ステップずつ着実に）

1. `doc/speechcpp-default-plan.md` §3・§4 の **SC-1 → SC-2 → SC-3 → SC-4 → SC-5** の順に進める。
2. 各ステップごとに:
   - 対象ファイルと既存の関連ユニットテストを先に読む
   - 純粋関数（`parseSpeechCppModelSpec`, `isSpeechCppModelFetched`, `listInstalledSpeechCppModels`, `normalizeTranscriptionLanguage` 等）は `src/shared/` に切り出し、先にユニットテスト（正常系・境界値）を用意する
   - 実装を行う
   - `npm run verify`（`typecheck` + `test`）と `npm run build` を実行し、エラーゼロを確認する
   - `doc/speechcpp-default-plan.md` §4 の進捗表と §5 の作業ログを更新する
   - 変更ファイルのみを明示的に `git add <file>...` してステップ単位でコミットする
3. 全ステップ完了後（SC-5）:
   - `npm run verify` と `npm run build` の通過を確認する
   - 可能であれば `npm run fetch:speech-bin` で `v0.18.1` を取得し、`speech models --json` の実出力と `parseCatalog` の整合性を確認する（環境都合で実行できない場合は推測せず完了報告に明記）

---

## 4. 厳守事項

- **`faster-whisper` 共存を壊さない**:
  - `faster-whisper` の IPC・サーバー管理・モデル管理・再文字起こし・既存ユーザー設定の維持はすべて動作し続けること。
- **今回 UI の大規模再設計には踏み込まない**:
  - `SettingsModal` の全体レイアウト変更や量子化セレクタ UI の追加は次の「UI・設定整理」フェーズで実施するため、今回は仕様書に記載された最小限の表記調整（「実験的エンジン」除去・言語タグ・非商用注記・言語選択肢の拡充）にとどめる。
- **既存の `data-testid` を壊さない**:
  - `transcription-status`, `statusbar-engine`, `engine-select`, `model-select`, `retranscribe-go`, `open-settings` 等の既存 `data-testid` は必ず維持する。
- **コード規約・品質**:
  - `any` 型禁止、スペース 2 インデント、シングルクォート、日本語コメント、絵文字不使用、`window.confirm`/`alert` 不使用。
  - `npm run typecheck`（`tsconfig.json` + `tsconfig.test.json`）が常にエラー 0 であること。
- **迷ったら推測で仕様を曲げない**:
  - `speech.cpp v0.18.1` の `models --json` フォーマットに想定外の差分が見つかった場合など、判断が必要な点はユーザーに確認する。

---

## 5. ナレッジ（Context Mixer）の扱い

- KoeNote コレクション（`col_1781438993438_gu5fjsunl`）が存在する場合、実装中に見つけた技術的なクセ（例: `v0.18.1` の JSON 仕様差・モデルごとの挙動差等）があれば、勝手に書き込まず完了報告時に `notes` への追記をユーザーに提案する。
- 全ステップ完了後、`spec` と `context` の更新案をユーザーに提示して確認を取る。

---

## 6. 完了報告に含めること

全ステップ完了後、簡潔に以下を報告すること:
1. SC-1〜SC-5 で実装した内容の要約（コミット一覧）
2. 仕様から調整した点があればその内容と理由
3. 検証結果（`npm run verify` の typecheck・test pass 件数・実行時間、`npm run build` 結果、`v0.18.1` 実バイナリ確認結果）
4. 動作確認できなかった項目があればその明記と残課題
