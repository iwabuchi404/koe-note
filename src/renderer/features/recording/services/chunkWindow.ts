/** 一覧に表示する最大件数。これを超える分は「最新N件」とだけ表示する */
export const MAX_VISIBLE_CHUNKS = 200

/**
 * 最新 MAX_VISIBLE_CHUNKS 件だけを取り出す。
 * 録音中は新しいチャンクが末尾に追加されるため、末尾を新しい順として扱う。
 * （旧 ChunkViews コンポーネントから分離した純粋ロジック）
 */
export function selectVisibleChunks<T>(chunks: T[]): T[] {
  if (chunks.length <= MAX_VISIBLE_CHUNKS) {
    return chunks
  }
  return chunks.slice(chunks.length - MAX_VISIBLE_CHUNKS)
}

/** 省略された件数を返す */
export function countHiddenChunks<T>(chunks: T[]): number {
  return Math.max(0, chunks.length - MAX_VISIBLE_CHUNKS)
}
