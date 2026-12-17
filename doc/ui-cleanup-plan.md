# KoeNote UI 整理 ＆ 設定・モデル画面再設計プラン（仕様・手順・進捗）

（2026-12-15 作成。実装手順・厳守事項は `doc/ui-cleanup-handoff.md` を参照）

状態: **未着手（UI-1〜UI-5 実装待ち）**

---

## 1. 目的と合意事項

UI リニューアル後の本体 3 ペインに残る細かいスタイル崩れを解消し、旧 VSCode 時代の名残でカオスになっている設定・モデル管理 UI を、生成りノート調（`#f1f0eb` / `#fdfcf8` / `#1d8070`）と **`speech.cpp` 既定** に合わせてスッキリ再設計する。

ユーザー合意済み方針:
1. **マイク選択の役割分担**
   - 普段の音源・マイク切替は、タイトルバー「新しい会話」横の `▾` メニューで行う。
   - 設定画面（一般）では **「デフォルトのマイク」** を選ぶ（`▾` で未選択時のフォールバック先として機能する既存設計をそのまま活かし、表記を明確化する）。
2. **設定画面の階層化（2 ペイン構成＋モデル直行導線）**
   - 上部 2 タブに詰め込む構成を廃止し、**左カテゴリナビ（`一般` / `モデル`）＋右コンテンツ領域の 2 ペイン設定モーダル**へ刷新する（将来の「無音分割」「AI 連携」「話者分離」等を追加しやすい階層構造）。
   - ステータスバーのエンジン・モデル表示（`speech.cpp · kanaria-v1.0`）を常時クリック可能にし、**モデル設定へ 1 クリックで直接開ける**ようにする。
3. **モデル設定は「かんたん設定」と「詳細設定」の 2 モード**
   - **かんたん設定（既定）**: 3 段階のプリセットカードで 1 クリック選択・未導入ならその場で「ダウンロードして使う」→完了後自動適用まで完結する。
     - **軽量・低負荷**: `kanaria-v1.0`（約 269 MB・日本語・最速）
     - **中精度・中負荷**: `haas-ja-v1.0`（約 626 MB・日本語・速度と精度のバランス）
     - **高精度・高負荷**: `cohere-transcribe-2.0:q4_k`（約 1.17 GB・日本語＋多言語 14 言語）
   - **詳細設定**: エンジン（`speech.cpp` / `Kotoba-Whisper`）とモデル・量子化（`NAME:TYPE`）をそのまま指定してダウンロード・選択・削除できる。
4. **CSS 衝突・デッド CSS・巨大コンポーネントの解消**
   - `global.css` / `ModelDownloader.css` / `ModelStatus.css` 間のグローバル `.btn` / `.loading` 衝突を根絶し、ノート調のスコープ付き CSS へ統一する。
   - `SettingsModal.tsx`（543 行）を責務別コンポーネント（各 200〜250 行目安）へ分割する。

---

## 2. 現状の課題（2026-12-15 調査済み）

| 箇所 | 現状の問題 |
|---|---|
| `src/renderer/app/styles/shell.css` | 未定義の CSS 変数が 3 種残存：`var(--rec)`（L693, L714 → 削除確定ボタンが透明背景に白文字）、`var(--border)`（L304, L342 → 会話一覧メニューとリネーム入力の枠線が消失）、`var(--surface-base)`（L699 → 再文字起こし `<select>` 背景が透明） |
| `src/renderer/app/styles/global.css` | スクロールバーが旧ダークテーマ時代のまま（`12px` 幅・hover で `#555`）で生成り UI の中で浮いている |
| `SettingsModal.css` / `Model*.css` | 3 ファイルが `.btn`, `.btn-primary`, `.btn-danger`, `.loading`, `.model-description` をグローバル定義して上書き衝突。旧 VSCode 時代の未使用 CSS（`.settings-button-fixed`, `.left-panel__footer`, `.settings-button`, dark override 等 ~100 行）が残存。見出しが `1.5rem` (24px) や三重枠線カードになっており本体と視覚トーンが断絶 |
| `SettingsModal.tsx`（543 行） | ① 巨大コンポーネント。② 「モデル管理」タブ内で旧既定 `Kotoba-Whisper` が上半分＋2 段目タブを占有し、`speech.cpp` が下に追いやられている。③ `speech.cpp` 側に「使用する」ボタンが無く、DL しても初回 `useEffect(..., [])` のせいで一般設定プルダウンに反映されないバグがある。④ 量子化（`NAME:TYPE`）の UI 選択ができない |
| `TitleBar.tsx` / `SettingsContext.tsx` | マイク選択の既定表記に英語（`'Default'` / `'Microphone (Default)'`）が混在し、役割分担が分かりにくい |

---

## 3. 詳細仕様（UI-1 〜 UI-5）

### UI-1：本体 3 ペインの小バグ修正・スクロールバー・表記統一

#### 仕様
1. **`src/renderer/app/styles/shell.css` の未定義変数修正**
   - `var(--rec)` → `var(--recording)`（`.cmenu-item.danger`, `.cmenu-go.danger`）
   - `var(--border)` → `var(--color-border)`（`.itemmenu`, `.sess .rename-input`）
   - `var(--surface-base)` → `var(--surface-window)`（`.cmenu-field select`）
2. **`src/renderer/app/styles/global.css` のスクロールバー刷新**
   - 生成りノート調に合わせて細身・控えめへ変更:
     - 幅/高さ: `8px`
     - track: `transparent`
     - thumb: `rgba(117, 116, 110, 0.28)`（`border-radius: 4px`）
     - thumb:hover: `rgba(117, 116, 110, 0.50)`
3. **ステータスバーからのモデル直行導線（`StatusBar.tsx` / `shell.css`）**
   - `.statusbar__engine`（`data-testid="statusbar-engine"`）を `<button type="button">` に変更し、録音中・開始中以外ならいつでもクリックで `openSettings('models')` を開けるようにする（ホバー時は `--surface-hover` 背景＋`--text-primary` 文字色、`title="クリックでモデル設定を開く"`）。
   - 既存の `data-testid="statusbar-engine"` とテキスト内容（`${TRANSCRIPTION_ENGINE_LABELS[engine]} · ${activeModel}`）は厳守。
4. **マイク既定表記の日本語化（`TitleBar.tsx` / `SettingsContext.tsx`）**
   - `SettingsContext.tsx`: `DEFAULT_SETTINGS.recording.microphone.deviceName` を `'Microphone (Default)'` → `'システム既定'` に変更。
   - `TitleBar.tsx`: `▾` メニューの未選択項目（`micDeviceId === null`）のラベルを `'Default'` → `'既定のマイク'`（`data-testid="mic-default"` を付与してテスト安定化）に変更。
   - `tests/unit/TitleBar.test.tsx` の `'Default'` 参照を `'既定のマイク'` に追従更新。

#### 対象ファイル
- `src/renderer/app/styles/shell.css`
- `src/renderer/app/styles/global.css`
- `src/renderer/app/components/StatusBar/StatusBar.tsx`
- `src/renderer/app/components/TitleBar/TitleBar.tsx`
- `src/renderer/features/settings/SettingsContext.tsx`
- `tests/unit/TitleBar.test.tsx`, `tests/unit/StatusBar.test.tsx`

---

### UI-2：かんたん設定プリセット定義 ＆ モデル状態フックの共通化

#### 仕様
1. **プリセット定義（`src/shared/speechCpp.ts`）**
   - かんたん設定で使う 3 段階プリセットを純粋データとして `src/shared/speechCpp.ts` に定義する（UI からもテストからも参照可能）:
     ```ts
     export interface EasyModelPreset {
       id: 'light' | 'balanced' | 'high'
       /** カード見出し（例: 軽量・低負荷） */
       title: string
       /** 短い特徴説明 */
       summary: string
       /** 適用するエンジン */
       engine: TranscriptionEngineId
       /** speech.cpp モデル指定（NAME または NAME:TYPE） */
       modelSpec: string
       /** フォールバック表示用の目安サイズ表記（カタログ取得前など） */
       approxSize: string
       /** 言語タグ表示 */
       languageLabel: string
     }

     export const EASY_MODEL_PRESETS: readonly EasyModelPreset[] = [
       {
         id: 'light',
         title: '軽量・低負荷',
         summary: '最速で動作。普段のメモや低スペック環境向け',
         engine: TRANSCRIPTION_ENGINES.SPEECH_CPP,
         modelSpec: 'kanaria-v1.0',
         approxSize: '約 270 MB',
         languageLabel: '日本語'
       },
       {
         id: 'balanced',
         title: '中精度・中負荷',
         summary: '速度と認識精度のバランスが良い日本語標準モデル',
         engine: TRANSCRIPTION_ENGINES.SPEECH_CPP,
         modelSpec: 'haas-ja-v1.0',
         approxSize: '約 630 MB',
         languageLabel: '日本語'
       },
       {
         id: 'high',
         title: '高精度・高負荷',
         summary: '高精度・多言語対応。重要な会議や英語混じりの会話向け',
         engine: TRANSCRIPTION_ENGINES.SPEECH_CPP,
         modelSpec: 'cohere-transcribe-2.0:q4_k',
         approxSize: '約 1.17 GB',
         languageLabel: '日本語・多言語（14言語）'
       }
     ]
     ```
   - 補助純粋関数を追加しユニットテストを書く:
     - `formatSpeechCppModelSpec(model: Pick<SpeechCppModelInfo, 'name' | 'type'>, variantType: string | null): string`
       - `variantType === null || variantType === model.type` なら `model.name`、それ以外は `${model.name}:${variantType}` を返す（既定タイプは冗長な `:q8_0` を付けず `kanaria-v1.0` として保存・起動できる）。
     - `findMatchingEasyPreset(engine: TranscriptionEngineId, modelSpec: string): EasyModelPreset | null`
       - 現在の `(engine, modelSpec)` がいずれかの `EASY_MODEL_PRESETS` に一致すればそのプリセットを返し、一致しなければ `null`（＝詳細設定のカスタムモデル）。
       - ※ 例：`kanaria-v1.0` と `kanaria-v1.0:q8_0` のように既定量子化明示との比較も必要に応じて考慮し、基本は `preset.engine === engine && preset.modelSpec === modelSpec` で完全一致判定。
     - `getSpeechCppVariant(model: SpeechCppModelInfo, variantType: string | null): SpeechCppModelVariant | null`
       - 指定 `variantType`（`null` の場合は `model.type` または `variants[0]`）に該当する variant を返す。
2. **speech.cpp モデル管理カスタムフック（`src/renderer/features/models/useSpeechCppModels.ts` 新設）**
   - `SpeechCppModelManager.tsx` 内に閉じ込められていた `models` 一覧・`status` (`loading` / `ready` / `unavailable`)・`pulling` Map・`pull` / `cancelPull` / `remove` / `reload`・`hasActivePulls` をカスタムフックへ抽出する。
   - これにより **かんたん設定** と **詳細設定（speech.cpp）** が同じライブ状態・ダウンロード進捗・モデル一覧を共有でき、ダウンロード完了後の即時反映も 1 箇所で確実に動作する。
   - **「ダウンロードして使う」対応**: `pullAndSelect(spec, onComplete)` のように、指定 `spec` の pull 完了時（`event.done && !event.error && !event.cancelled`）に自動で選択コールバックを発火できる仕組みを持たせる。

#### 対象ファイル
- `src/shared/speechCpp.ts`
- `src/renderer/features/models/useSpeechCppModels.ts`（新設）
- `tests/unit/speechCpp.test.ts`（プリセット・spec 補助関数のテスト追加）

---

### UI-3：2 ペイン設定モーダル ＆ 「一般」画面の再設計

#### 仕様
1. **設定モーダル骨格の 2 ペイン刷新（`SettingsModal.tsx`・200 行前後）**
   - レイアウト:
     - 幅広・ノート調モーダル（`width: min(820px, 92vw)`, `height: min(620px, 86vh)`, 背景 `--surface-window`, 角丸 `var(--radius-main)`, 影 `var(--shadow-float)`）。
     - ヘッダー: タイトル `設定`（または `KoeNote 設定`）＋ `×` 閉じるボタン。Escape キー押下でも閉じる（DL 中はインライン確認）。
     - 本体 2 ペイン:
       - **左サイドバー（幅 172px・背景 `--surface-window`）**:
         - `一般`（`data-testid="settings-nav-general"`）
         - `モデル`（`data-testid="settings-nav-models"`）
         - 選択中アイテムは `--surface-main` 背景＋左端アクセントまたは文字色 `--accent` でノート調に馴染ませる。
       - **右コンテンツ領域（`flex: 1`・背景 `--surface-main`・縦スクロール）**:
         - `activeTab === 'general'` → `<GeneralSettingsTab />`
         - `activeTab === 'models'` → `<ModelsSettingsTab />`
     - フッター:
       - インライン確認バー（`data-testid="settings-confirm"` / `data-testid="settings-confirm-go"`）は既存契約を維持:
         - `reset`: 「設定を初期値に戻しますか？」→ キャンセル / 戻す
         - `close`: 「モデルのダウンロードが進行中です。閉じてもよろしいですか？」（`modelDownloadService.hasActiveDownloads()` **または** `speechCpp.hasActivePulls` のどちらかが真のときに表示！）
       - 一般タブ表示時: 左に「デフォルトに戻す」、右に「キャンセル」「保存（または OK）」。
       - モデルタブ表示時: モデル選択・ダウンロード・削除はその場で即時反映されるため、フッター右は「閉じる」ボタンのみ（混乱する二重保存を排除）。
   - **Props 互換**: `SettingsModalProps`（`isOpen`, `onClose`, `initialTab?: 'general' | 'models'`）は既存呼び出し元（`StatusBar.tsx` 等）との互換を維持。

2. **「一般」画面コンポーネント（`src/renderer/features/settings/GeneralSettingsTab.tsx` 新設・180 行目安）**
   - 責務を「録音・保存・言語の既定設定」に絞ってスッキリ配置（エンジン・モデルの重複プルダウンはここから撤去し、現在使用中のモデル概要＋「モデル設定へ →」リンクだけ控えめに表示してもよい）。
   - セクション構成:
     1. **録音設定**
        - **デフォルトのマイク**（`<select>`＋「更新」ボタン。初期値 `'システム既定'`）
        - 短い 1 行補足: 「普段の切替はタイトルバーの「新しい会話」横の ▾ メニューから行えます。」
     2. **文字起こし設定**
        - **言語**（`TRANSCRIPTION_LANGUAGES` から生成、`label` は `言語`）
        - **現在のモデル**（読み取り専用の 1 行表示例: `speech.cpp · kanaria-v1.0` ＋ 「変更…」ボタンで左ナビの `モデル` へ遷移）
     3. **保存設定**
        - **作業フォルダ**（テキスト入力＋「参照…」ボタン）
   - 既存の `saveFolder` バリデーション・保存処理（`settings.json` への `saveSettings` と `SettingsContext` 更新）は確実に維持。

#### 対象ファイル
- `src/renderer/features/settings/SettingsModal.tsx`（スリム化・2 ペイン骨格）
- `src/renderer/features/settings/GeneralSettingsTab.tsx`（新設）
- `src/renderer/features/settings/SettingsModal.css`（ノート調・スコープ付きクラス `sm-*` で全面刷新、デッド CSS 全削除）

---

### UI-4：モデル設定画面（「かんたん設定」＆「詳細設定」）の実装と旧 CSS 一掃

#### 仕様
1. **モデル画面の親コンテナ（`src/renderer/features/settings/ModelsSettingsTab.tsx` 新設・140 行目安）**
   - ヘッダー部にモード切替セグメント:
     - **`かんたん設定`**（`data-testid="models-mode-easy"`、初期値）
     - **`詳細設定`**（`data-testid="models-mode-advanced"`）
     - ※ 現在使用中のモデルが `EASY_MODEL_PRESETS` 外（例: `faster-whisper` やカスタム量子化モデル）の場合でも、デフォルトは「かんたん設定」を開きつつ「現在、詳細設定のモデル（`Kotoba-Whisper · ...`）を使用中です」の 1 行バナー＋「詳細設定を開く」リンクを表示する（ユーザーの現在地を見失わせない）。
   - モデル選択時の即時反映処理（`applyModel(engine, modelSpec)`）を 1 箇所に集約:
     - `updateTranscriptionSettings(...)` を即実行（`SettingsContext` 側で `localStorage` に即時永続化されるように確認／必要なら `SettingsContext` の `updateTranscriptionSettings` で即保存または `saveSettings` 整合を確認。現状の `SettingsContext.tsx` L138 以降を確認してズレが無いようにすること！）
     - `faster-whisper` 選択かつサーバー稼働中なら `speechChangeModel(modelSpec)` を非ブロッキング呼出。

2. **かんたん設定ビュー（`src/renderer/features/models/EasyModelSelector.tsx` 新設・160 行目安）**
   - `EASY_MODEL_PRESETS` の 3 枚を縦並び（またはレスポンシブカード）で表示:
     - **軽量・低負荷** — `kanaria-v1.0`
     - **中精度・中負荷** — `haas-ja-v1.0`
     - **高精度・高負荷** — `cohere-transcribe-2.0:q4_k`
   - 各カードの表示内容:
     - タイトル（例: `中精度・中負荷`）＋ 状態バッジ（`使用中` / `導入済み` / 未導入）
     - 短い説明文（`preset.summary`）
     - メタ情報行: モデル名（`kanaria-v1.0` 等）・言語（`日本語` / `日本語・多言語（14言語）`）・実サイズ（カタログ取得済みなら該当 variant の実サイズを `formatBytes`、未取得時は `preset.approxSize`）
     - アクション:
       - すでに使用中: 控えめな `使用中` 表示（選択済みボーダー `--accent`）
       - 導入済み（未使用）: `使用する` ボタン → クリックで即切替
       - ダウンロード中: インライン進捗バー（`percent`・速度）＋ `キャンセル` ボタン
       - 未導入: `ダウンロードして使う` ボタン → クリックで `pullAndSelect(preset.modelSpec)` 実行、完了と同時に自動適用！
   - `speech.cpp` バイナリ未導入（`status === 'unavailable'`）時は、案内メッセージを表示しつつ「詳細設定で Kotoba-Whisper を選ぶ」動線を残す。

3. **詳細設定ビュー（`src/renderer/features/models/AdvancedModelManager.tsx` + エンジン別リスト）**
   - 上部にエンジン切替セグメント（2 段目タブ無し！）:
     - **`speech.cpp`**（`data-testid="engine-tab-speech-cpp"`）
     - **`Kotoba-Whisper`**（`data-testid="engine-tab-faster-whisper"`）
   - **`SpeechCppModelManager.tsx`（全面ノート調刷新・220 行目安）**:
     - Props として外部から `currentModel`（`engine === 'speech.cpp'` 時の選択中 spec）・`isActiveEngine`・`onSelectModel(spec)`・および共有の `useSpeechCppModels` 状態を受け取れるようにする（単体レンダリング時のデフォルト互換も保つ、またはテストを更新）。
     - **フィルタピル**: `すべて` / `日本語` / `多言語` / `導入済み`
     - **各モデル行（コンパクトな 1 カード 1 行構成）**:
       - 左: モデル名（`model.label`）、コード名（`model.name`）、言語バッジ、非商用バッジ（`nonCommercial` のみ）
       - 右:
         - **量子化 `<select>`**（`model.variants.length > 1` のとき表示。例: `q8_0 (626 MB)` / `q4_k (336 MB)`。導入済み variant には `✓` 付記。既定選択は使用中 variant → fetched variant → 先頭 `model.type` の優先順）
         - 選択中の `spec = formatSpeechCppModelSpec(model, selectedVariantType)` に対するアクション:
           - ダウンロード中: 進捗バー＋`キャンセル`
           - 導入済み＆現在使用中: `使用中` バッジ＋`削除`（インライン確認）
           - 導入済み＆未使用: **`使用する`** ボタン＋`削除`（インライン確認）
           - 未導入: **`ダウンロード`** ボタン
   - **`KotobaModelsList.tsx`（旧 `ModelManager` / `ModelDownloader` / `ModelStatus` の 2 段目タブを廃止し 1 リストに統合・200 行目安）**:
     - `modelDownloadService.getAvailableModels()` と `getInstalledModels()` を統合表示（各行にモデル名・説明・サイズ・状態）。
     - 導入済み＆使用中 → `使用中` バッジ＋`削除`（インライン確認）
     - 導入済み＆未使用 → `使用する` ボタン＋`削除`（インライン確認）
     - ダウンロード中 → 進捗バー＋`キャンセル`
     - 未導入 → `ダウンロード` ボタン
     - ※ 旧 `ModelManager.tsx` / `ModelDownloader.tsx` / `ModelStatus.tsx` とその旧 CSS 3 本（`ModelManager.css` / `ModelDownloader.css` / `ModelStatus.css`）は、参照が無くなったら削除し、新しいスコープ付き CSS（`src/renderer/features/models/Models.css`）へ一本化して `.btn` グローバル衝突を完全根絶する。

4. **CSS クラス設計ルール（衝突防止）**
   - すべての設定・モデル用スタイルは **`sm-*`**（`SettingsModal.css`）および **`mm-*`**（`Models.css`）プレフィックスにスコープし、グローバルな `.btn`, `.btn-primary`, `.btn-danger`, `.loading`, `.tab-button`, `.model-item` 等の汎用クラス名を定義しない。
   - 配色は `global.css` の新トークン（`--surface-window`, `--surface-main`, `--surface-hover`, `--text-primary`, `--text-secondary`, `--text-faint`, `--accent`, `--recording`, `--success`, `--color-border`, `--shadow-float`, `--radius-sm`, `--radius-main`, `--radius-pill`）のみを使用する。

#### 対象ファイル
- `src/renderer/features/settings/ModelsSettingsTab.tsx`（新設）
- `src/renderer/features/models/EasyModelSelector.tsx`（新設）
- `src/renderer/features/models/AdvancedModelManager.tsx`（新設）
- `src/renderer/features/models/SpeechCppModelManager.tsx`（刷新）
- `src/renderer/features/models/KotobaModelsList.tsx`（新設）
- `src/renderer/features/models/Models.css`（新設）
- 削除（旧 2 段目タブ・衝突 CSS の撤去）:
  - `src/renderer/features/models/ModelManager.tsx`
  - `src/renderer/features/models/ModelManager.css`
  - `src/renderer/features/models/ModelDownloader.tsx`
  - `src/renderer/features/models/ModelDownloader.css`
  - `src/renderer/features/models/ModelStatus.tsx`
  - `src/renderer/features/models/ModelStatus.css`

---

### UI-5：テスト更新・追加 ＆ 統合検証

#### 仕様
1. **ユニットテストの更新・拡充**
   - `tests/unit/speechCpp.test.ts`:
     - `EASY_MODEL_PRESETS` が `speechcpp-models-0.18.1.json` 実機フィクスチャの全モデル・量子化に実在することを検証する回帰テストを追加（プリセットの spec タイポを機械的に防止！）。
     - `formatSpeechCppModelSpec` / `findMatchingEasyPreset` / `getSpeechCppVariant` のテストを追加。
   - `tests/unit/TitleBar.test.tsx`:
     - `'Default'` → `'既定のマイク'` 表記に追従。
   - `tests/unit/StatusBar.test.tsx`:
     - 通常時（`health === 'ok'`）でも `statusbar-engine` クリックでモデル画面が開くことを検証。
   - `tests/unit/modelsUi.test.tsx`（または分割）:
     - 2 ペイン設定モーダル（`一般` / `モデル` ナビ切替、デフォルトに戻すのインライン確認、DL 中閉じのインライン確認、Escape 閉じ、`TRANSCRIPTION_LANGUAGES` 反映）
     - かんたん設定（3 プリセット表示、導入済みクリックで即時選択、未導入の「ダウンロードして使う」→完了時に自動適用、カスタムモデル使用中バナー表示）
     - 詳細設定 `speech.cpp`（フィルタ切替、量子化 `<select>` 変更による `NAME:TYPE` pull / 使用する / 削除インライン確認、言語・非商用バッジ）
     - 詳細設定 `Kotoba-Whisper`（1 リスト統合表示、使用する・ダウンロード・削除インライン確認、`window.confirm` 未使用）
2. **コマンド検証**
   - `npm run verify`（`typecheck` + `test`）がエラー 0・全テスト pass。
   - `npm run build` が成功（プロダクションバンドル OK）。
   - 不要なデッド CSS・未使用 import が残っていないことを確認。

---

## 4. 進捗管理

| Step | 内容 | 状態 |
|---|---|---|
| UI-1 | 本体 3 ペインの小バグ修正（未定義 CSS 変数 3 種）・スクロールバー刷新・StatusBar モデル直行・マイク日本語化 | 完了（`e30ebe0`） |
| UI-2 | `EASY_MODEL_PRESETS`・`NAME:TYPE` 補助純粋関数・`useSpeechCppModels` 共通フック | 完了（`34639e2`） |
| UI-3 | 2 ペイン設定モーダル骨格 ＆ `GeneralSettingsTab` 刷新（デッド CSS 撤去） | 完了（`649d44c`） |
| UI-4 | `ModelsSettingsTab`（かんたん設定 3 段階＋詳細設定 `speech.cpp` 量子化 UI / `Kotoba-Whisper` 1 リスト統合）＆旧 CSS 撤去 | 完了（`c2732de`） |
| UI-5 | テスト更新・追加 ＆ `npm run verify` / `npm run build` 統合検証 | 完了 |

---

## 5. 作業ログ（実装エージェント追記欄）

### 2026-XX UI-1〜UI-5 完了

**結果**:
- UI-1（`e30ebe0`）: shell.css 未定義変数 3 種修正（`--rec`→`--recording` 等）、スクロールバーをノート調に刷新、statusbar-engine 常時クリックでモデル画面直行、マイク日本語化（`既定のマイク`/`システム既定`）
- UI-2（`34639e2`）: `EASY_MODEL_PRESETS`（light=kanaria/balanced=haas-ja/high=cohere-transcribe-2.0:q4_k）、`formatSpeechCppModelSpec`/`findMatchingEasyPreset`/`getSpeechCppVariant`、`useSpeechCppModels` 共通フック（pullAndSelect コールバック付き）
- UI-3（`649d44c`）: SettingsModal を左ナビ2ペインへ刷新、`GeneralSettingsTab` 新設、`sm-*` スコープ CSS、`DEFAULT_SETTINGS` export でリセット後のローカル編集状態も同期
- UI-4（`c2732de`）: `ModelsSettingsTab` 本実装（かんたん/詳細セグメント・カスタムバナー・applyModel 即時永続化）、`EasyModelSelector`/`AdvancedModelManager`/`KotobaModelsList` 新設、`SpeechCppModelManager` 刷新（量子化 select・フィルタピル・使用する）、旧 6 ファイル削除、global.css のデッド `.btn` 系 56 行撤去
- UI-5: `speechCpp.test.ts` にプリセット×v0.18.1 実機フィクスチャ回帰テスト 3 件追加（spec タイポ機械的防止）、`modelsUi.test.tsx` に 12 件追加（かんたん設定 4・バナー 2・フィルタ/量子化 3・Kotoba 1 リスト 3）

**検証**: `npm run verify` exit 0（typecheck エラー 0・全テスト pass）、`npm run build` 成功（webpack warnings のみ）

**残課題・メモ**:
- SpeechCppModelManager は `speechCpp` props 注入可能（省略時は内部でフック生成＝単体利用互換）
- TS2722（ループ変数 `pull` がフック関数をシャドウイング）に注意 — `pullState` にリネーム済み
- フィルタピルに「日本語」ラベルがあるためバッジ数えは `.mm-model-sub span` スコープで行う（テスト参照）
- 手動実機確認（`npm run dev` でのプリセットダウンロード→自動適用フロー）は未実施
