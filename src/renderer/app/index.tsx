// global定義（webpack対応）
if (typeof (globalThis as any).global === 'undefined') {
  (globalThis as any).global = globalThis;
}

import React from 'react';
import { createRoot } from 'react-dom/client';
import './styles/fonts.css';
import App from '@renderer/app/App';
import { hasElectronAPI, ElectronApiMissingView } from '@renderer/app/startupGuard';
import { LoggerFactory, LogCategories } from '@renderer/shared/utils/LoggerFactory';

const logger = LoggerFactory.getLogger(LogCategories.APP);

// グローバルエラーハンドリング
window.addEventListener('error', (event) => {
  logger.error('Global Error:', event.error);
});

window.addEventListener('unhandledrejection', (event) => {
  logger.error('Unhandled Promise Rejection:', event.reason);
});

// Electronの環境チェック（SH-1: Fail-Fast。モックへのフォールバックは廃止）
const container = document.getElementById('root');
if (!container) {
  throw new Error('Root要素が見つかりません');
}

const root = createRoot(container);
if (!hasElectronAPI(window)) {
  logger.error('Electron API が利用できません。preload の読み込みに失敗した可能性があります。');
  root.render(<ElectronApiMissingView />);
} else {
  logger.info('Electron API が正常に読み込まれました');
  root.render(<App />);
}