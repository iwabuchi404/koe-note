import React from 'react'
import ConversationList from '@renderer/features/library/ConversationList'
import ConversationPane from '@renderer/features/conversation/ConversationPane'
import RecordsPane from '@renderer/features/conversation/RecordsPane'
import { ActiveConversationProvider } from '@renderer/features/conversation/ActiveConversationContext'

/**
 * メインレイアウト（3ペイン）
 * 左: 会話一覧 / 中央: 会話（主役・最も明るい面）/ 右: 記録
 * タブ機構は廃止。「選択中の会話」と「録音中か」だけで画面が決まる。
 * 中央・右が同じ会話データを共有するため ActiveConversationProvider で包む。
 */
const MainLayout: React.FC = () => {
  return (
    <div className="cols" data-testid="main-layout">
      <nav className="left" aria-label="会話一覧">
        <ConversationList />
      </nav>
      <ActiveConversationProvider>
        <main className="main">
          <ConversationPane />
        </main>
        <aside className="right" aria-label="記録">
          <RecordsPane />
        </aside>
      </ActiveConversationProvider>
    </div>
  )
}

export default MainLayout
