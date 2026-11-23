# KoeNote UI リニューアル — 実装計画（仕様・手順・進捗）

（2026-11-23 確定。背景とコンセプトは `ui-renewal-concept.md`、作業の進め方は `ui-renewal-handoff.md`）

状態: **承認済み・実装待ち**

参照モック: `doc/ui-renewal-mock.html`（ブラウザで直接開ける。上部の「会話中 / 会話後」で状態切替。イメージカラー切替ボタンは比較用の名残で、確定は #1d8070）

---

## 1. 画面仕様

### 1.1 全体構成

```
TitleBar      [■ KoeNote]                       [● 新しい会話 ▾]  [_ □ ×]
┌──────────┬──────────────────────────────┬────────────┐
│ 左: 会話一覧 │ 中央: 会話（主役・最も明るい面）  │ 右: 記録      │
└──────────┴──────────────────────────────┴────────────┘
StatusBar     ● 文字起こし状態 / 処理キュー / エラー            ⚙ 設定
```

- タブ機構（TabBar / TabContext / WELCOME / PLAYER / ADVANCED_RECORDING）は**廃止**。「選択中の会話」と「録音中か」だけで画面が決まる
- 罫線は使わず、面の色の差で区切る。中央だけ角丸の明るい面
- 列幅の目安: 左 230px / 中央 可変 / 右 270px

### 1.2 TitleBar
- 左: ロゴマーク（14px 角丸四角・イメージカラー）＋「KoeNote」
- 右: 「● 新しい会話」（赤）＋ ▾（音源選択: マイク / PC 音声 / 両方、マイクデバイス）。既定値は設定から。▾ を開かずに押せば既定値で即録音開始
- 録音中は「● 新しい会話」を非表示
- ウィンドウ操作ボタン（最小化・最大化・閉じる）は維持

### 1.3 左: 会話一覧
- v2 セッション＋旧形式ファイル（閲覧専用）を**同じ見た目**で表示
- 日付でグループ化（今日 / 昨日 / M/D）、新しい順
- 各行: タイトル（未設定なら日時から生成）、開始時刻 · 長さ
- 状態表示: 録音中（赤「● 録音中」）/ 中断（「中断」）/ 後処理中（「文字起こし中」）
- 上部に検索（タイトル・ファイル名の部分一致。全文検索は対象外）

### 1.4 中央: 会話
**ヘッダー（2段）**
- 1段目: タイトル（クリックでその場編集）/ 日時・長さ（muted）/ 右端に状態別の操作
  - 会話後: 再生ボタン＋「現在位置 / 全体」＋「⋯」メニュー
  - 会話中: 音量メーター（小）＋「● mm:ss」＋「終了」
- 2段目: 「＋ メモ」（押すとその場で1行入力に展開。自分用メモ）
- その下に細い帯（3px）: 再生位置＋印の位置（黄・青の短い縦線）。会話中は満了表示

**本文**
- 複数ソースの transcript を時刻順にマージして1本の会話にする
- 話者が変わるときだけ見出し（「自分」=イメージカラー、「相手」=muted、時刻は faint）
- 本文 15px / 行間 1.85 / 最大 66ch
- 会話後: 行（発言）クリックでその位置から再生
- 会話中: 最新行の末尾にカーソル点滅、自動スクロール
- 印の付いた発言は蛍光ペン風の背景色

**選択ツールバー**（本文をなぞったとき、選択範囲の上に黒い丸いバー）
- `[解説]`（イメージカラーの塗り）| `[● 重要] [● 決定]` | `[外す]`（選択範囲に印がある場合のみ）
- 印の付いた発言を単にクリックしたときは `[● 重要] [● 決定] [外す]`
- 会話中・会話後どちらでも使える

**会話中の下部バー**（中央下端に浮く黒い丸いバー）
- `[案を出す]` のみ（常時表示の印ボタンは置かない）

**空状態**（会話を選んでいない・1件もない）
- 中央に「● 新しい会話」ボタンだけ。説明文は置かない

**「⋯」メニュー**（会話後のみ）
| 項目 | 条件 |
|---|---|
| 表示する文字起こし（ライブ / 後処理結果の切替） | 複数ある場合 |
| 再文字起こし…（エンジン・モデルを選ぶ小ダイアログ） | v2 セッション |
| 欠けを補完 | 欠けチャンクがある場合のみ |
| 音声を書き出す…（音源選択付き） | v2 セッション |
| テキストをコピー（プロンプトなしの全文） | 常時 |
| 削除 | 常時（確認はアプリ内 UI で） |

### 1.5 右: 記録
- 見出し「記録」＋件数
- 印を付けた発言を種類ごとにまとめて表示（決定 → 重要の順）。各項目は本文2行まで＋時刻・話者。クリックで本文の該当箇所へスクロール
- 印がないときは「印を付けた発言がここに並びます」1行（faint）
- 下端に「まとめる」ボタン（イメージカラー、全幅）

### 1.6 StatusBar
- 左: 文字起こしの状態（準備OK / サーバー停止 / モデル未インストール）。異常時はクリックで設定のモデル管理を開く
- 後処理キュー: 「文字起こし中 1/3」
- エラー: 短文で表示（録音エラーは中央ヘッダー側）
- 右: 「⚙ 設定」→ 既存 SettingsModal（新トークンで再スタイル）

### 1.7 コピーの結果表示
- コピー後、中央上部に緑の丸いトースト「『案を出す』をコピーしました」を2秒

## 2. AI への頼みごと（プロンプト）

共通ヘッダー（タイトル・メモがある場合）:
```
会議「{title}」（{M/D HH:mm}、話者: 自分 / 相手）
メモ: {memo}
```
発言の書式: `[HH:mm 自分] テキスト`（旧形式で話者不明なら `[HH:mm] テキスト`）

| 頼みごと | 対象 | 本文 |
|---|---|---|
| 解説 | 選択文字列（最大80字）＋選択発言の前2・後1発言 | `会議中に出た「{選択}」について、この会話の文脈を踏まえて簡潔に解説してください。` ＋ `前後の発言:` ＋ 発言列 |
| 案を出す | 直近6発言 | `以下は進行中の会議の直近の発言です。議論が行き詰まっています。` / `抜けている観点や、別の案を3つほど、短く挙げてください。` ＋ 発言列 |
| まとめる | 全発言（印の発言は先頭に【決定】【重要】） | `この会議の文字起こしから、要点・決定事項・TODO（担当と期限があれば併記）をまとめてください。` / `【決定】【重要】の印が付いた発言は特に重視してください。` ＋ 発言列 |

- プロンプト生成は**純粋関数**として `src/shared/` か feature 内 `prompts.ts` に置き、ユニットテストを付ける
- 文言は将来ユーザー編集可能にする想定で定数としてまとめておく（今回は編集 UI なし）

## 3. デザイントークン

`src/renderer/app/styles/global.css` の CSS 変数を差し替える（既存の変数名 `--color-*` 等は残して値を変えるか、新命名へ移行するかは実装判断。旧名を残す場合は新名の別名にする）。

| 用途 | 値 |
|---|---|
| 左右パネル・ウィンドウ地 | #f1f0eb |
| 中央（会話面） | #fdfcf8 |
| ホバー・入力地 | #e8e7e1 |
| 文字 | #28282a |
| 弱い文字 | #75746e |
| さらに弱い文字 | #b6b4ad |
| イメージカラー（accent） | **#1d8070** |
| 録音・危険 | #c8463d |
| 成功 | #3d8a57 |
| 印: 重要（背景 / 点） | rgba(245,190,0,.34) / #e2b200 |
| 印: 決定（背景 / 点） | rgba(70,130,230,.20) / #3d78d8 |
| 影 | 0 4px 18px rgba(70,55,25,.12) |
| 角丸 | 小 4px / 中央面 6px / バー・トースト 999px |
| フォント | IBM Plex Sans JP（400/500/700）、等幅は既存 mono を維持 |

- ダークテーマは今回作らないが、色はすべて変数経由にして後から追加できる形にする
- 絵文字アイコン（🎙️📄🎵 等）は新 UI では使わない（検索の虫眼鏡などは SVG かテキスト記号）

### フォント同梱
- `@fontsource/ibm-plex-sans-jp` を追加し、**woff2 のみ・400/500/700** を読み込む（同パッケージの CSS は woff も参照するため、woff2 だけを参照する CSS を用意する）
- webpack.renderer.config.js にフォント用の asset/resource ルールを追加
- ビルド後に増えた容量を計測し、作業ログに記録する（見込み 6〜7MB）

## 4. データ変更

| 項目 | 内容 |
|---|---|
| メタ保存 | `Session.meta` に `title?: string` / `memo?: string` / `marks?: SessionMark[]` |
| 印の型 | `interface SessionMark { id: string; kind: 'important' \| 'decision'; start: number; end: number }`（セッション相対秒。発言の start/end を保存） |
| IPC | `SessionUpdateRequest` に `meta?: Partial<{ title; memo; marks }>` を追加し、sessionStore で既存 meta とマージ保存。ipcContract / types.ts(ElectronAPI) / preload / main handler を揃える |
| 会話マージ | `mergeConversation(transcripts, sources) → ConversationLine[]`（`{ start, end, text, speaker: 'me' \| 'other' \| null, sourceId }`）。microphone=自分、desktop=相手、mixed/不明=null。shared/ に純粋関数で置きテスト |
| 旧形式 | `TranscriptionFile`（transcription:load）→ ConversationLine[] の変換関数。speaker=null。タイトルはファイル名、メモ・印は不可（UI で印ボタンを出さない） |
| 印の対応付け | 表示時、発言の [start,end] と印の [start,end] が重なれば印付きとみなす |

## 5. 旧 UI 機能の扱い

| 機能 | 扱い |
|---|---|
| 再生・シーク・音量 | 中央ヘッダーへ（音量は簡略化可） |
| transcript 切替 / 再文字起こし / 欠け補完 / 音声書き出し / 全文コピー | 「⋯」メニューへ（1.4） |
| transcript のテキスト編集・保存 | **今回削除**（次段階候補） |
| 旧ファイル用「文字起こし」ボタン | 削除 |
| チャンク詳細・統計（RecordingChunksPanel 等） | UI から削除（ロジック・テストは残してよい） |
| メタデータパネル | 削除 |
| 録音画面の設定アコーディオン | 削除。既定値は SettingsModal、今回だけの音源は ▾ |
| MainControlPanel のハードコード既定値 | SettingsContext の値に置き換え |

## 6. ステップと進捗

各ステップ完了時に: `npm test` 通過 / `npm run build` 通過 / 該当箇所を KamoX で起動確認（スクリーンショット）/ 下表と作業ログ更新 / コミット。

| # | 内容 | 完了条件 | 進捗 |
|---|---|---|---|
| S-1 | ブランチ準備（handoff 参照） | `feat/ui-renewal` 上で作業開始 | ✅ 2026-11-23 |
| S0 | トークン・フォント | 新パレット・フォントが全体に反映、容量計測済み | ✅ 2026-11-23 |
| S1 | シェル（TitleBar・3ペイン・StatusBar）、タブ廃止、選択状態の Context | 起動して3ペインが出る。旧タブ UI が消えている | ✅ 2026-11-23 |
| S2 | データ変更（meta IPC・印型・mergeConversation・旧形式変換・プロンプト関数） | ユニットテスト追加・通過 | ✅ 2026-11-23 |
| S3 | 左: 会話一覧 | セッション/旧ファイルが日付グループで出る、検索・状態表示 | ✅ 2026-11-23 |
| S4 | 中央（会話後）: ヘッダー・メモ・帯・本文・再生・選択ツールバー（解説・印） | 印が保存され再起動後も残る、解説コピーが動く | ✅ 2026-11-23 |
| S5 | 中央（会話中）: 録音開始（▾ 音源選択）・ライブ本文・音量・案を出す・終了→会話後 | 録音→ライブ表示→終了→同じ会話が会話後で開く | ✅ 2026-11-23 |
| S6 | 右: 記録パネル・まとめる | 印一覧・ジャンプ・まとめるコピーが動く | ✅ 2026-11-23 |
| S7 | 「⋯」メニュー（旧 PlayerCard 機能の移設） | 再文字起こし・欠け補完・書き出しが新 UI から動く | ✅ 2026-11-23 |
| S8 | StatusBar の状態表示・SettingsModal / モデル管理の再スタイル | サーバー状態・キュー・エラーが表示される | ✅ 2026-11-23 |
| S9 | 旧 UI 撤去・KamoX E2E を新 UI のセレクタに更新・CLAUDE.md/ドキュメント更新 | `npm run e2e` 通過、未使用コード削除 | ✅ 2026-11-23 |
| S10 | 実機確認の修正（一覧重複・既定タイトル・印波及・CSS 系・音源メニュー・日付グループ・transcript ラベル） | 指摘7件の修正＋ユニットテスト、npm test/build/e2e 通過 | ✅ 2026-11-23 |
| S11 | 設定画面再編（dead UI 撤去・saveFolder を本物に接続・エンジン選択＋speech.cpp ライブ対応） | 機能しない設定の除去、作業フォルダが実際の保存先を変える、エンジン選択で speech.cpp ライブ文字起こしが動く、npm test/build/e2e 通過 | ✅ 2026-11-23 |

## 7. 対象外
- 左右パネル折りたたみ、ミニウィンドウ、グローバルホットキー
- AI 応答の貼り戻し（G2）、ローカル LLM / API 接続（G3）
- ダークテーマ、transcript 編集、全文検索、プロンプト編集 UI

## 8. 作業ログ
- 2026-11-23 計画確定（フォント: woff2・3ウェイト同梱 / 旧形式: 閲覧専用で残す / ブランチ: main マージ後 feat/ui-renewal / 旧機能は「⋯」に集約）
- 2026-11-23 S-1 完了: doc コミット（ec21cbd, refactor/architecture-v2 上）→ npm test 453 pass → main へ --no-ff マージ（851b6a1）→ `feat/ui-renewal` 作成。push は未実施
- 2026-11-23 S0 完了: `@fontsource/ibm-plex-sans-jp` 追加、`scripts/gen-font-css.mjs` で woff2 のみの `styles/fonts.css`（369 face・unicode-range 分割）を生成してコミット対象化。webpack `asset/resource` ルール追加。`global.css` の `:root` を新トークン化（旧 `--color-*` は別名で残置）。フォント実容量 **4.15 MiB**（見込み 6〜7MB より小）。npm test 453 pass / build OK / dev-server+Playwright で見た目・フォント読込確認（`.kamox/screenshots/s0-tokens-check.png`）
- 2026-11-23 S1 完了: `WorkspaceContext`（選択中の会話 + 音源/デバイス選択）・`useStartConversation`（設定既定値で録音開始）新設。TitleBar を ロゴ＋「● 新しい会話 ▾」（音源=マイク/PC音声/両方→separate・マイクデバイス列挙）に刷新。MainLayout を 3 ペイン `.cols` に書換、StatusBar 新設（⚙設定→既存 SettingsModal）。`shell.css` 新設（旧クラスと非衝突・モックのスタイルを新トークンに適合）。index.html のタイトル・初期背景を KoeNote/生成りに。TabProvider を App から除去（旧 tab 系ファイルは S9 で削除）。smoke test を 3 ペイン＋旧タブ非表示に更新。npm test 453 pass / tsc clean / build OK / Playwright 目視（.kamox/screenshots/s1-shell.png）
- 2026-11-23 S2 完了: `SessionMark`（important/decision・時間帯 start/end）・`SessionMeta`（title/memo/marks + 任意キー）・`mergeSessionMeta` を session.ts に追加。`SessionUpdateRequest.meta` で sessions:update IPC 経由の永続化を開通（sessionStore.updateSession が meta をマージ）。`shared/conversation.ts` 新設 — `mergeConversation`（複数ソース transcript を時刻順に1本へ・microphone=自分/desktop=相手/mixed,不明=null・空テキスト除去）・`legacyToConversationLines`（旧 .trans.txt→speaker=null 行）・`markForLine`/`isLineMarked`（時間帯重なりで印対応）。`shared/prompts.ts` 新設 — 解説（選択≤80字＋前2後1発言）/案を出す（直近6発言）/まとめる（全発言・印は【決定】【重要】接頭辞）の3関数＋PROMPT_TEXT 集約・ヘッダー（タイトル/日時/話者構成/メモ）。新規テスト conversation 7件・prompts 9件・mergeSessionMeta 3件・updateSession meta 2件（計+21件）。npm test 474 pass / tsc clean / build OK。画面変更なしのため KamoX 確認は S3 以降に合わせる
- 2026-11-23 S3 完了: `shared/conversationList.ts` 新設 — `ConversationListItem` ビューモデル・`listItemFromSession`（meta.title or 「M/D HH:mm の会話」生成・状態=recording/interrupted/finalizing・実行中transcript→文字起こし中）・`listItemFromLegacyFile`（音声＋trans.txt ペアのみ対象・拡張子なしファイル名がタイトル）・`filterConversationItems`（タイトル/ファイル名部分一致）・`groupConversationItemsByDay`（今日/昨日/M/D・新しい順）・`formatDurationClock`。`useConversationList` フック（sessions:list＋getFileList(saveFolder) 統合読込・listRefreshKey で再読込）と `ConversationList` 実装（選択で WorkspaceContext.select）。MockElectronAPI を新UI向けに実データ化（ペア付き旧ファイル2件・セッション2件・非ペア除外確認用1件）。新規テスト8件。npm test 482 pass / tsc clean / build OK / Playwright 目視（.kamox/screenshots/s3-list.png）
- 2026-11-23 S4 完了: `useConversationData`（session: load＋全transcript→mergeConversation / legacy: transcription:load→legacyToConversationLines・readOnly）・`useAudioPlayback`（loadAudioFile→HTMLAudio・sessions/<id> ディレクトリでチャンク結合）・`PostConversationView`（タイトルその場編集・「＋ メモ」・帯=再生位置+印tick・選択ツールバー・toast）・`ConversationBody`（話者変更時のみ見出し・印は mark.mki/.mkd 蛍光風）・`SelectionToolbar`（解説は選択時のみ・外すは対象行に印があるときのみ・legacy は解説のみ）。印は SessionMark{start,end} で sessions:update meta に永続化・1行1印（重複は置換）・外すは重なり判定で除去。選択は range.intersectsNode で行特定（mock 準拠・80字上限は EXPLAIN_SELECTION_MAX 共通）。旧形式はメモ/印/タイトル編集を出さない。MockElectronAPI を transcript 付きセッション＋sessionLoad/sessionUpdate 対応に拡張。npm test 482 pass / tsc clean / build OK / Playwright 目視（s4-post/s4-toolbar/s4-marked/s4-legacy）
- 2026-11-23 S5 完了: 選択ツールバー/印操作を `useSelectionToolbar`（選択検出→pending解決→ツールバーJSX生成）と `useSessionMarks`（sessionLoad/sessionUpdate 経由の印 CRUD）に抽出し post/live で共有。`ConversationBody` を forwardRef 化し `live`（末尾行に new カーソル）・`autoScroll`（行追加時に最下部へ）・`onMouseUp` を追加。`LiveConversationView` 新設 — 録音開始時刻タイトル・`recordingData.audioLevel` の音量メーター・● mm:ss 経過・「終了」（stopRecording→refreshConversations→同じ sessionId を select で会話後へ）・ライブ本文（recordingData.chunks の transcriptionText を時刻順 ConversationLine 化・microphone=自分/desktop=相手）・「案を出す」（buildIdeasPrompt→clipboard→toast）。PostConversationView を共通 hook へ統合して重複除去。ConversationPane は isRecording で live/post を分岐（S1 の仮実装を撤去）。新規テスト ConversationPane.test.tsx（録音→ライブ表示→「終了」ボタン→sessionLoad が同 id で呼ばれ会話後ビューに遷移）。npm test 483 pass / tsc clean / build OK。ライブ表示の目視は dev-server では実録音不可のため RTL テストで担保・実機確認は S9 の E2E に含める
- 2026-11-23 S6 完了: `ActiveConversationContext` 新設 — 中央・右が別々に sessionLoad すると印更新が同期しないため、表示中会話（選択中=post/legacy・録音中=live）を MainLayout 配下で共有する唯一のデータソースに。lines/marks/title/memo/startedAt/readOnly を正規化し、addMark/removeMarks（live は useSessionMarks・post は data.marks+updateSessionMeta、両方「1行1印の重なり置換」）と scrollToLine（`.ln[data-i]`→scrollIntoView center/smooth）・トースト（中央上部2秒、仕様1.7）を提供。ライブ用 chunk→行変換を LiveConversationView から移設、両ビューのローカルトーストを撤去して ConversationPane で一元描画。`RecordsPane` 実装 — 件数・markForLine で印付き行を種類別グループ（決定→重要の順、.grp/.gh ドット+.q 2行クランプ＋`HH:mm 話者`）・クリックで本文ジャンプ・空時「印を付けた発言がここに並びます」・「まとめる」で buildSummaryPrompt→clipboard（lines 空なら disabled）。MockElectronAPI の完了セッションに marks 追加（目視用）。テスト+1件（記録パネルの並び順・件数・まとめコピー内容）。npm test 484 pass / tsc clean / build OK / Playwright 目視（.kamox/screenshots/s6-records.png）
- 2026-11-23 S7 完了: `ConversationMenu` 新設（PostConversationView ヘッダーの「⋯」ボタン・外クリックで閉じる・パネル内遷移 menu→retranscribe/export/confirm-delete）。transcript 切替は複数 transcript があるときのみ表示（すべて/個別・選択中に ●）。`useConversationData` を再構成し loadedTranscripts/activeTranscriptId/reload/selectTranscript を公開（ActiveConversationContext 経由で選択切替 → 行を再導出）。再文字起こしは enqueueSessionTranscription（エンジン選択 Kotoba-Whisper/speech.cpp＋speech.cpp モデル選択）・欠け補完は missingLiveChunkNumbers が1件以上ある live transcript のみ表示し enqueueSessionFill、どちらも onTranscriptionJobUpdate で terminal まで監視→reloadConversation＋refreshConversations＋トースト（再文字起こしは新 transcriptId を自動選択）。音声書き出しは音源選択（マイク/PC音声＋format）→saveFileDialog→sessionExportAudio。全文コピーは formatConversationLine で表示中の行をコピー。削除は確認パネル→sessions:delete（新IPC: contract/sessionStore.deleteSession=assertSafeId+session.json 確認+recursive rm/handler/preload/types/Mock）or legacy なら deleteFile×2→select(null)+一覧更新。`shell.css` に .ovf/.cmenu 系スタイル追加。npm test 493 pass（S7 フローテスト: transcript 切替・全文コピー・削除→選択クリア）/ tsc clean / build OK / dev-server 再起動で Playwright 目視（s7-menu.png。編集中の中間コンパイルエラーで overlay が残ったため再起動して解消）
- 2026-11-23 S8 完了: `useTranscriptionStatus` 新設（features/transcription）— speechGetServerStatus+onSpeechServerStatus（ライブエンジンは faster-whisper 固定）・getInstalledModels・transcriptionListJobs+onTranscriptionJobUpdate を集約し health（ok/server-stopped/model-missing/checking）・キュー進捗・直近失敗ジョブ error を返す。キューはバッチ総数を保持し「文字起こし中 n/m」（running が無い全 queued 時は 1 始まりにクランプ）。StatusBar を実装 — 状態テキスト（●準備OK=緑/サーバー停止・モデル未インストール=赤・異常時クリックで SettingsModal のモデル管理タブを開く）＋キュー＋エラー短文＋⚙設定。SettingsModal に initialTab prop 追加。録音エラーは StatusBar から外し仕様どおり LiveConversationView ヘッダー直下 `.liveerr` に移動。CSS 再スタイル — SettingsModal の未定義変数修正（--color-primary→--accent・--color-accent-rgb→実値）、global.css の .btn フォーカス影をアクント色へ、ModelStatus.css をフル書換（#333/#666/#007bff/#28a745→新トークン）、ModelDownloader/ModelManager の accent-hover fallback 旧青・danger hover を整理。MockElectronAPI の getInstalledModels を small+kotoba-whisper-v2.0-faster に。新規テスト StatusBar.test.tsx 4件（準備OK・未導入→モデル管理タブ・キュー n/m・失敗エラー）。npm test 497 pass / tsc clean / build OK / Playwright 目視（s8-settings-models.png）
- 2026-11-23 S9 完了: 旧 UI を全撤去 — tabs/（TabContext/TabBar/TabContent/TabTypes）・MainControlPanel・library の LeftPanel/SimpleFileList/LibraryContext・player/（PlayerCard/RecordingChunksPanel）・recording/components（AdvancedRecordingCard/ChunkViews）・shared/components/TextDisplay 全体を削除。`RecordingState` は `features/recording/types.ts`、チャンク窓ロジックは `features/recording/services/chunkWindow.ts` へ移設（ロジックとテストは保持）。`global.css` を 966→222 行に削減（旧クラス群を除去）。`App.tsx` から LibraryProvider を除去し Settings/Recording/Workspace のみに。KamoX E2E を新 UI セレクタへ全面書換 — 録音は「● 新しい会話」＋▾ の .srcmenu-item、停止は `stop-recording`、セッション操作は会話一覧検索（placeholder「会話を検索」→ .sess）＋「⋯」メニュー（menu-retranscribe/engine-select/model-select/retranscribe-go・menu-fill・menu-export/export-source/export-go）。チャンク詳細パネル検証と WAV 録音フローは新 UI に経路が無いため削除、外部サーバー使用時にサーバー stdout が拾えない問題は `transcript 保存:` ログ（saved カウント）で代替判定に修正。`useTranscriptionStatus` の onSpeechServerStatus で `external` を稼働扱いに修正（E2E で発見した実バグ）。空状態ボタンの testid 重複を `new-conversation-empty` に解消。CLAUDE.md の renderer 構成・状態管理を新構成に更新。npm test 497 pass / build OK / `npm run e2e` **39 pass / 0 fail**
- UI リニューアル全フェーズ（S-1〜S9）完了。残課題: G2（AI 応答のセッション保存）・G3（LLM 連携）は対象外。WAV 録音は新 UI から選択不可（パイプライン自体は残存・設定項目は spec 未指定）
- 2026-11-23 S10 完了（実機確認の修正7件）:
  1. 一覧重複 — `getFileList` は sessions/<id> を音声+transcript ペア扱いでも返すため `listItemFromLegacyFile` に `file.isSession` 除外を追加。MockElectronAPI に isSession 項目を追加し再現を担保
  2. 既定タイトル — 未設定時の中央ヘッダーを一覧と同じ `defaultConversationTitle`（M/D HH:mm の会話）に統一。`ConversationData.displayTitle` を新設しヘッダー表示・編集初期値・プロンプトヘッダー（解説/案を出す/まとめる、context.title 経由で会話中も同関数）を共通利用。タイトルクリックでそのまま編集可
  3. 印の波及 — `markForLine` を区間重なり判定から「行の中心が印の範囲内 または 印の中心が行の範囲内」に変更。隣接セグメント境界の微小な重なりで前後行に波及しなくなった。広い印（複数行選択）・行より小さい印も正しく対応
  4. 左一覧の横スクロール — `.sess .t` を nowrap+ellipsis、`.list` を overflow-x:hidden
  5. 音源メニュー — `.srcmenu` に max-height:320px+縦スクロール。マイクデバイス未選択（micDeviceId=null）は「Default」項目を選択中（✓）表示、選択で null に戻せる
  6. 日付グループ — ラベルではなく日付キーでグループ化し年違い同月同日を分離。今年以外のラベルは `Y/M/D`
  7. transcript 切替ラベル — `ライブ / マイク / small` のように音源（マイク/PC音声）を挟んで区別
  - 新規テスト TitleBar.test.tsx 2件（Default 選択表示・切替）。conversationList +3件（isSession 除外・Mock再現・年グループ）・conversation +2件（境界波及しない・大小印対応）・ConversationPane +1件（生成タイトル表示/編集/プロンプト）＋transcript ラベル音源の検証を S7 テストに追記
  - npm test **505 pass（8 skip）** / tsc clean / build OK / `npm run e2e` **40 pass / 0 fail**
  - 別途: dev-server 停止中のブラウザタブ由来の WebSocket 再接続スパム報告を受け、`process.memoryUsage` が renderer の process シムに無い問題を `safeMemoryUsage()` ガードで解消（別コミット 4351d0c）
- 2026-11-23 S11 完了（設定画面再編＋speech.cpp ライブ対応）:
  - **棚卸し結果**: 機能しない設定が3件あった — デスクトップ音声チェック（音源選択は TitleBar ▾ へ移管済みで消費者ゼロ）、チャンク分割時間（useStartConversation が 3.0 固定）、作業フォルダ（localStorage に書くだけで誰も読まず、実保存先は settings.json の saveFolder で UI から変更不可だった=実害バグ）
  - **UserPreferences 整理**: `desktopAudio`/`chunkDurationSeconds`/`file`/`detailed` を型ごと削除（localStorage の koeNote_fileSettings/koeNote_detailedSettings は書かなくなった）。旧保存データは既定値へ浅くマージして読むため上位互換を維持
  - **作業フォルダを本物に接続**: `settings:save` IPC を新設（settingsStore.ts=Electron非依存の読み書き関数・handler・preload・ElectronAPI 型・Mock）。SettingsModal の作業フォルダは開くたび loadSettings→saveFolder を読み、OK で saveSettings に書く。workspaceRoot() は毎回 settings.json を読むため即時反映。リセット対象外（ユーザー決定）
  - **モデル選択の統一**: モーダル内ローカル state `currentModel`（初期値 'small' 固定で開くだけで保存値が壊れる不整合バグがあった）を廃止。一般タブのドロップダウンと Manage Installed の Select が同じ `localTranscriptionSettings.model` を書き、Select は engine='faster-whisper' も同時に立てる（選んだモデルが確実に使われる状態に）
  - **エンジン選択**: `transcription.engine`（'faster-whisper'|'speech.cpp'）＋`transcription.speechCppModel` を UserPreferences に追加。一般タブにエンジンセレクタ、モデル一覧はエンジン別（faster-whisper=インストール済み / speech.cpp=speechCppListModels の fetched かつ task=recognition）
  - **speech.cpp ライブ文字起こし**: 新 `SpeechCppLiveEngine`（services/speechCppLive.ts）— LiveTranscriptionEngine と同じ面（connect/sendChunk/disconnect+callbacks）で、mp3 チャンクを mp3ToWav16k→`POST /v1/audio/transcriptions` に逐次送る。serve は1リクエストずつなので `speechCppRuntime.ts`（サーバーシングルトン共有＋`enqueueSpeechCppRequest` で post ジョブとライブの POST を直列化）を新設し、transcriptionJobs のローカルサーバー所有を移管。POST 本体は speechCppPost.ts から `postWavToServer` を切出して共用。`transcription:connect` に `options:{engine,model}` を追加（後方互換）。TranscriptionConfig→IpcTranscriptionEngine→RecordingContext（transcript ref の engine も記録）→useStartConversation の順に配線
  - **StatusBar**: useTranscriptionStatus がエンジンを受けて健康チェックを分岐（speech.cpp は遅延起動のため「サーバー停止」なし＝モデル fetched 有無、バイナリ未導入時は停止相当）
  - 新規テスト: speechCppLive 7件・settingsStore 4件・settingsContext 3件・buildStartConfig 5件・StatusBar speech.cpp 分岐 2件（計+21件）
  - npm test **526 pass** / tsc clean / build OK / `npm run e2e` **40 pass / 0 fail**
- 2026-11-23 実機バグ修正（文字起こし2重＋[desktop] 未接続エラー）:
  - 実データ調査で判明: `startRecording` の `isRecording` ガードは全 await 完了後にしか立たず、開始処理中の二重呼び出しが可能だった。2回目の開始が `audioWorkletServicesRef` を `new Map()` で置き換えるため、1回目の録音サービスが参照を失ったまま動き続け、以後の全セッションにチャンク（採番継続・新旧2系列が混在）と文字起こしを混入。transcript は旧エンジンが残した `transcription:result` 購読経由で同じ結果を二重追記し全セグメント×2、旧エンジンの送信は新接続に切断され `[desktop] サーバーに接続されていません` を連発していた
  - 修正: `startingRef` による同期リエントリガード（guard を try 外に置き finally で解除、失敗後のリトライも可）＋新規開始前に残存サービスを `stop()` で後始末（WS 購読も解除される）＋`RecordingSession.appendTranscription` で同一 chunkNumber の重複追記を抑止（ペンディング含む）
  - テスト: recordingSession +2件（重複結果・ペンディング重複）、RecordingContext +2件（開始中二重呼び出し・失敗後リトライ）
  - npm test **530 pass** / tsc clean / build OK / `npm run e2e` **40 pass / 0 fail**
  - 副作用として `state=recording` のまま残る空セッション（混入前の置き去り）が発生し得る。既存の混入セッションは自動修復しない
- 2026-11-23 実機バグ修正（再生が無音）:
  - 実データ調査で判明: separate 録音の再生が常に「最初の enabled ソース（=microphone）」のトラック固定だった。`file:loadAudio` が `readSessionAudio(target)` を sourceId 無しで呼んでおり、実音声が desktop 側にしかないセッションでは無音のマイクトラックを再生していた
  - 修正: `file:loadAudio` の IPC 契約に `sourceId?` を追加し preload・ElectronAPI 型・Mock を貫通。`ConversationData.audioSourceId` を新設し、再生ソースは「表示中の transcript 群」から選ぶ — shared/transcript.ts の `audioSourceIdForPlayback`（セグメントのある最初の transcript の sourceId、全て空なら先頭にフォールバック）。…メニューで transcript を切り替えると対応トラックの音声が再生される（UI 追加なし・既存の transcript 選択に追従）
  - テスト: transcript.test.ts +4件（セグメント有り優先・単一・全空フォールバック・0件で undefined）
  - npm test **526 pass（8 skip）** / tsc clean / build OK / `npm run e2e` **41 pass / 0 fail**
- 2026-11-23 実機 UI 修正7件（シーク・サイドバー可変・録音ボタン・loader・ステータスバー等）:
  1. 再生スライダー — `data-testid="track"` の帯をポインタ操作可能に（pointerdown/move で getBoundingClientRect から比率計算→seek、範囲外クランプ、draggingRef でドラッグ中の timeupdate 上書きを防止、role=slider+aria-value*）
  2. アイコンサイズ・位置ずれ — ボタン内グリフの font-size/line-height を統一、flex 中央揃え、win-btn グリフの垂直ずれ修正、未定義変数 `--radius-card` を `--radius-main` に修正（既存バグ）
  3. 左右サイドバー可変 — `.cols` を5列グリッド化し `resize-left`/`resize-right` ハンドルを新設（pointer ドラッグで幅変更・左160–480px/右200–560px にクランプ・localStorage `koeNote_paneLeft`/`koeNote_paneRight` に保持）
  4. TitleBar/StatusBar 拡大＋ボーダー — TitleBar 36→40px・StatusBar 24→28px、各々下/上ボーダー追加
  5. 録音ボタンを四角に — `.newconv` の border-radius を pill→--radius-main、開始中はスピナー＋「開始中…」表示
  6. 録音開始 loader — `RecordingContext` に `isStarting` を公開（startingRef と連動）。TitleBar は開始中ボタン＋▾ を無効化、ConversationPane は `start-loader`（スピナー＋「会話を開始しています…」）を表示
  7. StatusBar の情報拡充 — 録音中/開始中は transcription health より優先して「録音中」「録音を開始しています…」（data-health=recording）を表示、`statusbar-engine` に「エンジン名 · 選択モデル」を追加（TRANSCRIPTION_ENGINES のラベルを共有化）
  - 新規テスト: MainLayout.test.tsx 4件（ドラッグ・逆方向・クランプ・永続化）・TitleBar +1件（開始中無効化）・StatusBar +2件（エンジン/モデル表示・録音状態優先）・ConversationPane +1件（シーク操作）＋ tests/mocks/audioWorklet.ts（startWithConfig の resolve/reject/pending を制御する共通モック）
  - jsdom には PointerEvent が無いため、テストでは MouseEvent で pointer* 型イベントを生成して clientX/buttons を渡す
  - npm test **542 pass** / tsc clean / build OK / `npm run e2e` **41 pass / 0 fail**（E2E 実行のため残存 dev-server PID 26080 を停止）
- 2026-11-24 左ペイン・メモ欄の実用性改善:
  1. 一覧タイトルのインラインリネーム — セッション行のタイトルをダブルクリックで `rename-input` 編集に切替（Enter/blur 確定・Escape 取消・空/変更なしは破棄）。確定で `sessionUpdate(id,{meta:{title}})` → `refreshConversations()`。旧形式行は対象外
  2. 検索プレースホルダー — 「会話を検索」→「タイトルで検索」（filterConversationItems は title/fileName 一致、UI 表記を実態に合わせる）
  3. メモのマウスリサイズ — `.memo` を `resize: none`→`resize: vertical`＋max-height 240px＋overflow-y auto。autoGrow は `height` ではなく `minHeight` に scrollHeight を反映する方式に変更し、手動 resize と競合しないようにした
  - 新規テスト: ConversationList.test.tsx 5件（placeholder・リネーム確定/取消/空入力・旧形式不可）
  - npm run test:unit **580 pass** / tsc clean / build OK
- 2026-11-24 狭幅崩れ修正＋タイトル鉛筆ボタン＋一覧行メニュー:
  1. 狭幅ヘッダー崩れ修正 — `.trow` に flex-wrap を追加しタイトルを1行省略（ellipsis）に。meta/play は nowrap でまとまって折り返す
  2. タイトル編集鉛筆アイコン — `TitleField` に `title-edit-btn`（SVG 鉛筆、readOnly 時は非表示）を追加。タイトルクリック編集も維持
  3. 一覧行メニュー — 各行右に ⋯ ボタン（`.sess-act`）＋ドロップダウン（`.itemmenu`）で「編集（セッションのみ）/ ファイルの場所を開く / 削除（行内インライン確認）」。行は `.sess-row` > `.sess`+`.sess-actions` 構造に変更
  4. `file:reveal` IPC 新設 — `shell.showItemInFolder`（workspaceRoot 配下にパスガード）。セッションは `sessions/<id>`、旧形式は音声ファイルを開く。削除はセッション `sessionDelete` / 旧形式は音声+transcript の `deleteFile`、選択中なら選択解除＋一覧再読込
  - 新規テスト: ConversationList +6（メニュー編集・reveal 両形式・削除確認/取消・旧形式2ファイル削除）・ConversationHeaderMeta +2（鉛筆で編集開始・readOnly 非表示）
  - npm run test:unit **596 pass**（whisper 稼働中のため ttsAccuracy 8件も実行済み）/ tsc clean / build OK
