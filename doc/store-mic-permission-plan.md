# Store 版マイク許可の検出と案内（計画・記録）

ブランチ: `fix/store-mic-permission`

## 1. 問題

Microsoft Store 版（appx）で録音するとマイク音が入らない（無音）。

- appx の manifest には `<DeviceCapability Name="microphone"/>` が入っており、宣言は正しい
- Windows の同意ストア `HKCU\Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone\<PFN>` の `Value` が `Prompt`（未回答）のままだった
- full trust の Win32 アプリは同意ダイアログが出ないため、`Prompt` のまま getUserMedia は**エラーにならず無音のストリーム**を返す
- 設定 → プライバシーとセキュリティ → マイク で KoeNote をオンにすると録音できた（2026-12-26 ユーザー確認）

## 2. 調査結果: 許可状態の取得方法

| 方法 | portable / 開発版 | Store 版 |
|---|---|---|
| `systemPreferences.getMediaAccessStatus('microphone')` | Windows 全体の設定を返す | **パッケージ単位の Prompt / Deny でも `granted`**（実測） |
| 同意ストアのレジストリ `<PFN>\Value` | 対象外 | `Allow` / `Deny` / `Prompt` が取れる |

実測方法: `Invoke-CommandInDesktopPackage` でパッケージ文脈の Electron から `getMediaAccessStatus` を呼び、レジストリ値を Prompt / Deny に変えて比較（確認後 Allow に戻した）。

→ Electron API で全体設定を見たうえで、Store 版（`process.windowsStore`）のときだけレジストリも読む。

## 3. 方針（案 B）

1. main に `system:getMicrophoneAccess`（`'granted' | 'denied' | 'unknown'`）と `system:openMicrophoneSettings` を追加
   - PFN は `process.execPath` のインストールフォルダ名 `Name_Version_Arch_ResourceId_PublisherId` から `Name_PublisherId` を組み立てる（identity のハードコードを避ける）
   - `Allow` → granted、`Deny` / `Prompt` → denied（`Prompt` は同意ダイアログが出ないため実質拒否）
   - 読めない・キーが無い → unknown（録音は止めない）
2. 録音開始時、マイクを使う音源（microphone / mix / separate）なら確認し、denied なら開始せずにバナーで知らせる
3. バナーに「マイクの設定を開く」ボタン（Windows: `ms-settings:privacy-microphone`、mac: プライバシー設定のマイク）

## 4. 進捗

| ステップ | 状態 | メモ |
|---|---|---|
| 調査・原因特定 | 完了 | §1, §2 |
| main: 許可取得・設定を開く IPC | 完了 | `main/services/microphoneAccess.ts`, `main/ipc/system.ts`。パッケージ文脈から `reg query` で Prompt / Allow が読めることを実測 |
| renderer: 録音開始時の確認とバナーのボタン | 完了 | `RecordingContext`（`startErrorKind`）、`ConversationPane`（「マイクの設定を開く」） |
| テスト（unit） | 完了 | 694 件 pass、tsc / build OK |
| Store 版の実機確認 | 完了 | 2026-12-26 ユーザー確認。未許可時のバナー → 設定を開く → 許可後に録音できる。アイコンも KoeNote に置き換わった |
| 追加修正: 「両方」録音の初回 getDisplayMedia 失敗 | 完了 | 設定変更後の初回録音で `requires transient activation` エラー。マイク側の開始がエンジン接続を待つ間にユーザー操作の期限が切れていたため、PC 音声を先に開始する順に変更（`1f80b1a`）。実機で解消を確認 |

## 5. メモ

- テスト用 appx は同じバージョンでは上書きインストールできない。`BUILD_NUMBER=<n>` と `-c.appx.setBuildNumber=true` で 4 桁目を上げ、Windows SDK の signtool（`10.0.26100.0`）で `build/dev-cert.pfx` 署名する。electron-builder 同梱の signtool は appx 署名に失敗する
- appx のアセットは `build/appx/` に置く（`build/` 直下だと Electron 既定画像になる）
