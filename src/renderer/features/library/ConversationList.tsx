import React from 'react'

/**
 * 左ペイン: 会話一覧
 * v2 セッション＋旧形式ファイルを日付グループで表示する。
 * 一覧データの接続は S3 で実装。
 */
const ConversationList: React.FC = () => {
  return (
    <>
      <div className="search" data-testid="conversation-search">
        <input
          className="search-input"
          type="search"
          placeholder="会話を検索"
          aria-label="会話を検索"
          disabled
        />
      </div>
      <div className="list" data-testid="conversation-list" />
    </>
  )
}

export default ConversationList
