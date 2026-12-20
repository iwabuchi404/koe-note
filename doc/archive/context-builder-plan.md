# 右ペイン刷新（B 案：ブロック式コンテキストノート）実装プラン

- 作成日: 2026-12-17
- 位置づけ: **無音切りチャンク分割（録音時）の次に実装する UI / AI 受け渡し基盤プラン**
- 方針: B 案（右ペインを「文字起こし引用ブロック＋メモブロック＋ベースプロンプト切替コピー」へ刷新し、将来の最終形である「複数ベースプロンプトブロック単位での AI 受け渡し・外部 AI 連携」へ作り直しゼロで拡張できる構造にする）

---

## 1. 背景と狙い

### 現状の課題
1. **右ペイン（「記録」）の意味が分かりにくい**:
   - 現在は「印（重要・決定）のジャンプ一覧」と「会話全体を固定文言でコピーする『まとめる』ボタン」が並んでいるだけで、何が AI に渡されるのか画面上で見えない。
2. **メモとマーカーが分断されている**:
   - メモは中央ペイン上部の小さな `MemoField` 1 枠に孤立しており、発言の引用や訂正（「ここは正しくは XXX」）と並べて整理できない。
3. **AI に渡す前の成形ができない**:
   - 文字起こしの一部だけを抜き出す、誤認識の訂正や前提メモを差し込む、用途別に指示文（ベースプロンプト）を切り替えるといった操作がアプリ内で完結しない。

### 到達像（2 段階ロードマップ）
- **Step 1（本プランのスコープ＝B 案）**:
  - 右ペインを **「コンテキストノート（AI に渡す素材）」** へ刷新する。
  - 上部で **ベースプロンプト（用途）** を選び、その下のフラットなブロック列で **文字起こし引用ブロック** と **メモブロック** を追加・編集・並べ替え・複製し、下端からワンクリックで成形済みプロンプトをコピーできる。
  - 外部 AI 連携が未完でも「引用＋訂正メモ付きの会議ノート」として単体で意味が通り、かつクリップボード経由の AI 受け渡しを今すぐ実用化できる。
- **Step 2（将来の最終形・本プランのデータ構造をそのまま拡張）**:
  - 1 つの会話に対して **複数のベースプロンプトブロック（パック）** を持ち切り替え・複製できる（例:「議事録まとめ用」「Slack 報告用」「確認質問用」）。
  - ユーザー独自のベースプロンプトテンプレート保存（`settings.json`）。
  - 公式 AI アプリへの受け渡し強化（Markdown 書き出し / D&D / Deep Link / 必要なら読み取り専用 MCP）。

### 設計原則（失敗を防ぐ 4 ルール）
1. **0〜1 クリックの既定動作を守る**: 毎回ブロックを手動組み立てしないと使えない UI にしない。印を付ければ自動で引用ブロックが積まれ、ブロック 0 件のままコピーしても既定で会話全体を対象にする。
2. **狭い右ペイン（280〜360px）にネストを持ち込まない**: Step 1 ではベース切替を上部バーに置き、ブロック列はフラット（1 階層）に保つ。Step 2 の複数ベース化も上部タブ／パック切替で扱い、入れ子カードによる窮屈さを避ける。
3. **本文との Single Source of Truth（SSOT）**: 引用ブロックは本文の時間範囲（`start`/`end`）を参照し、本文をインライン修正（MT-5）すれば引用表示・コピー結果も最新テキストを追従する。クリックで元発言へジャンプできる。
4. **既存セッションの後方互換を壊さない**: 既存の `session.json`（`meta.marks` / `meta.memo` のみ持つデータ）は読み込み時に非破壊変換し、既存データの消失を起こさない。

---

## 2. データモデル設計

### 2.1 新設共有モジュール: `src/shared/contextBlocks.ts`（純粋関数のみ）

将来の Step 2（複数ベースパック）でマイグレーションを不要にするため、データ構造は最初から `ContextPack[]`（＝ベースプロンプトブロック単位）とする。Step 1 の UI は先頭 1 パック（`packs[0]`）を操作する。

```ts
/** ベースプロンプトの既定用途 */
export type BasePromptPresetId = 'summary' | 'decisions' | 'followup' | 'plain'

/** 引用ブロックに付けるラベル種別 */
export type QuoteTag = 'important' | 'decision' | 'question' | 'none'

/** メモブロックの種別 */
export type MemoLabel = 'note' | 'correction' | 'context'

/** 引用ブロック（文字起こしへの参照＋付加情報） */
export interface QuoteContextBlock {
  id: string
  type: 'quote'
  /** 本文との対応範囲（セッション相対秒） */
  start: number
  end: number
  /** 重要・決定・疑問・ラベルなし */
  tag: QuoteTag
  /** transcript 切替・欠損時の退避用スナップショット */
  fallbackText?: string
  /** この引用に対する短い補足・訂正（例:「ここは正しくは B 案」） */
  note?: string
  createdAt: string
}

/** ユーザー手書きメモブロック */
export interface MemoContextBlock {
  id: string
  type: 'memo'
  /** メモ / 訂正 / 背景 */
  label: MemoLabel
  text: string
  /** 録音中に書いた場合などの関連時刻（秒・任意） */
  atSeconds?: number
  createdAt: string
}

export type ContextBlock = QuoteContextBlock | MemoContextBlock

/** ベースプロンプトブロック（AI に渡す 1 単位） */
export interface ContextPack {
  id: string
  /** ベースプロンプト用途 */
  presetId: BasePromptPresetId
  /** パック表示名（Step 2 で複数パック時に使用。未設定なら preset 名） */
  title?: string
  /** カスタム指示文（空なら presetId の既定文言を使う） */
  customPrompt?: string
  /** 引用ブロックに加えて会話全文も添付するか */
  includeFullTranscript?: boolean
  blocks: ContextBlock[]
}
```

### 2.2 `SessionMeta` 拡張（`src/shared/session.ts` / `src/shared/ipcContract.ts`）

- `SessionMeta` に `contextPacks?: ContextPack[]` を追加。
- `mergeSessionMeta` と `SessionUpdateRequest['meta']` で `contextPacks` を既知キーとして受け付ける。
- **後方互換ポリシー**:
  - `meta.contextPacks` が未定義の旧セッションを読み込んだ場合、純粋関数 `resolveContextPacks(meta)` が以下を自動生成する（ファイルはまだ書き換えない）：
    - `meta.memo` が空でなければ先頭に `{ type: 'memo', label: 'note', text: meta.memo }` を 1 件作成
    - `meta.marks` があれば時刻順に `{ type: 'quote', start, end, tag: mark.kind }` へ変換
    - 既定 `presetId: 'summary'`、`includeFullTranscript: true` の 1 パックを返す
  - ユーザーが右ペインまたは本文マーカーを操作して保存する際、`meta.contextPacks` を永続化する。
  - 互換のため、`quote` ブロックのうち `tag` が `'important' | 'decision'` のものは `deriveMarksFromPacks(packs)` で `SessionMark[]` と同じ形式へ射影できる（中央本文 `<mark>` ハイライトの SSOT）。
- **全文検索の拡張（`src/main/services/sessionSearch.ts`）**:
  - 既存の `meta.title` / `meta.memo` に加え、`meta.contextPacks[].blocks` の `memo.text` と `quote.note` を `where: 'memo'` として検索ヒット対象に含める。

---

## 3. UI・UX 設計

### 3.1 右ペイン（`ContextPane` — 旧 `RecordsPane` を刷新）

```
+------------------------------------------+
| ノート (3)                    [＋ メモ]  |  <- ヘッダー
+------------------------------------------+
| 用途: [ まとめる ▾ ]       [指示を調整]  |  <- ベース選択バー
| (展開時のみカスタム指示 textarea)        |
+------------------------------------------+
|  | [決定] 13:42 相手           [↑][↓][×] |  <- 引用ブロック
|  | 「来週水曜までに試作版を出す」        |     クリックで本文ジャンプ
|  | + 補足: 担当は田中さん、期限 12/24    |
|  +------------------------------------+  |
|  | [訂正]                      [↑][↓][×] |  <- メモブロック
|  | 文字起こしの「コエノト」は正しくは    |
|  | 「KoeNote」です。                     |
+------------------------------------------+
| [✓] 会話全体もあわせて渡す   [プレビュー]|  <- フッター
| [        AI 用にコピー (まとめる)       ]|
+------------------------------------------+
```

#### 各要素の操作仕様
1. **ヘッダー**:
   - 見出し（`ノート`）＋ ブロック数バッジ ＋ `[＋ メモ]` ボタン（クリックで末尾へ空のメモブロックを追加し即フォーカス）。
   - 録音中（ライブビュー）の `[＋ メモ]` は現在の経過秒 `atSeconds` を自動付与する。
2. **ベース選択バー**:
   - プリセット 4 種（`まとめる` / `決定・TODO 抽出` / `確認事項・質問整理` / `そのまま（指示文なし）`）。
   - `[指示を調整]` トグルを押すと 2〜3 行の textarea が開き、この会話専用のカスタム指示文を上書きできる（空に戻せばプリセット既定文言へ復帰）。
3. **引用ブロックカード**:
   - 左端カラーバー（`important`: 黄 / `decision`: 青 / `question`: 紫 / `none`: グレー）。
   - 種別バッジクリックで `重要 → 決定 → 疑問 → ラベルなし` を循環（または小メニュー選択）。
   - 本文テキストは現在の `lines` から `start/end` で動的解決し（見つからなければ `fallbackText`）、クリックで中央本文の該当行へスクロール＆ハイライト。
   - 下段に 1 行の軽量な補足欄（「補足・訂正を追加…」）。未入力時は控えめ表示、入力があれば常時表示。
   - ホバー／フォーカス時にアクション群を表示：`[↑]` `[↓]`（並び替え）・`[複製]`・`[×]`（削除）。ドラッグ＆ドロップ並び替えにも対応（キーボード操作可能な `↑`/`↓` を基本実装とし、DnD は付加操作とする）。
4. **メモブロックカード**:
   - 左端にノート調アクセント。
   - 種別ピルクリックで `メモ` / `訂正` / `背景` を切替。
   - 複数行 textarea（自動高さ・IME `isComposing` ガード・`blur` または `Ctrl+Enter` で即時永続化、`Escape` でフォーカス解除）。空のまま blur した新規ブロックは自動削除してゴミを残さない。
   - 引用ブロックと同じ `[↑]` `[↓]` `[複製]` `[×]` で自由に順序入れ替え可能。
5. **フッター**:
   - `[会話全体もあわせて渡す]` チェックボックス（`includeFullTranscript`）。ブロックが 0 件のときは自動的に「ブロック未追加のため会話全体を対象にします」と明示し、空コピーにならない。
   - `[プレビュー]` トグルで、実際にコピーされる成形テキストを折りたたみパネル／軽量モーダルで確認可能（ブラックボックス解消）。
   - 主ボタン `[AI 用にコピー]`（ボタン内に現在の用途名を表示、例: `AI 用にコピー · まとめる`）。押下でクリップボードへコピー＋トースト通知。
6. **空状態**:
   - ブロック 0 件時は操作ガイドを表示：「本文を選択して追加するか、上の『＋ メモ』でメモを書けます（録音中は M: 重要 / D: 決定）。このままコピーすると会話全体を渡せます。」

### 3.2 中央ペイン側の整理・連携
1. **ヘッダー上 `MemoField` の統合撤去**:
   - `PostConversationView` / `LiveConversationView` にあった `MemoField` は右ペインのメモブロックへ一本化し、メモ入力の二重管理を解消する（`TitleField` のみ中央ヘッダーに残す）。
2. **本文選択ツールバー（`SelectionToolbar`）の強化**:
   - 現行: `[解説] [● 重要] [● 決定] [外す]`
   - 刷新後: `[解説] [● 重要] [● 決定] [● 疑問] [ノートへ引用] [外す]`
   - どれを押しても右ペインへ引用ブロックが追加され（同一範囲に既存引用がある場合は種別更新）、本文側にもハイライトが付く。
3. **本文 `<mark>` ハイライトとクリック挙動**:
   - `important` / `decision` / `question` の引用ブロックは本文行に色付きハイライトを付与（`none` は控えめな下線または印なし）。
   - 録音中のワンキー `M`（重要）/ `D`（決定）は、右ペインへ即座に引用ブロックを追加し、本文にも反映する。
4. **旧形式（`readOnly`）セッションの扱い**:
   - 保存不可（`readOnly`）でも右ペインのベース切替・プレビュー・`AI 用にコピー`（会話全体）は利用可能とし、`[＋ メモ]` やブロック編集のみ非表示（または無効＋理由表示）にする。

---

## 4. プロンプト成形仕様（`src/shared/prompts.ts`）

新規純粋関数 `buildContextPackPrompt(pack: ContextPack, input: PromptInput): string` を追加する（既存の `buildExplainPrompt` / `buildIdeasPrompt` は維持、`buildSummaryPrompt` は互換ラッパーまたは新関数へ統一）。

### 出力フォーマット例
```markdown
会議「週次デザインレビュー」（12/17 14:00、話者: 自分 / 相手）

以下の注目箇所・補足メモおよび会話記録をもとに、要点・決定事項・TODO（担当と期限があれば併記）を整理してください。
【訂正】のメモがある場合は、文字起こしの誤認識より訂正内容を優先してください。

## 注目箇所・メモ
- 【決定】[14:05 相手] 来週水曜までに試作版を出す
  補足: 担当は田中さん、期限 12/24
- 【訂正】文字起こしの「コエノト」は正しくは「KoeNote」です。
- 【重要】[14:12 自分] まずは無音分割を優先し、その次に右ペインを刷新する

## 会話全体
[14:00 自分] ...
...
```

- `presetId === 'plain'` の場合は指示文を省き、見出し＋ブロック列（＋必要なら会話全体）のみを整形して出力（そのままノートや別 AI へ貼りたい用途）。
- ブロックの並び順は右ペインの順序を 100% そのまま出力する。
- `includeFullTranscript` が `false` かつブロックが 1 件以上ある場合は `## 会話全体` を省略し、選んだブロック＋メモだけをコンパクトに AI へ渡せる。

---

## 5. 実装ステップ（CB-1〜CB-5）

各ステップごとに単体テストと `npm run verify` を通して小刻みにコミットする。

### CB-1: 共有データモデル・後方互換・プロンプト成形・全文検索
- **対象**:
  - 新設: `src/shared/contextBlocks.ts`（型定義・`resolveContextPacks`・ブロック追加/更新/移動/複製/削除の純粋関数・`deriveMarksFromPacks`・`resolveQuoteText`）
  - 変更: `src/shared/session.ts`（`SessionMeta.contextPacks`、`mergeSessionMeta`）
  - 変更: `src/shared/ipcContract.ts`（`SessionUpdateRequest['meta']`）
  - 変更: `src/shared/prompts.ts`（`BASE_PROMPT_PRESETS`、`buildContextPackPrompt`）
  - 変更: `src/main/services/sessionSearch.ts`（`contextPacks` 内メモ・補足検索）
- **テスト**:
  - 新設: `tests/unit/contextBlocks.test.ts`（後方互換変換、ブロック CRUD・順序入替・複製、`deriveMarksFromPacks`）
  - 更新: `tests/unit/prompts.test.ts`、`tests/unit/session.test.ts`、`tests/unit/sessionSearch.test.ts`

### CB-2: 状態管理統合（`ActiveConversationContext` ＆ ライブ/会話後永続化）
- **対象**:
  - 新設: `src/renderer/features/conversation/useSessionContextPacks.ts`（ライブ中の `contextPacks` 読み書き・`sessions:update` 永続化）
  - 変更: `src/renderer/features/conversation/useConversationData.ts`（`contextPacks` 読込・更新）
  - 変更: `src/renderer/features/conversation/ActiveConversationContext.tsx`（`activePack`, `updateActivePack`, `addQuoteBlock`, `addMemoBlock`, `updateBlock`, `moveBlock`, `duplicateBlock`, `removeBlock` を提供。`marks` は `deriveMarksFromPacks` から導出して既存本文ハイライトと SSOT 化）
- **確認**: 録音中に追加した引用ブロック・メモブロックが、録音終了→会話後ビュー遷移でそのまま引き継がれること。

### CB-3: 右ペイン刷新 UI（`ContextPane`）
- **対象**:
  - 変更/置換: `src/renderer/features/conversation/RecordsPane.tsx`（`ContextPane.tsx` へ刷新、または既存ファイル名から段階移行）
  - 変更: `src/renderer/app/styles/shell.css`（ブロックカード・ベース選択バー・プレビュー展開・ホバー操作・ドラッグ移動スタイル）
- **実装要点**:
  - IME `isComposing` ガード・`Escape` 終了・空新規メモ自動削除（UP-2 のルールを継承）
  - フォーカス・キーボード操作（`↑` / `↓` ボタンで確実に並び替え可能、加えて HTML5 DnD で直感移動）
  - プレビュー展開と「AI 用にコピー」ボタン

### CB-4: 中央ペイン連携整理（`MemoField` 統合・選択ツールバー・ライブ連携）
- **対象**:
  - 変更: `src/renderer/features/conversation/PostConversationView.tsx`、`LiveConversationView.tsx`（中央ヘッダーから `MemoField` を撤去し右ペインへ一本化）
  - 変更: `src/renderer/features/conversation/ConversationHeaderMeta.tsx`（不要になった `MemoField` を整理）
  - 変更: `src/renderer/features/conversation/SelectionToolbar.tsx`、`useSelectionToolbar.tsx`（`疑問`・`ノートへ引用` 追加、右ペインへのブロック追加に接続）
  - 変更: `src/renderer/features/conversation/ConversationBody.tsx`（`question` タグのハイライト色対応）

### CB-5: テスト更新・E2E 更新・ビルド検証
- **対象**:
  - 新設: `tests/unit/ContextPane.test.tsx`（ベース切替・引用/メモ追加・編集・IME ガード・並び替え・複製・削除・プレビュー・コピー文字列検証・空状態・`readOnly`）
  - 更新: `tests/unit/ConversationHeaderMeta.test.tsx`、`tests/unit/ConversationPane.*.test.tsx`、`tests/integration/App.smoke.test.tsx`、`scripts/kamox-e2e.mjs`
- **完了条件**:
  - `npm run verify`（typecheck + 全テスト）exit 0
  - `npm run build` exit 0
  - `npm run dev` 実機確認（録音中 M/D・メモ追加 → 終了後ブロック並び替え・訂正メモ追加 → AI 用コピー→公式 AI 貼り付け）

---

## 6. Step 2（将来の最終形）への拡張ポイント

本プラン（Step 1）の `ContextPack[]` 設計により、以下をデータマイグレーションなしで後付けできる：

1. **複数ベースプロンプトブロック並列化**:
   - 右ペイン上部にパックタブ列（`[まとめる] [Slack 報告] [＋ 新規ベース]`）を追加するだけで、1 会話から用途別の複数ブロック束を保存・切替・複製可能。
2. **ベースプロンプトのユーザー管理**:
   - `settings.json` にカスタムテンプレート配列を追加し、ベース選択バーの選択肢へ合流。
3. **外部 AI 連携の拡充**:
   - 右ペイン下端の主ボタン横へ「Markdown 書き出し / ドラッグ出力 / 公式 AI アプリへ送る（Deep Link 等）」を追加する出口がすでに 1 箇所に集約されている。
