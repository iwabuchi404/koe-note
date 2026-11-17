/**
 * ASR 精度検証用のテキスト正規化・CER 計算
 *
 * 日本語 ASR の出力は表記揺れが大きい（漢数字/算用数字、全半角、句読点の有無）。
 * 「発音として合っているか」を測るため、比較前に以下を正規化する:
 *   - 漢数字列（千八百・十二・一兆二億 等）→ 算用数字
 *   - NFKC 正規化（全角英数→半角、半角カナ→全角カナ）
 *   - 小文字化
 *   - 句読点・記号・空白の除去
 */

const KANJI_DIGITS: Record<string, number> = {
  '〇': 0, '零': 0, '一': 1, '二': 2, '三': 3, '四': 4,
  '五': 5, '六': 6, '七': 7, '八': 8, '九': 9
}
const SMALL_UNITS: Record<string, number> = { '十': 10, '百': 100, '千': 1000 }
const BIG_UNITS: Record<string, number> = { '万': 1e4, '億': 1e8, '兆': 1e12 }

/** 「十/百/千」のみで構成される部分を数値化（解釈不能なら null） */
function kanjiSection(s: string): number | null {
  let total = 0
  let current = 0
  for (const ch of s) {
    if (ch in KANJI_DIGITS) {
      current = KANJI_DIGITS[ch]
      continue
    }
    const unit = SMALL_UNITS[ch]
    if (!unit) return null
    total += (current || 1) * unit
    current = 0
  }
  return total + current
}

/** 「千八百」「十二」「一兆二億三万」等の漢数字列を算用数字に変換 */
export function kanjiToArabic(text: string): string {
  return text.replace(/[〇零一二三四五六七八九十百千万億兆]+/g, (run) => {
    let result = 0
    let section = ''
    for (const ch of run) {
      const big = BIG_UNITS[ch]
      if (big) {
        const n = section ? kanjiSection(section) : 1
        if (n === null) return run
        result += n * big
        section = ''
      } else {
        section += ch
      }
    }
    if (section) {
      const n = kanjiSection(section)
      if (n === null) return run
      result += n
    }
    return String(result)
  })
}

/** CER 比較用の正規化 */
export function normalizeForCER(text: string): string {
  return kanjiToArabic(text)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\p{S}\s]/gu, '')
}

/** 文字単位 Levenshtein 距離 */
export function levenshtein(a: string, b: string): number {
  const n = b.length
  let prev = Array.from({ length: n + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      )
    }
    prev = cur
  }
  return prev[n]
}

/** 正規化後の文字誤り率（0.0 = 完全一致） */
export function charErrorRate(gold: string, hypothesis: string): number {
  const g = normalizeForCER(gold)
  const h = normalizeForCER(hypothesis)
  if (g.length === 0) return 0
  return levenshtein(g, h) / g.length
}
