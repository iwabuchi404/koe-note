# speech-bin/

speech.cpp の実行バイナリ置き場。`speech.exe` 単体で動作します
（同梱の speech.dll は C API 利用者向けで本アプリでは不要）。

## 取得方法

```
npm run fetch:speech-bin
```

GitHub Releases (nyosegawa/speech.cpp) から
`speech-<ver>-windows-x64-vulkan.zip` をダウンロードして展開します。

手動配置でも可: GitHub Releases の zip から `speech.exe` だけ
このディレクトリに置いてください。

- 開発時: `<repo>/speech-bin/speech.exe` が自動解決されます
- パッケージ時: electron-builder の extraResources で
  `resources/speech-bin/speech.exe` に同梱されます
- モデルキャッシュ: `%LOCALAPPDATA%\speech.cpp\models`（ユーザー書き込み可）

macOS / Linux 版バイナリは未検証（現状 Windows のみ）。
