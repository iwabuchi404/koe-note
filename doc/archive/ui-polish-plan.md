# UI 一貫性・細部改善プラン（UI Polish: UP-1〜UP-6）

## 1. 背景と目的

UI-1〜UI-5 で 3 ペイン＋生成りノート調のデザインと 2 ペイン設定モーダルは形になったが、実機画面・コード精査の結果、以下の**構造的な操作不統一**と**表層の細かな違和感**が残っていた。

1. **確定モデルの不統一（最大レバレッジ）**
   - 設定モーダルで「一般」タブは `OK` ボタン確定、「モデル」タブは即時反映になっており、一般タブで変更したあとモデルタブを開いて「閉じる」（内部的に `handleCancel`）を押すと**無警告で変更が消失**する。また `OK` 押下後に `1000ms` 待機してから閉じる挙動がもっさりしている。
2. **インライン編集の確定ルール不統一 ＆ 実バグ**
   - タイトル編集・左一覧リネーム・発言インライン編集の 3 箇所すべてに `e.nativeEvent.isComposing` 判定が無く、**日本語 IME の変換確定 `Enter` で入力途中の編集が確定終了**してしまう。
   - `PostConversationView`（内部の `TitleField` / `MemoField`）に会話識別子の `key` が無いため、会話を切り替えても前の会話のメモ内容や編集状態が残留する。空メモを開いた後に未入力でフォーカスを外しても閉じない。
3. **未選択時のレイアウト重複・導線分かりにくさ**
   - 会話未選択・録音前でも右「記録」ペインが常時 270px 占有し、空表示＋無効な「まとめる」ボタンだけが出る。
   - 中央の「新しい会話」ボタンとタイトルバー右上の「新しい会話」ボタンが二重表示されている。一方で音源・マイク選択はタイトルバーの小さな `▾` に隠れ、Windows の `enumerateDevices()` が返す `default` / `communications` により「既定のマイク」が重複表示される。
4. **表層の視認性・発見性・仕上げ**
   - ステータスバーのモデル名・モデル設定のメタ情報・設定ヒントが `--text-faint`（コントラスト比 ~1.9:1）で読みづらい。
   - 本文全行への `title` 連発、左一覧の空状態不在・hover 色割れ・`⋯` 常時表示、モデル詳細の 2 段セグメント重複とダウンロード進捗の横詰まり、タイトルバー右端 12px 余白、3 ペイン上端パディングのズレなど。

本プランは **UP-1〜UP-6** の 6 ステップで、操作の一貫性（確定モデル・インライン編集・未選択時導線）から視覚仕上げまでを一貫して改善する。

---

## 2. 設計方針（確定事項）

- **設定モーダルの確定モデル（案 A）**: 一般タブ・モデルタブを問わず**全項目を即時反映・即永続化**へ統一する。フッターの `OK / キャンセル` と `1000ms` 遅延クローズを廃止し、全タブ共通で「閉じる」（一般タブ左に「デフォルトに戻す」）へ一本化する。
- **会話未選択時のレイアウト（案 A）**: `!selection && !isRecording` のときは**右「記録」ペインを非表示（2 ペイン構成）**にし、タイトルバー側の重複ボタンも隠す。代わりに中央の空状態に**ミニ開始エリア**（音源 3 択・マイク選択・開始ボタン・音声ファイル D&D 案内）を配置する。
- **既存スタイルの尊重**: 生成りノート調（`global.css` のデザイントークン、罫線過多にしない面の差）と Electron セキュリティ制約（`contextIsolation: true` / `nodeIntegration: false`）を維持する。
- **E2E・テスト契約の維持**:
  - `TitleBar` の `.srcmenu-item` の先頭 3 件は引き続き音源（マイク / PC 音声 / 両方）とし、見出しには別クラス（`.srcmenu-label`）を使う。
  - 中央開始ボタンは `data-testid="new-conversation-empty"` を維持し、`scripts/kamox-e2e.mjs` も未選択時（中央開始エリア）・選択時（タイトルバー）の両方で動くよう追従する。

---

## 3. ステップ詳細（UP-1〜UP-6）

### UP-1: 設定モーダルの「即時反映」一本化 ＆ 既定マイク重複解消

#### 新規作成
- `src/renderer/shared/utils/audioDevices.ts`
  - `filterSelectableAudioInputs(devices: MediaDeviceInfo[]): MediaDeviceInfo[]`
  - `device.kind === 'audioinput'` かつ `device.deviceId !== 'default' && device.deviceId !== 'communications'` のみ返す純粋関数（Windows の「既定 - ...」「通信 - ...」とアプリ側の「既定のマイク」の二重表示を 3 箇所共通で解消）。

#### 変更ファイル
- `src/renderer/features/settings/SettingsModal.tsx`
- `src/renderer/features/settings/GeneralSettingsTab.tsx`
- `src/renderer/features/settings/SettingsModal.css`

#### 仕様
1. **一般タブの即時反映**:
   - マイク変更 → 即座に `updateRecordingSettings(next)` を呼ぶ（`SettingsContext` が自動で `localStorage` 永続化）。
   - 言語変更 → 即座に `updateTranscriptionSettings({ language })` を呼ぶ。
   - 作業フォルダ選択 → `selectFolder()` でパスが返ったら即座に `loadSettings()` → `saveSettings({ ...appSettings, saveFolder: result })` を実行し、`saveFolder` state を更新。保存失敗時は `validationErrors` に表示。
   - 変更保存直後にフッター等へ控えめな「保存しました」インジケータを短時間（約 1.5 秒、自動消去、モーダルは閉じない）表示し、即時反映された安心感を与える。タイマーはアンマウント時に `clearTimeout`。
   - 不要になる `localRecordingSettings` / `localLanguage` / `isSaving` / `handleSave` / `validateSettings` / `1000ms` 閉じ待ち `setTimeout` を撤去。
2. **フッターと閉じる操作の統一**:
   - 全タブ共通で右端に **「閉じる」** ボタン（`className="sm-btn sm-btn-primary"`、`onClick={handleCancel}`）。
   - 一般タブのみ左端に **「デフォルトに戻す」** ボタン（インライン確認 `pendingConfirm === 'reset'` を維持）。
   - 背景オーバーレイ `.sm-overlay` の `onClick={(e) => { if (e.target === e.currentTarget) handleCancel() }}` で外側クリックでも閉じられるようにする（DL 中確認 `pendingConfirm === 'close'` はそのまま機能する）。
   - `doReset()` は `resetToDefaults()` のみ呼べば `SettingsContext` のライブ値が即座に `GeneralSettingsTab` へ反映される（`saveFolder` はアプリ設定側のまま維持）。
3. **マイク重複解消**:
   - `GeneralSettingsTab` の `loadDevices()` で `filterSelectableAudioInputs(devices)` を使用し、先頭の `<option value="default">既定のマイク</option>` と重複しないようにする。
   - 保存済み `recordingSettings.microphone.deviceId` が `'default'` 以外で、かつ現在接続中デバイス一覧に存在しない場合でも選択肢が壊れないようフォールバック `<option>` を残す。

---

### UP-2: インライン編集の確定ルール統一 ＆ 残留バグ修正

#### 変更ファイル
- `src/renderer/features/conversation/ConversationHeaderMeta.tsx`
- `src/renderer/features/conversation/ConversationBody.tsx`
- `src/renderer/features/conversation/PostConversationView.tsx`
- `src/renderer/features/library/ConversationList.tsx`

#### 仕様
1. **日本語 IME 対策（`isComposing` ガード）**:
   - `TitleField`（`ConversationHeaderMeta.tsx`）の `onKeyDown`: `if (e.nativeEvent.isComposing) return` を先頭に追加。
   - `ConversationList` のリネーム入力（`.rename-input`）の `onKeyDown`: `if (e.nativeEvent.isComposing) return` を先頭に追加。
   - `ConversationBody` の発言編集（`.ln-edit`）の `onKeyDown`: `if (e.nativeEvent.isComposing) return` を先頭に追加。
2. **発言編集の `Enter` 挙動整理**:
   - `ConversationBody` の `.ln-edit` で `e.key === 'Enter'` のとき `e.preventDefault()` を呼んでから `onLineEditCommit` を実行（改行文字混入を防ぐ）。`Shift+Enter` は改行として素通ししないか、1 セグメント＝1 行として `Enter` のみ確定・`Escape` キャンセルで明快に統一する（`!e.shiftKey` でなくても既存テスト通り `Enter` で確定）。
3. **会話切替時の状態残留バグ修正**:
   - `PostConversationView.tsx`:
     - 会話識別キー `const conversationKey = data.session?.id ?? data.audioPath ?? data.displayTitle` を算出し、`<TitleField key={`title-${conversationKey}`} ... />` と `<MemoField key={`memo-${conversationKey}`} ... />` に `key` を付与。
     - `useEffect(() => { setEditingIndex(null) }, [conversationKey])` で会話切替時に発言編集状態もリセット。
4. **空メモの自動クローズ ＆ `Escape` 対応**:
   - `MemoField`（`ConversationHeaderMeta.tsx`）:
     - `onBlur` で `const trimmed = e.target.value.trim(); onCommit(e.target.value); if (!trimmed) setOpen(false)` とし、空のままフォーカスを外したら「＋ メモ」ボタンへ戻す。
     - `onKeyDown` で `Escape` が押されたら `e.currentTarget.blur()` して編集終了（`Ctrl+Enter` / `Cmd+Enter` でも確定＋`blur()`）。

---

### UP-3: 未選択時の 2 ペイン化 ＆「新しい会話」導線の整理

#### 変更ファイル
- `src/renderer/app/components/MainLayout/MainLayout.tsx`
- `src/renderer/app/components/TitleBar/TitleBar.tsx`
- `src/renderer/features/conversation/ConversationPane.tsx`
- `src/renderer/app/styles/shell.css`
- `scripts/kamox-e2e.mjs`（録音開始ヘルパーの未選択／選択両対応）

#### 仕様
1. **未選択時の 2 ペイン化（`MainLayout.tsx`）**:
   - `useWorkspace()` の `selection` と `useRecordingContext()` の `isRecording` を参照し、`const showRightPane = Boolean(selection || isRecording)`。
   - `showRightPane === true` のとき: 既存通り 3 ペイン `gridTemplateColumns: `${leftW}px 6px 1fr 6px ${rightW}px``＋`resize-right`＋`aside.right`（`RecordsPane`）。
   - `showRightPane === false` のとき: 2 ペイン `gridTemplateColumns: `${leftW}px 6px 1fr`` とし、`resize-right` と `aside.right` を描画しない。
2. **タイトルバーの重複解消 ＆ `▾` メニュー見出し・重複整理（`TitleBar.tsx`）**:
   - `useWorkspace()` から `selection` も取得し、タイトルバーの「新しい会話」＋`▾` は **`!isRecording && Boolean(selection)`** のときのみ表示（未選択時は中央の開始エリアへ導線を一本化）。
   - `▾` メニュー（`.srcmenu`）内にセクション見出しを追加：
     - `<div className="srcmenu-label">音源</div>` → `.srcmenu-item` 3 件（マイク / PC 音声 / 両方）
     - `<div className="srcmenu-sep" />`
     - `<div className="srcmenu-label">マイク</div>` → 「既定のマイク」＋ `filterSelectableAudioInputs(devices)` の結果
   - ※ `.srcmenu-item` の先頭 3 件が音源である契約を維持する。
3. **中央ペインのミニ開始エリア（`ConversationPane.tsx` + `shell.css`）**:
   - `!selection && !isRecording` の空状態に、中央揃えのコンパクトな開始エリア（`.empty-start`）を配置：
     - 音源 3 択セグメント（`data-testid="empty-source-microphone"` / `"empty-source-desktop"` / `"empty-source-both"`、`aria-pressed` 付き）
     - マイク選択 `<select>`（`sourceChoice !== 'desktop'` のとき表示、または常に表示して desktop 時は無効。`data-testid="empty-mic-select"`、「既定のマイク」＋ `filterSelectableAudioInputs(devices)`）
     - 主アクションボタン：`className="newbtn newbtn-solo"`、`data-testid="new-conversation-empty"`、ラベル `● 新しい会話を開始`（`isStarting` 時は `disabled`）
     - 控えめな 1 行ヒント（`.empty-hint`）：`音声ファイルを左の一覧へドロップして取り込むこともできます`
   - `newbtn-solo` は単体ボタンなので両側角丸（`border-radius: var(--radius-pill)`）にする（既存 `.newbtn` は `newbtn-caret` 結合前提で右角丸が `0` だったため、空状態ボタンの右側が角張っていた見た目も同時に解消される）。
4. **E2E スクリプト両対応（`scripts/kamox-e2e.mjs`）**:
   - `recordAndCheck()` で、まず `[data-testid="new-conversation-menu"]` の有無を確認し、存在する（会話選択済み）場合は既存の `▾` メニュー＋`[data-testid="new-conversation"]` を使用、存在しない（未選択）場合は `[data-testid="empty-source-${emptySourceKey}"]`（`separate` → `both`）＋`[data-testid="new-conversation-empty"]` をクリックするよう分岐。

---

### UP-4: 本文アフォーダンス・空状態・AI ボタン説明の改善

#### 変更ファイル
- `src/renderer/features/conversation/ConversationBody.tsx`
- `src/renderer/features/library/ConversationList.tsx`
- `src/renderer/features/conversation/RecordsPane.tsx`
- `src/renderer/features/conversation/LiveConversationView.tsx`
- `src/renderer/features/conversation/SelectionToolbar.tsx`
- `src/renderer/app/styles/shell.css`

#### 仕様
1. **本文行のツールチップ連発廃止 ＆ 控えめな hover 反応**:
   - `ConversationBody.tsx`: `<p className="ln">` から `title="クリックで再生・ダブルクリックで編集"` を削除。
   - 会話後（`Boolean(onLineClick)`）の行には `.ln-clickable` クラスを付与し、`shell.css` で控えめな hover 背景（例: `background: rgba(40, 40, 42, .035); border-radius: var(--radius-sm);`）を付ける。
   - 印付きの `<mark>` には `title="クリックで印の変更・再生"` を付与し、印あり行のクリック挙動差をさりげなく伝える。
2. **左ペイン（`ConversationList.tsx`）の空状態**:
   - `groups.length === 0` のとき `.list-empty`（`data-testid="conversation-list-empty"`）を表示：
     - `query.trim()` が非空 → 「一致する会話がありません」
     - `query.trim()` が空 → 「会話がまだありません」＋補足「音声ファイルをここにドロップして取り込めます」
3. **AI コピーボタンの説明 ＆ 右ペイン空ヒント**:
   - `RecordsPane.tsx` の「まとめる」ボタンに `title="会話全体と印をまとめた AI 向けプロンプトをクリップボードにコピー"`。
   - `LiveConversationView.tsx` の「案を出す」ボタンに `title="これまでの会話から案を出すための AI 向けプロンプトをクリップボードにコピー"`。
   - `SelectionToolbar.tsx` の「解説」ボタンに `title="選択した発言の解説用プロンプトをクリップボードにコピー"`。
   - `RecordsPane.tsx` の空状態文言を「本文を選択して印を付けられます（録音中は M: 重要 / D: 決定）」へ改善。

---

### UP-5: モデル設定の視覚階層 ＆ レイアウト窮屈さの解消

#### 変更ファイル
- `src/renderer/features/models/AdvancedModelManager.tsx`
- `src/renderer/features/models/SpeechCppModelManager.tsx`
- `src/renderer/features/models/EasyModelSelector.tsx`
- `src/renderer/features/models/Models.css`

#### 仕様
1. **詳細設定のエンジン切替をサブタブ化（2 段セグメント解消）**:
   - `AdvancedModelManager.tsx`: 外側（`ModelsSettingsTab`）の `.mm-segment` と区別するため、エンジン切替に `.mm-subtabs` / `.mm-subtab`（下線ボーダー式の控えめなタブ）を適用。既存の `data-testid="engine-tab-speech-cpp"` / `"engine-tab-faster-whisper"` は維持。
2. **ダウンロード進捗・削除確認の 2 段折り返し（横詰まり解消）**:
   - `SpeechCppModelManager.tsx` / `Models.css`:
     - `.mm-model` を `flex-wrap: wrap` に対応させ、進捗中（`isPulling`）または削除確認中（`confirmRemove === spec`）の進捗・確認 UI を `.mm-model-drawer`（`flex-basis: 100%`、上部に控えめな区切り）として行の下段に配置。
     - これにより長いモデル名＋量子化 `<select>` でも潰れず、進捗バーとキャンセルボタンに余裕が出る。
3. **使用中モデルの誤削除防止**:
   - `SpeechCppModelManager.tsx`: `inUse === true` の行の「削除」ボタンを `disabled` にし、`title="使用中のモデルは削除できません"` を付与（`KotobaModelsList` も同様に `inUse` 時の削除ボタンへ `disabled` + `title` を付与すると一貫性が高い）。
4. **かんたん設定カードのレイアウト安定化**:
   - `EasyModelSelector.tsx`: `inUse` 時は `null` で右側を消すのではなく、右側の `.mm-preset-actions` に `<span className="mm-badge active">使用中</span>`（または見出しのバッジと重複させず右側に配置統一）として 3 カードの左右バランスを揃える。導入済み・非使用中カードでも既存テストの `使用中` / `導入済み` / `使用する` / `ダウンロードして使う` テキスト契約は維持する。

---

### UP-6: コントラスト・ステータスバー・シェル細部の仕上げ ＆ テスト更新

#### 変更ファイル
- `src/renderer/app/styles/shell.css`
- `src/renderer/features/settings/SettingsModal.css`
- `src/renderer/features/models/Models.css`
- `src/renderer/app/components/StatusBar/StatusBar.tsx`
- ユニットテスト群（下記 4 章参照）

#### 仕様
1. **コントラスト引き上げ（`--text-faint` → `--text-secondary`）**:
   - `shell.css`: `.statusbar__engine` の通常色を `var(--text-secondary)` へ変更。
   - `Models.css`: `.mm-preset-meta` と `.mm-model-sub` を `var(--text-secondary)` へ変更。
   - `SettingsModal.css`: `.sm-hint` を `var(--text-secondary)` へ変更。
2. **ステータスバー改善（`StatusBar.tsx` + `shell.css`）**:
   - 録音中／開始中（`isRecording || isStarting`）は `.statusbar__engine` に `disabled` を付与し、CSS で `.statusbar__engine:disabled { cursor: default; opacity: .75; background: none; color: var(--text-secondary); }` として押せない状態と見た目を一致させる。
   - `.statusbar__error` をクリック可能な `<button type="button">` に変更し、クリックでエラー全文を表示する小さなポップオーバー（`.statusbar__error-pop`、ステータスバー直上に表示・外クリックまたは再クリックで閉じる）を開閉できるようにする（既存 `data-testid="statusbar-error"` と `title={jobError}` は維持）。
3. **シェル細部の視覚調整（`shell.css`）**:
   - `.titlebar`: `padding: 0 0 0 var(--spacing-lg);`（右パディングを `0` にして `✕` ボタンをウィンドウ右端に密着）。
   - 3 ペインの上端ライン整理: `.left` の上パディングを `10px`、`.rhead` の上パディングを `10px`、`.mhead` を `14px 28px 0` に微調整して視線のガタつきを軽減。
   - 左一覧の `.sess-row` hover 統一:
     - `.sess-row` に `border-radius: var(--radius-sm)` を付け、hover 背景は `.sess-row:hover`（ただし選択中の `.sess-row:has(.sess.sel)` は除く、または `.sess-row.sel` クラスを付与して制御）に集約し、右端の `⋯`（`.sess-actions`）だけ色が抜ける色割れを解消。
     - `.sess-act`（`⋯`）は通常 `opacity: 0`、`.sess-row:hover .sess-act` / `.sess-row:focus-within .sess-act` / メニュー開時 `.sess-act.open` で `opacity: 1` にする（テストでの `fireEvent.click` は `opacity: 0` でも正常動作する）。
   - `.search`: `border: 1px solid transparent;` を追加し、`.search:focus-within { border-color: var(--accent); background: var(--surface-main); }` でフォーカス状態を明示。
   - `.col-resize::after`: `transition: background 0.15s ease;` と hover 時の色・幅を微調整（`width: 2px; background: var(--color-border);`、ドラッグ中は `var(--accent)`）。

---

## 4. テスト更新・新規回帰テスト一覧

### 仕様変更に伴う既存テスト更新
1. `tests/unit/MainLayout.test.tsx`
   - 未選択時は 2 ペイン（`resize-right` 非表示、`gridTemplateColumns` が 3 トラック `${leftW}px 6px 1fr`）であることを検証。
   - 会話選択時は 3 ペインになり、右リサイズハンドルで幅変更・`localStorage` 永続化・保存済み幅復元ができることを検証。
2. `tests/unit/TitleBar.test.tsx`
   - 未選択時はタイトルバーの `new-conversation` / `new-conversation-menu` が非表示であることを検証。
   - 会話選択時はタイトルバーの `▾` メニューが表示され、セクション見出し（「音源」「マイク」）と既定マイク選択が動作し、Windows の `default` / `communications` デバイスが重複表示されないことを検証。
3. `tests/unit/modelsUi.test.tsx`
   - `SettingsModal` テストがある場合は、一般タブの即時反映・フッター「閉じる」一本化・オーバーレイクリック閉じに追従。
   - `SpeechCppModelManager` の使用中モデル削除ボタンが `disabled` になることを検証。

### 新規回帰テスト
1. **UP-1**:
   - `audioDevices.test.ts`（または `modelsUi.test.tsx` 内）: `filterSelectableAudioInputs` が `default` / `communications` / `audiooutput` を除外すること。
   - `SettingsModal` 即時反映テスト: 一般タブで言語を変更 → モデルタブへ切替 → 「閉じる」押下しても言語変更が消えず `localStorage` に保持されていること。オーバーレイクリックで閉じること（DL 中は確認が出ること）。
2. **UP-2**:
   - `ConversationHeaderMeta.test.tsx`:
     - `TitleField`: IME 変換中（`isComposing: true`）の `Enter` では `onCommit` が呼ばれないこと。
     - `MemoField`: 空のまま `blur` すると `memo-toggle`（「＋ メモ」）へ戻ること。`key` 変更で前会話のメモがリセットされること。
   - `ConversationPane.edit.test.tsx`: 発言インライン編集で IME 変換中の `Enter` では保存されないこと、会話切替時に `MemoField` の内容が前会話のまま残らないこと。
   - `ConversationList.test.tsx`: リネーム入力で IME 変換中の `Enter` では `sessionUpdate` が呼ばれないこと。
3. **UP-3**:
   - 空状態の中央開始エリアで音源 3 択・マイク選択・開始ボタン（`new-conversation-empty`）が動作すること。
4. **UP-4**:
   - `ConversationList.test.tsx`: 会話 0 件時の空状態文言、検索 0 件時の空状態文言が表示されること。
5. **UP-6**:
   - `StatusBar.test.tsx`: 録音中は `statusbar-engine` が `disabled` になること、`statusbar-error` クリックでエラー全文ポップオーバーが開閉すること。

---

## 5. 最終検証基準

1. `npm run verify`（`tsc --noEmit` + 全 Vitest）が **exit 0** で全件通過すること。
2. `npm run build`（main / preload / renderer）が **exit 0** で成功すること。
3. 新規に `window.confirm` / `window.alert` や `any` 型を持ち込まないこと。
4. 既存の起動保護（SH-1〜SH-4：`startupGuard.tsx`、モック非同梱、`speechCppServer.ts` 等）に影響を与えないこと。
