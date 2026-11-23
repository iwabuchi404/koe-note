# KoeNote UI リニューアル — 実装エージェント向け指示書

あなたは KoeNote の UI 全面リニューアルを実装する。仕様の検討は完了しており、あなたの仕事は**合意済みの仕様を忠実に実装すること**。

## 1. 最初に読むもの（この順で）

1. `CLAUDE.md`（リポジトリのルール・アーキテクチャ。必ず従う）
2. `doc/ui-renewal-concept.md`（なぜこの UI か。コンセプト・原則）
3. `doc/ui-renewal-plan.md`（**仕様と手順の正本**。迷ったらここ）
4. `doc/ui-renewal-mock.html`（ブラウザで開いて触る。見た目と動きの正解）
5. `doc/ui-renewal-briefing.md`（旧 UI の問題点。参考）

## 2. ブランチ準備（S-1）

現在 `refactor/architecture-v2`（main より 61 コミット先行）。作業ツリーに以下の未整理変更がある:

| 対象 | 対応 |
|---|---|
| `dist/*`（ビルド成果物の変更） | コミットしない。`git restore dist/` で戻す（ビルドで再生成されるため） |
| `.claude/settings.local.json`, `.claude/project-mixer-hook.cjs`, `.opencode/` | ローカル環境ファイル。コミットしない・触らない |
| `doc/ui-renewal-*.md`, `doc/ui-renewal-mock.html`, `doc/KoeNote v2 改修計画.txt` | `refactor/architecture-v2` 上でコミットする |

手順:
1. 上記 doc をコミット（`docs: UI リニューアルのコンセプト・計画・モックを追加`）
2. `npm test` が通ることを確認（落ちたら**マージせずユーザーに報告**）
3. `git checkout main && git merge --no-ff refactor/architecture-v2`
4. `git checkout -b feat/ui-renewal`
5. **push はユーザーの指示があるまでしない**

## 3. 進め方

- `doc/ui-renewal-plan.md` §6 のステップ順に進める。1ステップ = 1コミット以上
- 各ステップ完了時: `npm test` → `npm run build` → KamoX で起動確認 → plan の進捗表と作業ログ（§8）を更新 → コミット
- 途中で止まっても再開できるよう、作業ログには「どこまでやったか・次に何をするか・未解決事項」を書く
- 動作確認ができなかった項目は、確認できなかったと明記してユーザーに報告する

## 4. 守ること

- **仕様にない UI を足さない**。特に以下はユーザーに明確に却下されている:
  - 使い方の説明文・オンボーディング・「次は〇〇してください」の案内
  - 手順番号の表示、ペイン間のハイライト連動などの演出
  - 常時表示のマーカー選択ボタン
- 仕様が曖昧・矛盾する、または実装上どうしても仕様どおりにできない場合は、**推測で埋めずにユーザーに確認**する
- 必要そうでも仕様外の機能は実装前にユーザーへ確認する（CLAUDE.md の方針）
- CLAUDE.md の制約: contextIsolation 維持・IPC は preload 経由・`any` 禁止・外部 UI ライブラリ不使用・ロジックはカスタム Hooks へ・巨大コンポーネント禁止（旧 PlayerCard 935 行のようにしない。目安 200 行以内）
- コーディング規約: スペース2・セミコロンあり・シングルクォート・コメント日本語
- 配置: 新しい会話画面は `src/renderer/features/conversation/`、選択状態は新しい feature Context（例 `features/workspace/WorkspaceContext.tsx`）、main/renderer 共有の純粋関数・型は `src/shared/`
- 録音ロジック（AudioWorkletRecordingService / RecordingSession / IpcSessionStore）は**再利用**する。UI 都合で中身を書き換えない
- IPC 契約の変更は `ipcContract.ts` → main handler → preload → `types.ts`(ElectronAPI) → MockElectronAPI まで一貫させる

## 5. テスト

- 新規の純粋関数（mergeConversation・旧形式変換・プロンプト生成・meta マージ）は必ずユニットテストを書く（`tests/unit/`）
- KamoX E2E（`scripts/kamox-e2e.mjs`）は旧 UI のセレクタ（`.tab`, `.action-card`, `.record-button`, `.retranscribe-button`, `.engine-select` 等）に依存している。S9 で新 UI に合わせて書き換える。新 UI の操作要素には **`data-testid` を付与**し、E2E はそれを使う
- E2E が検証している業務ロジック（録音→保存→ライブ文字起こし→再文字起こし→欠け補完→書き出し）は、新 UI からも同じく検証できる状態にすること

## 6. 完了報告

全ステップ完了後、ユーザーに以下を報告する:
- 実装したもの / 仕様から外れた点とその理由 / 動作確認の結果（スクリーンショットのパス）/ フォント同梱で増えた容量 / 残課題
- CLAUDE.md の「Renderer 構成」「状態管理」節を新構成に合わせて更新したこと

## 7. ナレッジ（Context Mixer）

- KoeNote コレクション（`col_1781438993438_gu5fjsunl`）に `context` / `decisions` / `ideas` / `notes` / `spec` がある。作業開始時に `context` を読む
- 判断の背景: `decisions > UIリニューアル: コンセプト・画面構成・スタイル（2026-11-23）`、ボツ案: `ideas`
- 実装中にライブラリのクセ・ハマりどころを見つけたら `notes` への追記を**ユーザーに提案**する（無断で書かない）
- 全ステップ完了後、ユーザー確認のうえで `spec`（新 UI の現行仕様）と `context`（現在地）を更新する

## 8. 決定事項の要点（plan の再掲・抜粋）

- 3ペイン（一覧 / 会話 / 記録）＋ステータスバー。タブ廃止
- 頼みごと3つ（コピー方式）: 選択→解説 / 会話中下部→案を出す / 右→まとめる
- 印は「重要（黄）・決定（青）」の2種、本文をなぞったときのツールバーからのみ
- 色: 地 #f1f0eb・会話面 #fdfcf8・イメージカラー #1d8070、罫線なし
- フォント: IBM Plex Sans JP（woff2・400/500/700 同梱）
- 旧形式ファイル: 一覧に閲覧専用で表示（印・メモ不可）
- 旧 PlayerCard 機能: 「⋯」メニューに集約、テキスト編集は今回削除
