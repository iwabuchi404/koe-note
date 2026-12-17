# UI 一貫性・細部改善 実装指示書（UP-1〜UP-6）

## 0. 最初に読むファイル

- プラン正本: `doc/ui-polish-plan.md`（各ステップの仕様・設計判断・テスト要件の正本）
- 開発ルール: `CLAUDE.md`

**前提**:
- Electron セキュリティ境界（`contextIsolation: true`, `nodeIntegration: false`）を維持する。
- TypeScript strict 準拠（`any` 禁止）、スペース 2 インデント、シングルクォート、セミコロン省略なし（既存コードに合わせる）。
- 既存の起動保護機能（`startupGuard.tsx`, `webpack.preload.config.js`, `src/main/main.ts`, `src/main/services/speechCppServer.ts`）は変更しない。
- **`window.confirm` / `window.alert` は使わない**（確認はすべてインライン UI）。
- Context Mixer（AI Cortex）はこの作業では変更しない。

---

## 1. 実装の進め方（6 ステップ・各ステップ完了ごとにテスト＆コミット）

各ステップの最後に `npm run verify` を実行し、緑になってから 1 ステップ 1 コミットで進めること（コミットは変更したファイルを明示指定し、`dist/` や無関係なファイルを含めない）。

---

### Step UP-1: 設定モーダルの「即時反映」一本化 ＆ 既定マイク重複解消

#### やること
1. `src/renderer/shared/utils/audioDevices.ts` を新規作成し、`filterSelectableAudioInputs(devices: MediaDeviceInfo[]): MediaDeviceInfo[]` を実装する。
   - 条件: `d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications'`
2. `src/renderer/features/settings/GeneralSettingsTab.tsx` を更新:
   - `loadDevices()` で `filterSelectableAudioInputs(devices)` を使う。
   - 保存済み `recordingSettings.microphone.deviceId` が `'default'` 以外かつ `availableDevices` に無い場合も、現在値が落ちないようフォールバック `<option>` を出す。
3. `src/renderer/features/settings/SettingsModal.tsx` を更新:
   - 一般タブのローカル編集バッファ（`localRecordingSettings` / `localLanguage` / `isSaving` / `handleSave` / `validateSettings` / `1000ms` の `setTimeout`）を削除し、すべて `SettingsContext` へ即時反映する：
     - マイク変更 → `updateRecordingSettings(next)` ＋ 控えめな「保存しました」表示（タイマーはクリーンアップ付き）
     - 言語変更 → `updateTranscriptionSettings({ language })` ＋ 「保存しました」表示
     - 作業フォルダ選択 → `selectFolder()` で選択されたら即座に `loadSettings()` → `saveSettings({ ...appSettings, saveFolder: result })` を実行し、`setSaveFolder(result)` ＋ 「保存しました」表示（失敗時は `validationErrors` に表示）
   - `doReset()`: `resetToDefaults()` を呼んで「既定値に戻しました」等のフィードバック（または既存通り `validationErrors` クリア）。
   - フッターを全タブ共通で右端に **「閉じる」** ボタン（`onClick={handleCancel}`）に一本化（一般タブのみ左端に「デフォルトに戻す」を残す）。`OK` / `キャンセル` ボタンは廃止。
   - `.sm-overlay` に `onClick={(e) => { if (e.target === e.currentTarget) handleCancel() }}` を追加（DL 中はインライン確認へ誘導される）。
4. `src/renderer/features/settings/SettingsModal.css` を必要最小限調整。
5. `tests/unit/modelsUi.test.tsx`（または設定モーダル関連テスト）を更新・追加：
   - 一般タブで言語変更 → モデルタブへ切替 → 「閉じる」クリック後も変更が `localStorage` に残っていること
   - オーバーレイクリックで閉じること（DL 中は確認が出ること）
   - `filterSelectableAudioInputs` が `default` / `communications` を除外すること

#### 確認
- `npm run verify` が通ること。
- コミット例: `feat(ui): unify settings modal to immediate save and deduplicate default mic (UP-1)`

---

### Step UP-2: インライン編集の確定ルール統一 ＆ 残留バグ修正

#### やること
1. 日本語 IME 変換中の `Enter` 暴発を全 3 箇所で防止（`if (e.nativeEvent.isComposing) return` を `onKeyDown` の先頭に追加）：
   - `src/renderer/features/conversation/ConversationHeaderMeta.tsx` (`TitleField`)
   - `src/renderer/features/library/ConversationList.tsx` (`.rename-input`)
   - `src/renderer/features/conversation/ConversationBody.tsx` (`.ln-edit`)
2. `ConversationBody.tsx` の `.ln-edit` で `e.key === 'Enter'` のとき `e.preventDefault()` を呼んでから `onLineEditCommit` を実行する。
3. `PostConversationView.tsx`:
   - 会話識別キー `const conversationKey = data.session?.id ?? data.audioPath ?? data.displayTitle` を作成。
   - `<TitleField key={`title-${conversationKey}`} ... />` と `<MemoField key={`memo-${conversationKey}`} ... />` に `key` を付与して会話切替時のメモ・編集状態残留を根絶。
   - `useEffect(() => { setEditingIndex(null) }, [conversationKey])` を追加。
4. `ConversationHeaderMeta.tsx` (`MemoField`):
   - `onBlur` で `const v = e.target.value; onCommit(v); if (!v.trim()) setOpen(false)`。
   - `onKeyDown` で `Escape` 押下時は `e.currentTarget.blur()`、`Ctrl+Enter` / `Cmd+Enter` でも確定＋`e.currentTarget.blur()`。
5. 回帰テストを追加：
   - `tests/unit/ConversationHeaderMeta.test.tsx`: `TitleField` の IME `isComposing` ガード、`MemoField` の空 blur クローズ、`key` 切替リセット。
   - `tests/unit/ConversationPane.edit.test.tsx`: 発言インライン編集の IME ガード、会話切替時のメモ更新（前のメモが残らないこと）。
   - `tests/unit/ConversationList.test.tsx`: リネーム入力の IME ガード。

#### 確認
- `npm run verify` が通ること。
- コミット例: `fix(ui): guard IME Enter on inline edits and reset memo on conversation switch (UP-2)`

---

### Step UP-3: 未選択時の 2 ペイン化 ＆「新しい会話」導線の整理

#### やること
1. `src/renderer/app/components/MainLayout/MainLayout.tsx`:
   - `useWorkspace()` から `selection`、`useRecordingContext()` から `isRecording` を取得。
   - `const showRightPane = Boolean(selection || isRecording)`。
   - `gridTemplateColumns` は `showRightPane ? `${leftW}px 6px 1fr 6px ${rightW}px` : `${leftW}px 6px 1fr``。
   - `showRightPane` が `false` のときは `resize-right` と `<aside className="right">` を描画しない。
2. `src/renderer/app/components/TitleBar/TitleBar.tsx`:
   - `useWorkspace()` から `selection` も取得し、`.newbtn-wrap` は `!isRecording && Boolean(selection)` のときのみ表示する。
   - マイク列挙で `filterSelectableAudioInputs(devices)` を使用（重複解消）。
   - `.srcmenu` 内に `<div className="srcmenu-label">音源</div>` と `<div className="srcmenu-label">マイク</div>` を追加。
   - **重要**: `.srcmenu-item` の先頭 3 件は必ず音源（マイク / PC 音声 / 両方）のまま維持する（E2E 契約）。
3. `src/renderer/features/conversation/ConversationPane.tsx` ＋ `src/renderer/app/styles/shell.css`:
   - `!selection && !isRecording` の空状態に、中央揃えのコンパクトな開始エリア（`.empty-start`）を実装：
     - 音源 3 択セグメント（`data-testid="empty-source-microphone"`, `"empty-source-desktop"`, `"empty-source-both"`）
     - マイク選択 `<select>`（`data-testid="empty-mic-select"`、「既定のマイク」＋ `filterSelectableAudioInputs(devices)`、`sourceChoice === 'desktop'` 時は `disabled` または非表示）
     - 開始ボタン：`className="newbtn newbtn-solo"`、`data-testid="new-conversation-empty"`、`disabled={isStarting}`、文言 `● 新しい会話を開始`
     - 控えめな案内（`.empty-hint`）：`音声ファイルを左の一覧へドロップして取り込むこともできます`
   - `.newbtn.newbtn-solo { border-radius: var(--radius-pill); }` を定義し、右側が角張らないようにする。
   - `.srcmenu-label` のスタイルを追加（`font-size: 10px; color: var(--text-secondary); padding: 4px 10px 2px;` 等）。
4. `scripts/kamox-e2e.mjs`:
   - `recordAndCheck()`（592〜610 行付近）で `[data-testid="new-conversation-menu"]` が見つかれば既存の ▾ メニュー＋`[data-testid="new-conversation"]` を使用、見つからない（未選択状態）場合は `[data-testid="empty-source-${emptySource}"]`（`separate` → `both`）＋`[data-testid="new-conversation-empty"]` を使う両対応にする。
5. テスト更新・追加：
   - `tests/unit/MainLayout.test.tsx`: 未選択時は 2 ペイン（`resize-right` なし）・会話選択時は 3 ペイン（右リサイズ・保存済み幅復元）へ更新。
   - `tests/unit/TitleBar.test.tsx`: 未選択時はタイトルバーに「新しい会話」が出ないこと・会話選択時は表示されて音源/マイク見出し＆`default`/`communications` 除外が効くことへ更新。
   - `tests/integration/App.smoke.test.tsx`: 既存のスモークテストが通ることを確認（必要に応じ説明コメント調整）。
   - 空状態開始エリアのユニットテスト（音源切替・マイク選択・開始ボタン押下）を追加。

#### 注意点
- `jsdom` 環境では `navigator.mediaDevices?.enumerateDevices` が未定義のテストもあるため、オプショナルチェーン（`navigator.mediaDevices?.enumerateDevices?.()`）で安全に呼び出すこと。

#### 確認
- `npm run verify` が通ること。
- コミット例: `feat(ui): collapse records pane when unselected and streamline start flow (UP-3)`

---

### Step UP-4: 本文アフォーダンス・空状態・AI ボタン説明の改善

#### やること
1. `src/renderer/features/conversation/ConversationBody.tsx` ＋ `src/renderer/app/styles/shell.css`:
   - `<p className="ln">` から `title="クリックで再生・ダブルクリックで編集"` を削除。
   - `onLineClick` がある場合は `.ln-clickable` クラスを付与し、控えめな hover ハイライトを追加。
   - 印付き `<mark>` に `title="クリックで印の変更・再生"` を付与。
2. `src/renderer/features/library/ConversationList.tsx` ＋ `shell.css`:
   - `groups.length === 0` のとき `<div className="list-empty" data-testid="conversation-list-empty">` を表示：
     - `query.trim()` 非空 → `一致する会話がありません`
     - `query.trim()` 空 → `会話がまだありません` ＋ `<span className="list-empty-sub">音声ファイルをここにドロップして取り込めます</span>`
3. AI ボタンのツールチップ ＆ 右ペイン空ヒント：
   - `RecordsPane.tsx`: 「まとめる」に `title="会話全体と印をまとめた AI 向けプロンプトをクリップボードにコピー"`、空状態文言を `本文を選択して印を付けられます（録音中は M: 重要 / D: 決定）` に更新。
   - `LiveConversationView.tsx`: 「案を出す」に `title="これまでの会話から案を出すための AI 向けプロンプトをクリップボードにコピー"`。
   - `SelectionToolbar.tsx`: 「解説」に `title="選択した発言の解説用プロンプトをクリップボードにコピー"`。
4. `tests/unit/ConversationList.test.tsx` に空状態（0 件・検索ヒット 0 件）のテストを追加。

#### 確認
- `npm run verify` が通ること。
- コミット例: `feat(ui): add list empty states, subtle line hover, and AI prompt tooltips (UP-4)`

---

### Step UP-5: モデル設定の視覚階層 ＆ レイアウト窮屈さの解消

#### やること
1. `src/renderer/features/models/AdvancedModelManager.tsx` ＋ `Models.css`:
   - エンジン切替のクラスを `.mm-segment` / `.mm-segment-item` から `.mm-subtabs` / `.mm-subtab`（下線ボーダーの控えめなサブタブ）へ変更。`data-testid="engine-tab-speech-cpp"` / `"engine-tab-faster-whisper"` は維持。
2. `src/renderer/features/models/SpeechCppModelManager.tsx` ＋ `Models.css`:
   - `.mm-model` を `flex-wrap: wrap` にし、ダウンロード進捗中（`isPulling`）または削除確認中（`confirmRemove === spec`）の UI を `.mm-model-drawer`（`flex-basis: 100%` の下段エリア）へ移動して、長いモデル名が潰れないようにする。
   - `inUse` のモデルの削除ボタンに `disabled` と `title="使用中のモデルは削除できません"` を付与（`KotobaModelsList.tsx` でも同様に `inUse` の削除ボタンへ `disabled` + `title` を付与）。
   - ※ 既存の `modelsUi.test.tsx` の削除確認テストは `screen.getByText('削除しますか？').parentElement!.querySelector('.mm-btn-danger')!` を参照しているので、`.mm-confirm` の構造（`<span>削除しますか？</span>` とキャンセル・削除ボタンが同一親要素内）は必ず維持すること。
3. `src/renderer/features/models/EasyModelSelector.tsx` ＋ `Models.css`:
   - 使用中カード（`inUse`）でも `.mm-preset-actions` が空になって幅が崩れないよう、アクション欄に最小幅または状態表示を整えて 3 カードの左右バランスを揃える（既存テストが参照する `使用中` / `導入済み` / `使用する` / `ダウンロードして使う` は維持）。
4. `tests/unit/modelsUi.test.tsx` に使用中モデル削除ボタン `disabled` のテストを追加。

#### 確認
- `npm run verify` が通ること。
- コミット例: `style(ui): refine model settings hierarchy, drawer progress, and active-model guard (UP-5)`

---

### Step UP-6: コントラスト・ステータスバー・シェル細部の仕上げ ＆ 最終検証

#### やること
1. **コントラスト引き上げ**:
   - `shell.css`: `.statusbar__engine` の `color` を `var(--text-faint)` → `var(--text-secondary)`。
   - `Models.css`: `.mm-preset-meta`, `.mm-model-sub` の `color` を `var(--text-faint)` → `var(--text-secondary)`。
   - `SettingsModal.css`: `.sm-hint` の `color` を `var(--text-faint)` → `var(--text-secondary)`。
2. **ステータスバー改善（`src/renderer/app/components/StatusBar/StatusBar.tsx` + `shell.css`）**:
   - `.statusbar__engine` に `disabled={isRecording || isStarting}` を付与し、CSS で disabled 時の hover/cursor を無効化。
   - `.statusbar__error` を `<button type="button">` 化し、クリックで全文ポップオーバー（`data-testid="statusbar-error-detail"`、外クリックまたは再クリックで閉じる）を表示できるようにする（`data-testid="statusbar-error"` と `title={jobError}` は維持）。`jobError` が消えたらポップオーバーも閉じる。
3. **シェル細部の視覚調整（`src/renderer/app/styles/shell.css` + `ConversationList.tsx`）**:
   - `.titlebar`: `padding: 0 0 0 var(--spacing-lg);`（右端余白を `0` に）。
   - 3 ペイン上端ライン: `.left { padding: 10px 10px 10px; }`、`.rhead { padding: 10px 16px 8px; }`、`.mhead { padding: 14px 28px 0; }`。
   - 左一覧の `.sess-row` hover 色割れ解消 ＆ `⋯` の hover 表示化：
     - `ConversationList.tsx` で選択中の行に `sess-row sel`、メニュー開中の `⋯` に `sess-act open` を付与。
     - `shell.css` で `.sess-row { border-radius: var(--radius-sm); }`、`.sess-row:hover { background: var(--surface-hover); }`、`.sess-row.sel { background: var(--surface-main); box-shadow: 0 1px 3px rgba(70, 55, 25, .10); }` とし、子要素 `.sess:hover` / `.sess.sel` の背景・影の重複を外す。
     - `.sess-act` を通常 `opacity: 0`（`transition: opacity .12s`）、`.sess-row:hover .sess-act, .sess-row:focus-within .sess-act, .sess-act.open { opacity: 1; }` にする。
   - `.search`: `border: 1px solid transparent; transition: border-color .15s, background .15s;` ＋ `.search:focus-within { border-color: var(--accent); background: var(--surface-main); }`。
   - `.col-resize::after`: `transition: background .15s ease;`、hover 時は `width: 2px; background: var(--color-border);`。
4. `tests/unit/StatusBar.test.tsx` に以下を追加：
   - 録音中／開始中は `statusbar-engine` が `disabled` であること
   - `statusbar-error` クリックで `statusbar-error-detail` が開閉すること

#### 最終検証（必須）
1. `npm run verify`（`tsc --noEmit` + 全 Vitest 通過）
2. `npm run build`（main / preload / renderer すべて成功）
3. `git status` / `git log --oneline -n 8` で不要ファイル混入がないこと・6 コミットに綺麗に分割されていることを確認

- コミット例: `style(ui): improve contrast, statusbar error popover, and shell polish (UP-6)`
