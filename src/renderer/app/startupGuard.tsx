/**
 * startupGuard - 起動時の Electron API 存在チェック（SH-1）
 *
 * window.electronAPI は preload が成功したときだけ定義される。
 * 無い場合はモックへフォールバックせず Fail-Fast のエラー画面を出す
 * （以前は MockElectronAPI が黙って差し込まれ、録音・送信が成功に見えるのに
 * 文字起こしが一切返らないサイレント障害の原因になっていた）。
 */
import React from 'react'

/** window.electronAPI の存在判定（テスト用に win を注入可能） */
export function hasElectronAPI(win: { electronAPI?: unknown } = window): boolean {
  return win.electronAPI !== undefined && win.electronAPI !== null
}

/**
 * window.electronAPI が未定義のときに表示するエラー画面。
 * preload の読み込み失敗 or Electron 外で開かれた場合に出る。
 */
export const ElectronApiMissingView: React.FC = () => {
  return (
    <div
      data-testid="electron-api-missing"
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        height: '100vh',
        backgroundColor: '#f1f0eb',
        color: '#28282a',
        fontFamily: "'IBM Plex Sans JP', sans-serif",
        padding: '24px',
        textAlign: 'center'
      }}
    >
      <h1 style={{ fontSize: '18px', fontWeight: 600, marginBottom: '12px' }}>
        Electron との接続初期化に失敗しました
      </h1>
      <p style={{ fontSize: '13px', lineHeight: 1.8, maxWidth: '420px', marginBottom: '24px' }}>
        preload スクリプトの読み込みに失敗したか、Electron アプリ外で開かれています。
        再読み込みするかアプリを再起動してください。
      </p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        style={{
          padding: '8px 24px',
          fontSize: '13px',
          fontFamily: 'inherit',
          color: '#fff',
          backgroundColor: '#1d8070',
          border: 'none',
          borderRadius: '4px',
          cursor: 'pointer'
        }}
      >
        再読み込み
      </button>
    </div>
  )
}
