# TTS フィクスチャ（音声読み上げ → 文字起こし精度検証用）

このディレクトリのテキストを TTS で音声化し、生成した音声を
`tests/fixtures/tts-audio/` に `<id>.mp3`（または `.wav`）として置く。
音声は post 文字起こし経路（mp3 → 16kHz WAV 変換含む）にそのまま流せるので、
スピーカー再生 → 録音という劣化のある経路は不要。

## 推奨 TTS サービス（無料・自然さ順）

| サービス | 自然さ | 手軽さ | 備考 |
|---|---|---|---|
| **edge-tts**（推奨） | ◎ 神経音声 | `pip install edge-tts` | APIキー不要・無制限・mp3 直接出力。日本語は `ja-JP-NanamiNeural`（女）/ `ja-JP-KeitaNeural`（男）が自然 |
| **VOICEVOX** | ○ | インストール要 | 完全無料・オフライン・文字数無制限。WAV 書き出し。HTTP API があるため将来 CI 自動化も可能 |
| **音読さん（Ondoku）** | ○ | ブラウザのみ | インストール不要。未登録 1,000字/月、登録で 5,000字/月 |
| Google Cloud TTS | ◎ | アカウント要 | 月400万文字まで無料枠（Standard/WaveNet） |

### edge-tts での生成例（推奨手順）

```bash
pip install edge-tts   # または pipx install edge-tts

cd tests/fixtures
for f in tts-texts/0*.txt; do
  id=$(basename "$f" .txt)
  edge-tts --voice ja-JP-NanamiNeural --file "$f" --write-media "tts-audio/${id}.mp3"
done
```

- 声は `ja-JP-NanamiNeural` を推奨（最も平坦で認識されやすい）。
  男性声も試すなら `ja-JP-KeitaNeural` で `--rate` を変えた別セットにする
- **速度はデフォルト（+0%）のまま**にすること
- エフェクト・BGM・エコーは一切かけない

### VOICEVOX の場合

キャラクターは「ずんだもん（ノーマル）」「四国めたん（ノーマル）」等が標準的。
速度 1.0・抑揚デフォルトで WAV 書き出し → `tts-audio/<id>.wav`。

## ファイル対応

| テキスト | 音声出力先 |
|---|---|
| `tts-texts/01-daily.txt` | `tts-audio/01-daily.mp3` |
| … | … |

## 検証方針（後続作業）

1. 生成音声をライブラリに登録 → post 文字起こし（Kotoba-Whisper / speech.cpp 各モデル）
2. transcript 全文を連結し、**正規化後 CER**（文字誤り率）で比較
   - 正規化: NFKC・句読点/空白除去・漢数字→算用数字・大文字小文字統一・英語→カタカナ等価変換
3. `manifest.json` の `expectedCER` を合否閾値に使う
   - `07-homophone` / `08-colloquial` は意図的に厳しいストレスケース（合格ラインは緩い）
4. エンジン横断比較（kotoba-whisper vs parakeet vs qwen3）にもそのまま使える

生成した音声ファイルは小さい（各 50〜200KB 程度）ため、
再現性のため `tts-audio/` もコミット推奨。
