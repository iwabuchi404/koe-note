import React from 'react'

/**
 * 右ペイン: 記録（印を付けた発言の一覧＋まとめる）
 * 印のデータ連携と「まとめる」コピーは S6 で実装。
 */
const RecordsPane: React.FC = () => {
  return (
    <>
      <div className="rhead">
        <h3>記録</h3>
        <span className="n" data-testid="record-count" />
      </div>
      <div className="rbody">
        <p className="rempty">印を付けた発言がここに並びます</p>
      </div>
      <div className="rfoot">
        <button className="sum" data-testid="summarize" disabled>
          まとめる
        </button>
      </div>
    </>
  )
}

export default RecordsPane
