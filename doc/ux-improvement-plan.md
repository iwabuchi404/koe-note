# KoeNote UX・実用性改善プラン（仕様・手順・進捗）

（2026-11-23 作成。UI リニューアル完了後の実運用評価に基づく改善計画。実装手順・ルールは `doc/ux-improvement-handoff.md` を参照）

状態: **短期プラン（ST-1〜ST-7）全ステップ完了（2026-11-23）**

---

## 1. 背景と全体ロードマップ

UI リニューアル（`doc/ui-renewal-plan.md` S-1〜S11）により、「AI と往復できる会話ノート」としての3ペイン骨格とデザイン言語は完成した。一方で、実際の会議中・振り返り中の利用を想定した評価から、**録り逃し事故・開始失敗の不可視・末尾チャンク欠落・2トラック片肺再生・自動スクロール暴走・重複マージ**といった実用上のボトルネックが判明した。

本計画では、コンセプト（「主役は会話、技術は奥へ」「説明文や過剰な演出を足さない」）を維持したまま、実用性を段階的に引き上げる。

| フェーズ | 到達目標 | 対象項目 | 今回の対象 |
|---|---|---|---|
| **短期（ST）** | **事故ゼロ・日常ストレスの解消**<br>既存の IPC・セッション構造を活かし、実害・バグ・UX 摩擦を解消する | ST-1 録音開始の事故防止<br>ST-2 終了時の末尾チャンク自動補完<br>ST-3 2トラック同期再生・倍速・行ハイライト<br>ST-4 ライブ自動スクロール制御・会話中メモ・文脈拡充<br>ST-5 再文字起こし複数ソース対応・重複マージ修正<br>ST-6 設定・モデル管理の日本語化とトーン統一 | **対象（実装する）** |
| **中期（MT）** | **競合水準の基礎体力**<br>認識精度の底上げと、蓄積データの検索・修正を可能にする | MT-1 通し音声（VAD 区切り）による高精度清書パス<br>MT-2 左ペインの全文検索（本文・メモ横断＋行ジャンプ）<br>MT-3 会話中のワンキー印付け＋常駐ミニウィンドウ<br>MT-4 外部音声ファイル（MP3/WAV/M4A）の D&D 取り込み<br>MT-5 発言テキストの軽量インライン修正 | 対象外（次フェーズ） |
| **長期（LT）** | **独自のキラー体験完成**<br>知識が蓄積される真の「AI 往復ノート」として完結させる | LT-1 G2：AI 応答の貼り戻し保存<br>LT-2 G3：ローカル LLM / 社内 API 直接接続<br>LT-3 GPU 推論対応（CUDA / DirectML 等）<br>LT-4 音声再生のカスタムプロトコル配信化 | 対象外（将来） |

---

## 2. 短期プラン詳細仕様（ST-1 〜 ST-6）

### ST-1：録音開始の事故防止（音源永続化・現在音源表示・開始失敗の可視化・ゴミセッション防止）

#### 解決する課題
1. `WorkspaceContext` の `sourceChoice` が起動ごとに `'microphone'` に戻るため、オンライン会議で PC 音声を録り逃す。
2. `● 新しい会話` ボタン上に現在の音源が表示されず、`▾` を開くまでどのモードか判別できない。
3. PC 音声共有キャンセル等で `startRecording` が失敗した際、`LiveConversationView` が開かないためエラーが画面のどこにも表示されず、さらに失敗前に作成された空の `recording` セッションがディスクに残る。
4. `both`（`separate`）選択時にデスクトップ音声のみ取得失敗しても、マイクトラック単独で録音が開始されてしまい、相手音声が録れていないことに気づきにくい。

#### 仕様
1. **音源・マイク選択の永続化（`WorkspaceContext.tsx`）**
   - `sourceChoice` を `localStorage` キー `'koeNote_sourceChoice'` で読み書きする（`'microphone' | 'desktop' | 'both'` 以外の不正値は `'microphone'` にフォールバック）。
   - `micDeviceId` を `localStorage` キー `'koeNote_micDeviceId'` で読み書きする（未設定・空文字は `null`）。
2. **開始ボタンへの現在音源表示（`TitleBar.tsx` / `ConversationPane.tsx`）**
   - 音源ラベル対応: `'microphone' → 'マイク'` / `'desktop' → 'PC 音声'` / `'both' → '両方'`（共通定数として切り出す）。
   - `TitleBar` の `[data-testid="new-conversation"]`（開始中でない時）と、`ConversationPane` 空状態の `[data-testid="new-conversation-empty"]` の文言を `● 新しい会話 · {音源ラベル}`（例: `● 新しい会話 · 両方`）にする。
   - 既存の `data-testid="new-conversation"` / `data-testid="new-conversation-menu"` / `data-testid="new-conversation-empty"` はそのまま維持する。
3. **全要求ソースの起動成功後にセッションを作成（`RecordingContext.tsx`）**
   - `startRecording` において、各パイプラインの `service.startWithConfig(pipeline.audioConfig)` を**先に実行**する。
   - **厳格化**: 1つでもパイプラインの開始に失敗した場合（特に `separate` で `microphone` 成功・`desktop` 失敗のケースを含む）、既に開始した他サービスも即座に `stop()` して例外を投げる（「両方」指定時の片肺録音を禁止する）。
   - 全パイプラインの `startWithConfig` が成功した後に `RecordingSession.start()` を実行する。これにより開始失敗時にゴミセッションが `sessions/` に残らないようにする。
   - ※ `startWithConfig` 直後に最初のチャンク（3秒後）が来る前に `RecordingSession.start()` は完了するが、万一 `appendChunk` が先に呼ばれた場合に備え、`RecordingSession` 未確定時はチャンクイベントを待つか、`RecordingSession.start()` を `startWithConfig` より前に呼ぶ場合は失敗時の `catch` で `sessionDelete(session.id)` により確実に削除する方式でもよい（いずれかデータ欠損・ゴミ残りのない方を選び、ユニットテストで検証すること）。
4. **開始失敗エラーの画面表示（`RecordingContext.tsx` / `ConversationPane.tsx` / `shell.css`）**
   - `RecordingContext` に直近の開始エラー状態 `startError: string | null` と `clearStartError: () => void` を公開する（次回 `startRecording` 開始時にクリア）。
   - `startRecording` の呼び出し元（`useStartConversation`）で未処理 Promise rejection にならないよう catch し、`startError` にユーザー向けメッセージを格納する。
   - `ConversationPane`（非録音時）の上部に `startError` がある場合はエラーバナー（`data-testid="start-error"`、閉じる `×` ボタン付き、色は `var(--recording)` 系）を表示する。

#### 対象ファイル
- `src/renderer/features/workspace/WorkspaceContext.tsx`
- `src/renderer/features/workspace/useStartConversation.ts`
- `src/renderer/app/components/TitleBar/TitleBar.tsx`
- `src/renderer/features/conversation/ConversationPane.tsx`
- `src/renderer/features/recording/RecordingContext.tsx`
- `src/renderer/app/styles/shell.css`
- テスト: `tests/unit/TitleBar.test.tsx`, `tests/unit/RecordingContext.test.tsx`, `tests/unit/ConversationPane.test.tsx`

---

### ST-2：録音終了時の「末尾欠落」自動補完（auto session-fill）

#### 解決する課題
- `AudioWorkletRecordingService.stop()` は最終端数チャンクの文字起こし送信を行わず、`stopRecording()` も処理中チャンクをキャンセルするため、録音終了直前の発言がライブ transcript から欠落する。
- また、文字起こしジョブ完了の監視が `ConversationMenu` ローカルに閉じているため、自動補完や別会話からの再選択時に表示が自動更新されない。

#### 仕様
1. **録音停止時の自動 `session-fill` 投入**
   - 録音終了（`stopRecording` 内の `finalize` 完了後、または `LiveConversationView.handleStop` 内）において、確定したセッションを `sessionLoad`（または `RecordingSession` の保持情報から参照）し、有効な各ソースの `live` transcript について `missingLiveChunkNumbers(presentChunkNumbers(source.audio.chunks), transcript.segments)` を計算する。
   - 欠けチャンクが1件以上ある各ソースに対し、録音時に使用していた `language` / `model` / `engine` で `enqueueSessionFill` を自動実行する（失敗時はログ記録のみとし、停止処理自体は妨げない）。
   - これにより StatusBar の既存キュー表示（`文字起こし中 1/N`）がそのまま機能する。
2. **セッション表示中のジョブ完了自動リロード（`useConversationData.ts`）**
   - `useConversationData` 内で `window.electronAPI.onTranscriptionJobUpdate` を購読する。
   - 現在選択中の `sessionId` に一致するジョブ（`job.target.type === 'session'` または `'session-fill'` で `job.target.sessionId === selection.sessionId`）が `'completed'` に遷移したとき、自動的に `reload()` を呼び出す（`WorkspaceContext.refreshConversations()` も連動させる）。
   - `ConversationMenu` 側の重複リロードが起きないよう整理しつつ、再文字起こし完了時の「新しい `transcriptId` への切替とトースト表示」は維持する。

#### 対象ファイル
- `src/renderer/features/recording/RecordingContext.tsx`（または `LiveConversationView.tsx`）
- `src/renderer/features/conversation/useConversationData.ts`
- `src/renderer/features/conversation/ConversationMenu.tsx`
- テスト: `tests/unit/ConversationPane.test.tsx`（停止後の fill 投入・完了時リロードのテスト追加）

---

### ST-3：2トラック同期再生 ＆ 振り返りプレイヤーの基本装備

#### 解決する課題
1. `separate`（両方）録音セッションで再生すると先頭1ソースしか鳴らず、片方の話者が無音になる。
2. 停止中に発言行をクリックしてもシークされるだけで再生が始まらない。
3. 印（重要・決定）が付いた行をクリックするとツールバー表示のみで再生シーク手段がない。
4. 再生中に本文のどの行が再生されているか分からず、倍速再生やキーボードショートカットもない。

#### 仕様
1. **複数ソース同期再生（`useAudioPlayback.ts` / `useConversationData.ts` / `src/shared/transcript.ts`）**
   - `src/shared/transcript.ts` に純粋関数 `audioSourceIdsForPlayback(shownTranscripts, sessionSources): string[]` を追加する:
     - 表示対象 `shownTranscripts` に含まれる `sourceId` のうち、対応する `sessionSources` にチャンクが1件以上あるものを重複なしで返す（順序は `sessionSources` 順）。
     - `shownTranscripts` が空の場合は、チャンクが1件以上ある有効な `sessionSources` の ID 一覧にフォールバックする。
   - `ConversationData` に `audioSourceIds: string[]` を持たせる（旧形式 `legacy` は `[]` = `sourceId` 指定なしで1ファイル読込）。
   - `useAudioPlayback(audioPath: string | null, sourceIds?: string[])` に拡張する:
     - `sourceIds` が複数（例: `['microphone', 'desktop']`）の場合、`loadAudioFile(audioPath, id)` を並列実行し、複数の `HTMLAudioElement` を保持する。
     - `loading: boolean` を新たに返し、音声読込中はヘッダーに控えめなスピナーまたは「読込中…」を出せるようにする。
     - `play` / `pause` / `seek` / `playbackRate` を全 `HTMLAudioElement` に対して同期適用する。
     - `duration` は全要素の最大長、`position` は最長要素（または再生中の主要素）の `currentTime` を採用し、全要素が `ended` になった時点で `playing = false` にする（短い方のトラックが先に終端に達しても長い方が終わるまで再生継続、シーク時は各要素の `duration` 内にクランプ）。
     - `playFrom(seconds: number): void`（指定秒へシークし、一時停止中ならそのまま再生開始）を公開する。
     - `rate: PlaybackRate`（`1 | 1.25 | 1.5 | 2`）と `cycleRate: () => void` を公開する。
2. **行クリック即再生 ＆ 印付き行からの再生導線**
   - `PostConversationView` で印なし行をクリックしたときは `playFrom(lines[index].start)` を呼ぶ（テキストドラッグ選択時は発火させない — `window.getSelection()?.isCollapsed === false` なら無視）。
   - `SelectionToolbar` に任意の `onPlayFrom?: () => void` prop を追加する。`PostConversationView` で印付き行をクリックしてツールバーが開いた場合（かつ `ready === true` の場合）、左端に `[▶ 再生]`（`data-testid="toolbar-play"`）を表示し、押下で該当行先頭から `playFrom` してツールバーを閉じる。
3. **現在再生行のハイライト（`ConversationBody.tsx` / `shell.css`）**
   - `ConversationBody` に `activeLineIndex?: number | null` prop を追加する。
   - `PostConversationView` で `playing || position > 0` のとき、`line.start <= position && position < line.end` を満たす行（複数ある場合は最後の行）を求め、該当 `.ln` に `.playing` クラスを付与する。
   - `.ln.playing` は生成りノート調を壊さない控えめな装飾（例: 左側に `2px solid var(--accent)` のインジケータとごく薄い背景 `rgba(29, 128, 112, .06)`）とする。
4. **倍速ボタン ＆ キーボード操作（`PostConversationView.tsx`）**
   - ヘッダーの `.play` 内に倍速ボタン（`data-testid="play-rate"`、表示 `1x` / `1.25x` / `1.5x` / `2x`、クリックで `cycleRate`）を追加する。
   - `PostConversationView` マウント中、`input` / `textarea` / `select` / `[contenteditable]` にフォーカスがない状態で:
     - `Space`: 再生/一時停止トグル（`e.preventDefault()`）
     - `ArrowLeft`: `Math.max(0, position - 5)` へシーク
     - `ArrowRight`: `Math.min(totalSec, position + 5)` へシーク

#### 対象ファイル
- `src/shared/transcript.ts`
- `src/renderer/features/conversation/useConversationData.ts`
- `src/renderer/features/conversation/useAudioPlayback.ts`
- `src/renderer/features/conversation/PostConversationView.tsx`
- `src/renderer/features/conversation/ConversationBody.tsx`
- `src/renderer/features/conversation/SelectionToolbar.tsx`
- `src/renderer/features/conversation/useSelectionToolbar.tsx`
- `src/renderer/app/styles/shell.css`
- テスト: `tests/unit/transcript.test.ts`, `tests/unit/ConversationPane.test.tsx`（複数ソース再生・倍速・行クリック即再生・印付き行再生のテスト追加）

---

### ST-4：会話中（Live）のスマート自動スクロール ＆ 会話中メモ・タイトル解放 ＆「案を出す」文脈拡充

#### 解決する課題
1. ライブ中に3秒ごとに行が追加されるたび無条件で最下部へスクロールされるため、過去行の読み返しやテキスト選択（「解説」「印」）が妨害される。
2. 会話中（`LiveConversationView`）にタイトル変更もメモ記入もできず、メモ欄も1行 `<input>` のため複数行書けない。
3. 「案を出す」が直近6行固定のため、3秒チャンクでは約18秒分しかプロンプトに入らず文脈が足りない。

#### 仕様
1. **スマート自動スクロール（`ConversationBody.tsx` / `shell.css`）**
   - `autoScroll` 有効時、内部で「下端追従中か（`pinnedToBottom`、初期値 `true`）」を管理する。
   - `.body` の `onScroll` で `scrollHeight - scrollTop - clientHeight <= 40` なら `true`、それより上なら `false` に更新する。
   - 新しい行が増えたとき、`pinnedToBottom === true` **かつ** `.body` 内に非空のテキスト選択（`!sel.isCollapsed`）が存在しない場合のみ `scrollTop = scrollHeight` を実行する。
   - `live && !pinnedToBottom` の間は、中央下部（`.livebar` の上あたり、重ならない位置）に控えめなピルボタン `↓ 最新へ`（`data-testid="jump-latest"`）を表示し、クリックで最下部へスクロールして `pinnedToBottom = true` に戻す。
2. **会話中からのタイトル・複数行メモ編集（`LiveConversationView.tsx` / `PostConversationView.tsx` / `ActiveConversationContext.tsx`）**
   - タイトルその場編集と「＋ メモ」展開 UI を小コンポーネント（例: `ConversationHeaderMeta` または `MemoField`）として共通化し、会話中（`LiveConversationView`）・会話後（`PostConversationView`）の両方で使えるようにする（`readOnly` 時は非表示）。
   - メモ入力欄は `<input>` から自動高さ調整付きの `<textarea rows={1}>`（`data-testid="memo-input"` は維持。`Enter` で改行、`Ctrl+Enter` / `Cmd+Enter` または `onBlur` で保存）に変更し、複数行の気づきを書けるようにする。
   - `ActiveConversationContext` でライブ中も当該 `sessionId` の `title` / `memo` を保持・`sessionUpdate` で永続化し、録音終了後に `PostConversationView` へ遷移した際もそのまま引き継がれるようにする（タイトル変更時は `refreshConversations()` も呼ぶ）。
   - `LiveConversationView` の `promptInput` にライブ中の編集済み `title` と `memo` を渡す。
3. **「案を出す」の文脈を時間ベースへ拡張（`src/shared/prompts.ts`）**
   - 定数を以下に改める:
     - `IDEAS_RECENT_SECONDS = 180`（最新発言の `start` から遡って3分間）
     - `IDEAS_MIN_LINES = 6`（3分内の発言が6行未満なら末尾から最大6行確保）
     - `IDEAS_MAX_LINES = 40`（細切れチャンク過多時の上限）
   - これにより、発言間隔が1分ずつのケースでは従来どおり直近6発言となり、3秒チャンクのライブ録音では直近約2〜3分（最大40チャンク）の十分な議論の文脈が含まれる。

#### 対象ファイル
- `src/renderer/features/conversation/ConversationBody.tsx`
- `src/renderer/features/conversation/LiveConversationView.tsx`
- `src/renderer/features/conversation/PostConversationView.tsx`
- `src/renderer/features/conversation/ActiveConversationContext.tsx`
- `src/shared/prompts.ts`
- `src/renderer/app/styles/shell.css`
- テスト: `tests/unit/prompts.test.ts`（3秒刻みチャンクで6行超・3分以内が含まれること、40行上限、既存の少数行挙動を検証）, `tests/unit/ConversationPane.test.tsx`（上スクロール中の自動追従停止＋「↓ 最新へ」ボタン、会話中メモ保存）

---

### ST-5：再文字起こしの複数ソース対応 ＆「すべて」表示の重複マージ修正

#### 解決する課題
1. 再文字起こしを実行すると `live-*` と `post-*` の両方が `loadedTranscripts` に入り、既定の「すべて（`activeTranscriptId === null`）」表示で同一ソースの発言が2重・3重に重複表示される。
2. `ConversationMenu` の再文字起こしが `sources[0]` 固定のため、`both`（マイク＋PC音声）セッションで片方しか再文字起こしされない。
3. 再文字起こしパネルで Kotoba-Whisper を選んだときにモデルを選択できない。

#### 仕様
1. **「すべて」表示時のソース別代表 transcript 選出（`src/shared/transcript.ts` / `useConversationData.ts`）**
   - `src/shared/transcript.ts` に純粋関数 `selectRepresentativeTranscripts(transcripts: TranscriptResult[]): TranscriptResult[]` を追加する:
     - `sourceId` ごとにグループ化し、各 `sourceId` につき1本だけ選ぶ。
     - 優先順位: `status === 'completed'` かつ `mode === 'post'` のうち配列末尾（最新） → なければ `mode === 'live'` の最新 → なければそのソースの最新。
   - `useConversationData` で `activeTranscriptId === null` のときは `selectRepresentativeTranscripts(transcripts)` を `shown` とする（個別 transcript を `⋯` メニューから明示選択したときは従来どおりその1本を表示）。
2. **再文字起こしパネルの音源選択・Kotobaモデル選択（`ConversationMenu.tsx`）**
   - 有効な `sources` が2件以上ある場合、「対象音源」セレクタ（`data-testid="retranscribe-source"`）を表示し、既定値 `'all'`（「すべて（マイク＋PC音声）」）と個別ソース（マイク / PC音声）を選べるようにする。
   - `'all'` で開始した場合は有効な全ソースに対して順に `enqueueSessionTranscription` を投入する。複数ソース投入時の完了後は `selectTranscript(null)`（「すべて」表示＝各ソースの新しい `post` が代表選出される状態）にする。単一ソース指定時は従来どおり生成された `transcriptId`（または `'all'` でも最新反映）を表示する。
   - `engine === TRANSCRIPTION_ENGINES.FASTER_WHISPER` のときも、`modelDownloadService.getInstalledModels()` から取得したインストール済みモデルを `[data-testid="model-select"]` で選択できるようにする（初期値は設定中の `settings.transcription.model` または先頭インストール済みモデル）。
   - **E2E 互換**: `[data-testid="engine-select"]`, `[data-testid="model-select"]`, `[data-testid="retranscribe-go"]` の testid と操作手順をそのまま維持する。

#### 対象ファイル
- `src/shared/transcript.ts`
- `src/renderer/features/conversation/useConversationData.ts`
- `src/renderer/features/conversation/ConversationMenu.tsx`
- テスト: `tests/unit/transcript.test.ts`（`selectRepresentativeTranscripts` の優先順位検証）, `tests/unit/ConversationPane.test.tsx`（live+post 共存時に重複しないこと、2ソース一括再文字起こし）

---

### ST-6：設定・モデル管理モーダルの日本語化・ノート調トーン統一

#### 解決する課題
- メイン画面は落ち着いた日本語・絵文字なしのノート UI だが、`SettingsModal` と `ModelManager` 系だけ絵文字見出し・英語ハードコード（`Model Management` / `Download Models` / `Manage Installed` / `Installed` / `Remove` 等）・ブラウザ標準 `window.confirm` が残っており、プロダクトの一貫性を損ねている。

#### 仕様
1. **絵文字の除去と日本語統一**
   - `SettingsModal.tsx`: 見出し・ヒント文から絵文字アイコンをすべて除去し、簡潔な日本語見出し（「KoeNote 設定」「録音設定」「文字起こし設定」「保存設定」）にする。既定マイク選択肢 `Microphone (Default)` → `既定のマイク`。
   - `ModelManager.tsx`: `Model Management` → `Kotoba-Whisper モデル`、`Download Models` → `ダウンロード`、`Manage Installed` → `インストール済み`。
   - `ModelDownloader.tsx`: 英語ラベル（`Loading available models...`, `Size:`, `License:`, `Version:`, `Installed`, `Download`, `Cancel`, `Remove`, `ETA:`）を自然な日本語（`モデル一覧を読み込み中…`, `サイズ:`, `ライセンス:`, `バージョン:`, `導入済み`, `ダウンロード`, `キャンセル`, `削除`, `残り:`）に統一する。
   - `ModelStatus.tsx`: `No Models Installed` 等・カード内メタ情報・ボタン（`Current` → `使用中`, `Active` → `選択中`, `Select` → `使用する`, `Remove` → `削除`）を日本語化する。
   - `SpeechCppModelManager.tsx`: `Installed` / `Download` / `Cancel` / `Remove` / `Size:` を同様に日本語化する。
2. **`window.confirm` の廃止（アプリ内インライン確認へ置換）**
   - `ModelStatus.tsx` / `ModelDownloader.tsx` / `SpeechCppModelManager.tsx` のモデル削除や、`SettingsModal.tsx` の「デフォルトに戻す」・ダウンロード中クローズ確認で使われている `window.confirm` を廃止し、各ボタン横またはフッター内のインライン確認 UI（「削除しますか？ [キャンセル] [削除]」等）に置き換える。

#### 対象ファイル
- `src/renderer/features/settings/SettingsModal.tsx`
- `src/renderer/features/settings/SettingsModal.css`
- `src/renderer/features/models/ModelManager.tsx`
- `src/renderer/features/models/ModelDownloader.tsx`
- `src/renderer/features/models/ModelStatus.tsx`
- `src/renderer/features/models/SpeechCppModelManager.tsx`
- テスト: 設定・モデル関連の既存テストがあれば日本語文言に合わせて更新し、全件通過を確認する。

---

## 2.5 中期プラン詳細仕様（MT）

### MT-1：通し音声による高精度清書パス（2026-12-14 設計決定）

#### 解決する課題
現行の清書（post transcription）は録音時の **3秒固定チャンクを1本ずつ個別に `transcribe_file` へ流し**、`audioOffsetSeconds` でタイムスタンプを手計算合成している。文がチャンク境界でぶった切られるため境界での欠落・重複・誤認が起き、Whisper 本来の30秒文脈（サーバー側 `chunk_length: 30`・`condition_on_previous_text`）が全く活きない。

#### 方針（ユーザー承認済み 2026-12-14）
1. **実装順は独立ステップ**：① MT-1 ポスト清書基盤（完了）→ ② 録音時の無音切りチャンク分割（次・後述）→ ③ MT-1 第2段 VAD 区切り or チャンク時間の設定化 → ④ 話者分離（要エンジン調査）。互いに独立だが、以下の設計上の約束を守ること。（2026-12-14 更新: ユーザー判断で無音切りを VAD 区切りより先に行う。無音切りが入ればチャンク境界＝無音位置が manifest に記録され、post 側の VAD 区切りは「ブロック境界をチャンク境界に吸着」するだけでほぼ実現できるシナジーがある）
2. **ステージ型パイプライン**：`デコード/結合 → 分割 → 認識 → マージ` を明示的なステージに分ける。将来の話者分離は「連続音声を入力とする並列ステージ」として差し込める構造にする。
3. **タイムスタンプは音声上の実値を正確に保つ**（話者ターンとの突き合わせに必須）。
4. **録音は常に連続で保存する**（将来の無音切りチャンクでも無音を捨てない。捨てると結合時にギャップ補正が複雑化する）。
5. **2段構え**：まず C案（結合＋固定長ブロック分割）で文脈効果を取り、VAD 区切り（A案: サーバー側 Silero / B案: Node 自前）は別ステップで積む。

#### MT-1 第1段（C案）の設計
- **結合**：`main` 側で source のチャンクを mpg123-decoder（既存 `audioConvert.ts` と同じデコーダ）で PCM デコードし、モノラル16kHz Float32 に統一して連結。**チャンク欠落（`audioOffsetSeconds` のギャップ）は無音で補填**してタイムスタンプのずれを防ぐ。
- **分割**：連続 PCM を **30秒固定ブロック**（`POST_BLOCK_SECONDS`）に切り、各ブロックを一時 WAV として書き出す。30秒は faster-whisper の内部窓と同じ長さで、内部再窓化のエッジ効果がなく、かつ現行の120秒タイムアウトを large 系モデルでも超えにくい（60秒案から変更・2026-12-14 実装時判断）。
- **認識**：ブロックごとに `transcribe_file` を逐次実行。セグメントにはブロック先頭オフセットを加算（実値維持）。
- **マージ／保存**：ブロック完了ごとに transcript へ追記・保存（現行の部分保存と同等の堅牢性）。失敗時は部分結果を `failed` ステータスで残す（従来どおり）。
- **対象外**：`session-fill`（欠けチャンク補完）は個別チャンク狙いなので従来どおり。`file` 対象は既に丸ごと認識。speech.cpp エンジン経路は本ステップでは変更しない（通し WAV を渡す点では恩恵を受ける）。
- **メモリ**：16kHz mono Float32 で約 64KB/秒（10分で約38MB）。長時間セッションのメモリ上限は将来課題とする（int16 化やブロックストリーミングで改善可能）。

---

### 録音時の無音切りチャンク分割（2026-12-14 設計決定）

#### 解決する課題
現行の録音チャンクは固定3秒（バイト閾値）で切られるため、発話の途中・単語の途中でチャンクが切れ、**ライブ認識**でチャンク境界の欠落・誤認が起きる。また発話終了後も最大3秒待たないとチャンクが閉じないため、ライブ文字起こしの遅延が大きい。

#### 目的と位置づけ
- 録音中・リアルタイムに「無音を検出したらチャンクを閉じる」可変長チャンク化。**ライブ系の改造**であり、MT-1（post・バッチ処理）とは別実装・独立に進められる。
- 副産物: 発話終了ですぐチャンクが閉じるためライブ認識の遅延も改善する。
- シナジー: チャンク境界＝無音位置が `audioOffsetSeconds` として manifest に残るため、post 側のブロック分割（MT-1 第2段）は「ブロック境界を最寄りのチャンク境界に吸着」するだけで VAD なしに無音位置切りをほぼ実現できる。

#### 自作エネルギー検出で行く理由（ライブラリ不採用）
Silero / WebRTC VAD は「音声か非音声か」の**分類**問題（咳・キーボード・息遣いとの区別）を解くもので、チャンク切断に必要なのは「**静かな瞬間はどこか**」だけ。誤判定コストが非対称に低いため、分類器精度は不要:

| 誤判定 | 影響 |
|---|---|
| 短いポーズで切る（誤検出） | チャンクが少し短くなるだけ。認識は無傷 |
| 無音を見逃す（未検出） | 最長キャップで切れる = 現行の固定長と同じ（**最悪ケースが現状維持**） |

さらに実装条件が揃っている:
- PCM は既にメインスレッドの `processPcmData(Float32Array)` に流れている（Worklet 改造不要・RMS 計算を足すだけ）
- マイク入力は `echoCancellation/noiseSuppression/autoGainControl` すべて `false` の生音声。**autoGainControl が無効**なので「無音時にノイズが増幅される」エネルギー検出の最大の敵が最初からいない

ライブラリ（WebRTC VAD wasm / Silero ONNX）はオーバースペックかつ依存増のため不採用。ただし**検出器を差し替えられる構造**にしておき、実地でノイズ耐性に問題が出た場合に WebRTC VAD へ載せ替えられるようにする。

#### 設計
1. **`shared/silenceDetect.ts`（純粋ロジック・新規）**：ノイズフロア適応型の無音検出状態機械
   - 入力: PCM フレームごとの RMS エネルギー
   - ノイズフロア推定: エネルギーの走行最小値（or 下位パーセンタイル）を指数移動平均で追跡（静かな環境では閾値が自動で低く、うるさい環境では高くなる）
   - 無音判定: `RMS < ノイズフロア × 2〜3倍` が **約400ms** 継続
   - ※ ×2〜3倍・400ms は初期値。実機で感触を見て調整する（設定項目にはせず固定値で入れる）
2. **`AudioWorkletRecordingService` 改修**：`processPcmData` で RMS を計算して状態機械に入力し、切断判定。切断ルール:
   - **最短3秒**（ライブ認識の粒度を維持。これ未満では切らない）
   - **最長10秒**（レイテンシ上限。無音がなくても強制切断）
   - 無音 400ms 継続かつ最短経過で切断
   - 切断位置に含まれる無音の尻尾（検出までの約400ms）はチャンク末尾に残るが、無音なので認識上の害はない
3. **録音は常に連続保存**（MT-1 の約束どおり。無音を捨てるのではなく、切り位置に使うだけ）

#### テスト方針
- `silenceDetect` は合成波形（正弦波＋無音区間＋ノイズフロア変動）で閾値追従・無音継続判定・最短/最長ルールをユニットテスト
- サービス側は既存のモック構成で「無音区間を含む PCM を流すと可変長でチャンクが切れる」ことを検証

---

## 3. 設計原則・必須ルール（全ステップ共通）

1. **コンセプト厳守**
   - 使い方の説明文・オンボーディング・「次は〇〇してください」の案内は一切追加しない。
   - 絵文字アイコンは UI・コード内文言ともに使用しない（`●` `▾` `⋯` `▶` `⏸` `⚙` `✕` `✓` `↓` 等のシンプルなテキスト記号のみ可）。
   - `window.alert` / `window.confirm` / `window.prompt` は使用しない。
2. **アーキテクチャ・コード規約（`CLAUDE.md` 準拠）**
   - `contextIsolation: true` 維持、レンダラーからの Node.js 直接呼び出し禁止。
   - `any` 型禁止、スペース2インデント、シングルクォート、日本語コメント。
   - 巨大コンポーネント禁止（1ファイル目安 200〜250行以内。肥大化する場合はカスタム Hook または子コンポーネントへ分離する）。
   - 純粋ロジック（代表 transcript 選出、再生ソース選出、プロンプト時間窓切り出し等）は `src/shared/` に純粋関数として切り出し、必ずユニットテストを書く。
   - 外部 UI ライブラリは追加しない。色・余白・角丸は `global.css` の CSS 変数（`--surface-*`, `--text-*`, `--accent`, `--recording` 等）を使う。

---

## 4. ステップと進捗

各ステップ完了時に: `npm run test:unit` 通過 → `npm run build` 通過 → 本表の進捗と §6 作業ログを更新 → コミット。最後に ST-7 で実機 KamoX E2E を通す。

| # | 内容 | 完了条件 | 進捗 |
|---|---|---|---|
| ST-1 | 録音開始の事故防止（音源記憶・ボタン表示・片肺防止・開始エラー表示） | ユニットテスト追加・通過、ビルド通過 | 完了（541 pass） |
| ST-2 | 録音終了時の末尾チャンク自動補完＋ジョブ完了自動リロード | ユニットテスト追加・通過、ビルド通過 | 完了（544 pass） |
| ST-3 | 2トラック同期再生・行クリック即再生・印行再生・現在行ハイライト・倍速・ショートカット | ユニットテスト追加・通過、ビルド通過 | 完了（551 pass） |
| ST-4 | ライブ中のスマート自動スクロール・会話中タイトル/複数行メモ・「案を出す」時間窓化 | ユニットテスト追加・通過、ビルド通過 | 完了（558 pass） |
| ST-5 | 「すべて」表示の代表 transcript 選出（重複解消）＋複数ソース再文字起こし・モデル選択 | ユニットテスト追加・通過、ビルド通過 | 完了（566 pass） |
| ST-6 | 設定・モデル管理 UI の日本語化・絵文字除去・`window.confirm` 廃止 | 既存＋新規テスト全通過、ビルド通過 | 完了（575 pass） |
| ST-7 | 統合検証（`npm test`・`npm run build`・`npm run e2e`・ドキュメント更新） | 全テスト通過、KamoX E2E 全件 pass | 完了（unit 575 pass / e2e 39 pass） |

---

## 5. 今回の対象外（スコープ外）

以下は中期（MT）・長期（LT）の計画項目であり、今回の短期実装では**手を付けない**:
- 通し音声結合＋VAD による後処理アルゴリズム変更（MT-1）
- 左ペインの本文全文検索（MT-2）
- 常駐ミニウィンドウ・グローバルホットキー（MT-3）
- 外部音声ファイルのドラッグ＆ドロップ取り込み（MT-4）
- 発言テキストのインライン編集（MT-5）
- AI 応答の貼り戻し保存（LT-1 / G2）、ローカル LLM・クラウド API 接続（LT-2 / G3）
- GPU 推論対応（LT-3）、カスタムプロトコル音声ストリーミング（LT-4）

---

## 6. 作業ログ

- 2026-11-23 計画作成（短期 ST-1〜ST-6 の詳細仕様・中期/長期ロードマップを策定）
- 2026-11-23 ST-1 完了: `sourceChoice`/`micDeviceId` を localStorage 永続化（`koeNote_sourceChoice`/`koeNote_micDeviceId`、不正値はマイクへフォールバック）。`SOURCE_LABELS` を WorkspaceContext に切り出し、開始ボタン2箇所を「● 新しい会話 · {音源}」に。`startRecording` を全パイプラインの `startWithConfig` 先行・1件失敗で全停止＋例外に厳格化し、セッション作成を全成功後へ移動（ゴミセッション防止）。`startError`/`clearStartError` を追加し `ConversationPane` に `data-testid="start-error"` バナー表示、`useStartConversation` は rejection を握り潰さず catch。テスト: RecordingContext +3・TitleBar +3・ConversationPane +2（`npm run test:unit` 541 pass / build OK）
- 2026-11-23 ST-2 完了: `stopRecording` の finalize 後に確定セッションを `sessionLoad` し、各 live transcript の欠けチャンク（`missingLiveChunkNumbers`）を録音時の言語/モデル/エンジンで `enqueueSessionFill` 自動投入（失敗はログのみ）。`useConversationData` が `onTranscriptionJobUpdate` を購読し、表示中セッションの `session`/`session-fill` ジョブ完了で自動 `reload()`＋`refreshConversations()`。transcript 選択リセットを selection 変更時のみに分離（reload での選択喪失を防止）。ConversationMenu の重複リロード呼び出しを整理（切替・トーストは維持）。テスト: RecordingContext +2（fill 投入・欠けなし非投入）・ConversationPane +1（完了自動リロード・他セッション/running 無視）（`npm run test:unit` 544 pass / build OK）
- 2026-11-23 ST-3 完了: `audioSourceIdsForPlayback`（`shared/transcript.ts`）で再生対象ソースを選出（表示中 transcript のソース ∩ 音声チャンク有・enabled、空表示は全音声ソースにフォールバック）。`useAudioPlayback` を `Track[]` に拡張し separate 録音を2トラック同期再生（play/pause/seek/rate を全要素に適用・duration は最大値・全終了まで再生扱い）。`playFrom`（即再生）・`cycleRate`（1→1.25→1.5→2x）・`usePlaybackShortcuts`（Space/←/→ ±5秒、入力欄フォーカス中は無効）を追加。`ConversationData.audioSourceIds` を新設（旧形式は空＝従来単一読込）。行クリックを `seek`→`playFrom` に変更（選択中のクリックは除外）。`useSelectionToolbar`/`SelectionToolbar` に `toolbar-play`（▶ 再生）追加し印先頭から再生。`ConversationBody.activeLineIndex` で `.playing` ハイライト（accent 左線＋淡背景）。読込中は `audio-loading`「読込中…」表示。テスト: transcript +5（ソース選出）・ConversationPane +2（2トラック読込・行クリック即再生・ハイライト・倍速・ショートカット／印行ツールバー再生）（`npm run test:unit` 551 pass / tsc clean / build OK）
- 2026-11-23 ST-4 完了: `ConversationBody` にスマート自動スクロール（下端40px以内のみ追従・本文選択中は抑制・`live && !pinned` で `jump-latest`「↓ 最新へ」ピル表示）。タイトル/メモを `ConversationHeaderMeta`（`TitleField`/`MemoField`）に共通化し Live/Post 両ビューで使用。メモは自動高さ textarea（Enter=改行、Ctrl+Enter/blur=保存、`memo-input` testid 維持）。`useSessionMeta` 新設でライブ中も meta.title/memo を `sessionUpdate` マージ永続化（`useSessionMarks` と同型、undefined キーは送らない）。タイトル変更時は `refreshConversations()`。`prompts.ts` の「案を出す」を時間窓化（`IDEAS_RECENT_SECONDS=180`/`MIN_LINES=6`/`MAX_LINES=40`、`recentLinesForIdeas` 新設、窓内<6行は末尾6行フォールバック）。Live の `promptInput` に編集済み title/memo を反映。テスト: prompts +5（時間窓・最小確保・40上限・少数行・buildIdeasPrompt）・ConversationPane +2（追従停止/復帰・ライブタイトル/複数行メモ保存）（`npm run test:unit` 558 pass / tsc clean / build OK）
- 2026-11-23 ST-5 完了: `selectRepresentativeTranscripts`（`shared/transcript.ts`）で「すべて」表示時に sourceId ごとの代表1本を選出（completed post 最新 → live 最新 → 末尾）。`useConversationData` の `shown` に適用し live+post の二重表示を解消。`ConversationMenu` の再文字起こしを複数ソース対応（有効ソース≥2 で `retranscribe-source` セレクタ、既定 `'all'` は全ソースへ順次投入、完了時 `selectTranscript(null)`、単一は transcriptId 表示）。faster-whisper でも `model-select` を表示しインストール済みモデル（`modelDownloadService.getInstalledModels()`＋設定中モデルを選択肢に補完）を選択可能に。モデル state を `speechCppModel`/`fwModel` に分離。`engine-select`/`model-select`/`retranscribe-go` testid 維持。テスト: transcript +6（優先順位・ソース別・空）・ConversationPane +2（二重表示解消・2ソース投入）（`npm run test:unit` 566 pass / tsc clean / build OK）
- 2026-11-23 ST-6 完了: SettingsModal の見出しから絵文字除去（`KoeNote 設定`/`録音設定`/`文字起こし設定`/`保存設定`）、`Microphone (Default)`→`既定のマイク`、ヒント文の絵文字除去。ModelManager を `Kotoba-Whisper モデル`＋`ダウンロード`/`インストール済み` タブに。ModelDownloader/ModelStatus/SpeechCppModelManager の英語ラベルを日本語統一（`サイズ:`/`ライセンス:`/`バージョン:`/`導入済み`/`ダウンロード`/`キャンセル`/`削除`/`残り:`、`使用中`/`選択中`/`使用する`、`更新:`、`モデルのダウンロード`、空状態・読込中も日本語化）。`window.confirm` を全廃止しインライン確認に置換 — モデル削除3箇所は各行内の「削除しますか？ [キャンセル] [削除]」（`.remove-confirm`）、SettingsModal はフッター内確認バー（`settings-confirm` testid、`pendingConfirm` state で 'close'/'reset' を管理）。テスト: modelsUi +9（日本語ラベル・空状態・削除確認キャンセル/確定・設定リセット確認・ダウンロード中閉じる確認・window.confirm 未呼出し）（`npm run test:unit` 575 pass / build OK）
- 2026-11-23 ST-7 完了: 統合検証を実施。`npm test` 42ファイル 575 pass / 8 skip（ttsAccuracy はサーバー未稼働時の既定スキップ）/ 0 fail。`npm run build` 3ターゲット全成功（既知の警告のみ: @eshaz/web-worker 動的依存・ws の bufferutil/utf-8-validate・renderer バンドルサイズ）。`npm run e2e` 39 pass / 0 fail（speech.cpp post 検証2件は KAMOX_E2E_SPEECHCPP=0 でスキップ、セッション音声書き出しは KOENOTE_E2E_SAVE_DIR 未設定で WARN スキップ）。短期プラン ST-1〜ST-7 全ステップ完了。
- 2026-11-23 MT-2 完了: 左ペイン全文検索（本文・メモ横断＋行ジャンプ）。`shared/conversationSearch.ts` 新設（`ConversationSearchHit`/`ConversationSearchResult`/`ConversationFocus`、`makeSnippet`/`findSegmentHits`/`findHitLineIndex`）。`main/services/sessionSearch.ts` が `sessions/<id>/` の session.json（title/memo）＋ transcripts（本文）と旧形式 *.trans.txt を走査し、新 IPC `sessions:search`（preload `searchConversations`、types/mocks 貫通・MockElectronAPI はインメモリ検索実装）で返す。`useConversationList` が 250ms デバウンスで検索しタイトル一致と合成、`ConversationList` は本文/メモヒットを最大2件 `.sess-snippet`（`search-snippet` testid）で表示（メモは「メモ: 」接頭辞）。本文ヒットのクリックは `WorkspaceContext.pendingFocus`（`focusConversation`/`clearFocus`、`select` はフォーカスをクリア）に `{kind,key,transcriptId,start}` を積み、`PostConversationView` が消費: 対象セッション読込後にヒット元 transcript へ切替 → `findHitLineIndex` で最近接行 → 中央スクロール＋2秒 `.search-hit` ハイライト。プレースホルダーを「タイトル・本文・メモで検索」に更新。テスト: conversationSearch +9・sessionSearch +5（tmp dir 実走査・壊れた session.json 許容）・ConversationList +4（スニペット表示・フォーカスセット・メモ接頭辞・タイトルのみ非表示）（`npm run test:unit` 606 pass / tsc clean / build OK）
- 2026-11-23 MT-4 完了: 外部音声ファイルの D&D 取り込み。`SessionSourceKind` に `'imported'` 追加、`SOURCE_KIND_LABELS`（shared/conversation.ts）で kind→ラベル共通化し ConversationMenu 3箇所を差替（imported→「ファイル」）。新フック `useAudioImport`（features/library）がドロップされた File を `AudioContext.decodeAudioData` でデコード（mp3/wav/m4a/aac/ogg/flac 等 Chromium 対応形式を統一対応・`File.arrayBuffer` 無い環境は FileReader フォールバック）→ 全ch 平均モノラル化 → `float32ToWav16` で WAV 化 → 既存 IPC 直列で sessionCreate（sourceId='imported'・title=ファイル名・createdAt=lastModified）→ sessionAppendChunk（chunk_000.wav）→ sessionUpdate(completed) → `enqueueSessionTranscription`（設定の engine/model/language）→ refreshConversations（ST-2 の jobUpdate 自動リロードで本文表示）。非対応拡張子・デコード失敗は `.import-status` エラー表示、取り込み中は進捗メッセージ。`ConversationList` の `.list` に dragOver/drop ハンドラと `.drop-hint` オーバーレイ。テスト: ConversationList +3（IPC 直列検証・非対応ファイル・ドロップヒント）（`npm run test:unit` 609 pass / tsc clean / build OK）
- 2026-11-23 MT-5 完了: 発言テキストの軽量インライン修正。`ConversationLine` に `transcriptId`/`segmentIndex` を追加し `mergeConversation` が行→segment 逆引き情報を採番（旧形式行は undefined で編集対象外）。会話後行の**ダブルクリックで textarea（`.ln-edit`/`line-edit`）に切替** — Enter/blur 確定・Escape 取消・編集中の click/dblclick は stopPropagation で再生・選択ツールバーと競合回避（`handleLineClick` も `event.detail>1` で再生しない）。確定時は対象 transcript の該当 segment.text を差替し `edited: true` を付与 → `useConversationData.updateTranscript` → `sessionSaveTranscript` で `transcripts/<id>.json` 永続化 → `loadedSession.transcripts` 置換で即時反映＋「発言を修正しました」トースト。`ActiveConversationContext.updateTranscript` で post のみ公開（ライブ中は未公開）。行 title は「クリックで再生・ダブルクリックで編集」。テスト: ConversationPane +3（Enter 確定で差替+edited+再描画、すべて表示でも対象 transcript にだけ書き戻し、Escape 取消で非永続化）（`npm run test:unit` 612 pass / tsc clean / build OK）
- 2026-11-24 MT-3 部分完了: 会話中のワンキー印付け（常駐ミニウィンドウは UX 検討のためペンディング）。`LiveConversationView` の `.recinfo` に [重要][決定] の `.mkbtn` を追加（`quickmark-important`/`quickmark-decision`、readOnly 時は非表示）。押下で `handleQuickMark` が `addMark` — 直近行があればその行範囲、無ければ現在−5秒〜現在の時間窓（`recordingData.startTime` 基準・文字起こし遅延に強い）。`M`/`D` キーショートカット付き（INPUT/TEXTAREA/contentEditable フォーカス中は無効ガード）。確定時は「◯◯の印を付けました」トースト＋既存 `sessionUpdate({meta:{marks}})` で永続化・右ペイン記録に即反映。テスト: ConversationPane +3（ボタン→行範囲の印、D キー＋入力欄ガード、行なし時の5秒時間窓）（`npm run test:unit` 615 pass / tsc clean / build OK）
- 2026-12-14 MT-1 第1段（C案）完了: 通し音声清書パス。`shared/audioBlocks.ts`（純粋関数）: `assembleContinuousPcm`（チャンクを audioOffsetSeconds 実位置に配置・ギャップ無音補填・duration 超過のパディング切り詰め・重なり後勝ち）と `splitIntoBlocks`（`POST_BLOCK_SECONDS=30` に固定分割。30秒 = faster-whisper 内部窓と同じで再窓化のエッジ効果なし・120秒タイムアウト現行維持が効くため承認時の60秒案から変更）。`main/services/audioContinuous.ts`（新規）: `loadContinuousAudio` が mp3（mpg123-decoder、audioConvert から `mp3ToPcm16k` として抽出）/wav（自前 PCM16 パーサ `wavToPcm16k`）を 16kHz モノラルに統一デコードして連続復元、壊れたチャンクは無音扱いで全体を落とさない。`postTranscription.ts` session 経路を書き換え: 連続 PCM → ブロック分割 → ブロックごとに一時 WAV（os.tmpdir に mkdtemp・finally で削除）を `transcribe_file` → セグメントにブロック先頭オフセット加算 → ブロックごとに部分保存。session-fill・file 経路は無変更。engine 振り分け（faster-whisper/speech.cpp）は TranscribeFileFn の面が同じなので無改造で通し音声の恩恵を受ける。テスト: audioBlocks +9・audioContinuous +7（実物 lamejs/mpg123 往復・ギャップ無音・wav・壊れチャンク）・postTranscription 書き換え（ブロック offset・1ブロック・部分保存・採番維持）（`npm run test:unit` 640 pass / tsc clean / build OK）
