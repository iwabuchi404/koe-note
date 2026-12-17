# KoeNote UX・実用性改善 — 実装エージェント向け指示書

あなたは KoeNote の UX・実用性改善（短期プラン ST-1〜ST-6）を実装する。仕様は確定しており、あなたの仕事は**仕様書に沿って1ステップずつ堅実にテスト・実装・検証すること**である。

---

## 1. 最初に読むもの（この順で）

1. `CLAUDE.md`（リポジトリのアーキテクチャ・必須制約・コーディング規約）
2. `doc/ui-renewal-concept.md`（プロダクトの思想・原則。「AI と往復できる会話ノート」）
3. `doc/ux-improvement-plan.md`（**今回の仕様・手順・進捗の正本**。迷ったらここを見る）
4. `doc/ui-renewal-plan.md`（直近の UI リニューアルで実装された構造と履歴の把握用）

---

## 2. 作業ツリー・ブランチの扱い

現在 `feat/ui-renewal` ブランチ上にある。作業開始前に `git status` を確認し、以下のルールを守ること:

| 対象 | 扱い |
|---|---|
| `dist/*` | ビルド生成物。コミットに含めない（`git checkout -- dist/` 等で戻すかステージしない） |
| `.claude/*`, `.opencode/`, `.playwright-mcp/`, `.project-mixer/` 等 | ローカル環境ファイル。**触らない・削除しない・コミットしない** |
| 作業ツリーにある不要な一時ゴミファイル（もしあれば） | 勝手に削除せず無視する（ステージしない） |
| `doc/ux-improvement-plan.md`, `doc/ux-improvement-handoff.md` | 最初のコミット（または ST-1 前）に `docs: UX・実用性改善プランと実装指示書を追加` としてコミットしてよい |

- 作業はそのまま `feat/ui-renewal` 上（またはユーザーから別ブランチ指定があればそれに従う）で進める。
- **`git push` はユーザーの明示指示があるまで絶対に行わない。**

---

## 3. 進め方（1ステップずつ着実に）

1. `doc/ux-improvement-plan.md` §2・§4 の **ST-1 → ST-2 → ST-3 → ST-4 → ST-5 → ST-6 → ST-7** の順に進める。
2. 各ステップごとに:
   - 対象ファイルと既存の関連ユニットテスト（`tests/unit/`）を先に読む
   - 純粋関数は `src/shared/` に切り出し、先にテストケース（正常系・境界値）を用意する
   - UI・Hook を実装する
   - `npm run test:unit` と `npm run build` を実行し、エラー・警告ゼロを確認する
   - `doc/ux-improvement-plan.md` §4 の進捗表と §6 の作業ログを更新する
   - 変更ファイルのみを明示的に `git add <file>...` してコミットする（`git add -A` や `git add .` はローカル環境ファイルや `dist/` を巻き込むため禁止）
3. 全ステップ実装後（ST-7）:
   - `npm test` と `npm run build` の通過を確認する
   - `npm run e2e`（KamoX 実機 E2E）を実行し、既存シナリオが壊れていないことを確認する（万一環境要因で実行できない項目があれば、推測で隠さず作業ログと完了報告に明記する）

---

## 4. 厳守事項

- **仕様外の UI・説明文を足さない**:
  - オンボーディング文言、ツールチップ長文、「次は〇〇してください」といった案内文は入れない
  - 絵文字は一切使わない（ST-6 で既存設定画面の絵文字も除去する）
  - `window.confirm` / `window.alert` は使わない
- **既存の `data-testid` を壊さない**:
  - `scripts/kamox-e2e.mjs` および `tests/` が参照している既存の `data-testid`（`new-conversation`, `new-conversation-menu`, `new-conversation-empty`, `stop-recording`, `conversation-menu`, `menu-retranscribe`, `engine-select`, `model-select`, `retranscribe-go`, `menu-fill`, `menu-export`, `play-toggle`, `track`, `memo-input` 等）は必ず維持する。
- **コンポーネント肥大化の防止**:
  - 1コンポーネント 200〜250行以内を目安とし、タイトル＋メモ編集 UI や確認 UI などは適切に小コンポーネント・カスタム Hook に分離する。
- **迷ったら推測で仕様を曲げない**:
  - 仕様に矛盾や重大な懸念が見つかった場合は、勝手にスコープを広げずユーザーに確認する。

---

## 5. ナレッジ（Context Mixer）の扱い

- KoeNote コレクション（`col_1781438993438_gu5fjsunl`）が存在する場合、作業開始時に `context` に目を通す。
- 実装中に見つけた技術的なクセ・ハマりどころがあれば、勝手に書き込まず完了報告時に `notes` への追記を**ユーザーに提案**する。
- 全ステップ完了後、`spec` と `context` の更新案をユーザーに提示して確認を取る。

---

## 6. 完了報告に含めること

全ステップ完了後、簡潔に以下を報告すること:
1. ST-1〜ST-7 で実装した内容の要約（コミット一覧）
2. 仕様から調整した点があればその内容と理由
3. テスト結果（`npm test` の pass 件数、`npm run build` 結果、`npm run e2e` の pass/fail 件数）
4. 動作確認できなかった項目があればその明記と残課題
