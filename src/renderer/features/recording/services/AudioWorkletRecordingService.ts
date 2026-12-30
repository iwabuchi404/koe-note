/**
 * AudioWorkletRecordingService
 * 
 * AudioWorklet + lamejsによるリアルタイムMP3エンコード録音システム
 * MediaRecorder APIを完全に排除し、安定したチャンク生成を実現
 */

// lamejsのメンテ済みフォーク（ESM/CJS 両対応。旧 lamejs の index.js は
// バンドル前提の暗黙グローバル依存で壊れていた）
import { Mp3Encoder } from '@breezystack/lamejs'

import { LoggerFactory, LogCategories } from '@renderer/shared/utils/LoggerFactory'
import { IpcTranscriptionEngine } from './IpcTranscriptionEngine';
import type {
  ChunkTranscriptionResult,
  ChunkTranscriptionProgress
} from '@shared/types';
import { AudioMixingService, MixingConfig } from './AudioMixingService';
import { resampleFloat32 } from '@shared/audioFormat';
import { captureDesktopAudioStream, toUserFacingDesktopAudioError } from './desktopAudioSource';
import {
  SilenceChunkDetector,
  type ChunkBoundaryDetector,
  type SilenceDetectConfig
} from '@shared/silenceDetect';

const logger = LoggerFactory.getLogger(LogCategories.SERVICE_RECORDING)

export interface AudioSourceConfig {
  type: 'microphone' | 'desktop' | 'mix';
  deviceId?: string;
  desktopSourceId?: string;
}

/**
 * チャンク分割モード設定（SD-2）
 * - bytes: 従来のバイト閾値分割（後方互換）
 * - silence: 無音検出による可変長分割。detector 差し替え可能
 */
export type ChunkingConfig =
  | { mode: 'bytes'; thresholdBytes: number }
  | { mode: 'silence'; detector?: ChunkBoundaryDetector; config?: Partial<SilenceDetectConfig> };

export interface ChunkReadyEvent {
  chunk: Blob;
  chunkNumber: number;
  timestamp: number;
  size: number;
  /**
   * キャプチャした実フレーム数から求めた長さ（秒）。
   * エンコード後のバイト数からの逆算（ヘッダ混入・CBR 丸め）より正確。
   */
  durationSeconds?: number;
}

export interface RecordingStats {
  duration: number;
  chunksGenerated: number;
  totalDataSize: number;
  currentBitrate: number;
  processedSamples: number;
  audioLevel: number; // 0.0-1.0 の音量レベル
}

export interface TranscriptionConfig {
  enabled: boolean;
  serverUrl?: string;
  language?: string;
  /** 複数ライブ接続時の識別子（= 音声ソース ID。単一録音では未指定でよい） */
  connectionId?: string;
  /** 文字起こしエンジン（現在は 'speech.cpp' 固定） */
  engine?: string;
  /** 使用モデル（エンジンごとのモデル ID） */
  model?: string;
}

export class AudioWorkletRecordingService {
  private audioContext: AudioContext | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private stream: MediaStream | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  
  // MP3エンコーダー
  // 初期化失敗時は isWavFallback マーカーのみのオブジェクトを入れ、
  // 以降の処理を WAV 直書きへ回す（isWavOutput 参照）
  private mp3Encoder: Mp3Encoder | { isWavFallback: true; [key: string]: unknown } | null = null;
  private mp3Buffer: Int8Array[] = [];
  // emit 済みチャンク Blob の参照（stop() で最終結合ファイルを返すために保持。
  // Blob は遅延評価なので参照保持のメモリコストは実質ゼロ）
  private emittedChunks: Blob[] = [];
  private chunkSizeThreshold: number = 64 * 1024; // 64KB（文字起こし送信を考慮してサイズを縮小）
  // SD-2: チャンク分割モード。'silence' 時は chunkDetector で切断位置を決める
  private chunkingMode: 'bytes' | 'silence' = 'bytes';
  private chunkDetector: ChunkBoundaryDetector | null = null;
  
  // 録音状態
  private isRecording: boolean = false;
  private recordingStartTime: number = 0;
  private chunkCount: number = 0;
  private totalDataSize: number = 0;
  private processedSamples: number = 0;
  /** 未フラッシュ分のフレーム数（モノラル・出力レート基準） */
  private pendingChunkFrames: number = 0;
  
  // コールバック
  private onChunkReady: (event: ChunkReadyEvent) => void;
  private onError: (error: Error) => void;
  private onStatsUpdate: (stats: RecordingStats) => void;
  private onChunkTranscriptionResult?: (result: ChunkTranscriptionResult) => void;
  private onChunkTranscriptionProgress?: (progress: ChunkTranscriptionProgress) => void;
  
  // 文字起こし機能
  private transcriptionService: IpcTranscriptionEngine | null = null;
  private transcriptionConfig: TranscriptionConfig | null = null;
  /**
   * エンジン接続完了前に生成されたチャンクの保持キュー。
   * エンジン起動（数秒）の間も録音が流れるため、接続できるまで
   * 送信を保留して冒頭の文字起こし欠落を防ぐ。接続後に順番どおり送る
   */
  private pendingTranscriptionChunks: ChunkReadyEvent[] = [];
  private readonly awaitingResults = new Set<number>();
  private onDrained?: () => void;
  private transcriptionPumpRunning: boolean = false;
  /** 初回接続試行の状態。connecting の間だけチャンクを保持する */
  private transcriptionStartupPhase: 'idle' | 'connecting' | 'done' = 'idle';
  /**
   * 非ブロッキングで走らせた初期化の完了プロミス。
   * 停止時はこれを待ってから切断する（起動中エンジンの接続が
   * 停止後に残ったり、同じ connectionId で再起動した録音の
   * 接続を巻き込んだりしないようにするため）
   */
  private transcriptionInitPromise: Promise<void> | null = null;
  
  // 統計更新タイマー
  private statsTimer: NodeJS.Timeout | null = null;
  
  // 音量レベル解析
  private analyserNode: AnalyserNode | null = null;
  private audioLevelData: Uint8Array | null = null;
  private currentAudioLevel: number = 0;

  // ミックス録音サービス
  private audioMixingService: AudioMixingService | null = null;

  // 出力フォーマット（'wav' 選択時は lamejs を介さず PCM を直接書き出す）
  private outputFormat: 'mp3' | 'wav' = 'mp3';
  private wavSampleRate: number = 44100;

  constructor(
    onChunkReadyCallback: (event: ChunkReadyEvent) => void,
    onErrorCallback?: (error: Error) => void,
    onStatsUpdateCallback?: (stats: RecordingStats) => void,
    onTranscriptionResultCallback?: (result: ChunkTranscriptionResult) => void,
    onTranscriptionProgressCallback?: (progress: ChunkTranscriptionProgress) => void
  ) {
    this.onChunkReady = onChunkReadyCallback;
    this.onError = onErrorCallback || ((error) => logger.error('🎵 録音エラー:', error));
    this.onStatsUpdate = onStatsUpdateCallback || (() => {});
    this.onChunkTranscriptionResult = onTranscriptionResultCallback;
    this.onChunkTranscriptionProgress = onTranscriptionProgressCallback;
  }

  /**
   * 出力フォーマット設定（start 前に呼ぶこと）
   *
   * 'wav' を選ぶと lamejs を使わず PCM を直接 WAV に書き出す。
   * wavSampleRate は worklet から来る PCM（audioContext レート）を
   * このレートへリサンプルして WAV ヘッダに使う。
   */
  setOutputFormat(format: 'mp3' | 'wav', wavSampleRate: number = 44100): void {
    this.outputFormat = format;
    this.wavSampleRate = wavSampleRate;
  }

  /** WAV 出力かどうか（明示選択 + lamejs 失敗時フォールバックの両方） */
  private isWavOutput(): boolean {
    return (
      this.outputFormat === 'wav' ||
      (this.mp3Encoder !== null &&
        'isWavFallback' in this.mp3Encoder &&
        this.mp3Encoder.isWavFallback === true)
    );
  }

  /** WAV ヘッダに書く実サンプルレート */
  private effectiveWavSampleRate(): number {
    return this.outputFormat === 'wav'
      ? this.wavSampleRate
      : (this.audioContext?.sampleRate ?? 44100);
  }

  /**
   * 文字起こし設定
   */
  setTranscriptionConfig(config: TranscriptionConfig): void {
    this.transcriptionConfig = config;
    logger.debug('🎵 文字起こし設定更新:', config);
  }

  /**
   * 録音開始（音声ソース設定付き）
   */
  async startWithConfig(config: AudioSourceConfig): Promise<void> {
    try {
      logger.debug('🎵 AudioWorkletRecordingService: 録音開始', config);
      
      // 音声ストリーム取得
      const stream = await this.getAudioStream(config);
      await this.start(stream);
      
    } catch (error) {
      this.onError(error as Error);
      throw error;
    }
  }

  /**
   * 音声ストリーム取得
   */
  private async getAudioStream(config: AudioSourceConfig): Promise<MediaStream> {
    logger.debug('🎵 音声ストリーム取得開始:', config.type);

    switch (config.type) {
      case 'microphone':
        try {
          logger.debug('🎤 マイクロフォン音声取得を開始');
          
          const micStream = await navigator.mediaDevices.getUserMedia({
            audio: {
              deviceId: config.deviceId ? { exact: config.deviceId } : undefined,
              echoCancellation: false,
              noiseSuppression: false,
              autoGainControl: false,
              sampleRate: 44100,
              channelCount: 1 // モノラル
            },
            video: false
          });
          
          logger.debug('🎤 マイクロフォンストリーム取得成功');
          return micStream;
          
        } catch (error) {
          if (error instanceof Error) {
            if (error.name === 'AbortError' || error.message.includes('aborted')) {
              throw new Error('マイクロフォンアクセスがキャンセルされました。ブラウザダイアログで「許可」をクリックしてください。');
            } else if (error.name === 'NotAllowedError') {
              throw new Error('マイクロフォンアクセスが拒否されました。ブラウザ設定でマイクロフォンを許可してください。');
            } else if (error.name === 'NotFoundError') {
              throw new Error('マイクロフォンデバイスが見つかりません。マイクが接続されているか確認してください。');
            }
          }
          throw error;
        }

      case 'desktop':
        try {
          logger.debug('デスクトップ音声取得を開始（画面共有ダイアログが表示されます）');

          const desktopStream = await captureDesktopAudioStream();
          const audioTracks = desktopStream.getAudioTracks();

          logger.debug('デスクトップストリーム取得成功', { audioTracks: audioTracks.length });
          return desktopStream;

        } catch (error) {
          throw toUserFacingDesktopAudioError(error);
        }

      case 'mix':
        try {
          logger.debug('🎧 マイク＋デスクトップミックス録音開始');
          
          // AudioMixingServiceを使用してミックスストリームを作成
          if (!this.audioMixingService) {
            this.audioMixingService = new AudioMixingService();
          }
          
          const mixingConfig: MixingConfig = {
            enableMicrophone: true,
            enableDesktop: true,
            microphoneDeviceId: config.deviceId,
            desktopSourceId: config.desktopSourceId,
            microphoneGain: 0.7,
            desktopGain: 0.7
          };
          
          const mixedStream = await this.audioMixingService.createMixedStream(mixingConfig);
          logger.debug('🎧 ミックスストリーム作成完了:', {
            audioTracks: mixedStream.getAudioTracks().length,
            videoTracks: mixedStream.getVideoTracks().length
          });
          
          return mixedStream;
          
        } catch (error) {
          logger.error('❌ ミックス録音エラー:', error);
          // フォールバック: マイクのみで録音
          logger.warn('🎵 ミックス録音に失敗、マイクのみで録音を継続します');
          return await navigator.mediaDevices.getUserMedia({
            audio: {
              deviceId: config.deviceId ? { exact: config.deviceId } : undefined,
              echoCancellation: false,
              noiseSuppression: false,
              autoGainControl: false,
              sampleRate: 44100,
              channelCount: 1
            },
            video: false
          });
        }

      default:
        throw new Error(`未対応の音声ソースタイプ: ${config.type}`);
    }
  }

  /**
   * 録音開始（メインロジック）
   */
  async start(stream: MediaStream): Promise<void> {
    try {
      logger.debug('🎵 AudioWorkletRecordingService: 録音初期化開始');
      
      // AudioContext初期化
      this.audioContext = new AudioContext({
        sampleRate: 44100,
        latencyHint: 'interactive'
      });
      
      logger.debug('🎵 AudioContext作成完了:', {
        sampleRate: this.audioContext.sampleRate,
        state: this.audioContext.state
      });

      // AudioWorkletを登録（inline形式で埋め込み）
      const workletCode = this.createPCMProcessorCode();
      const blob = new Blob([workletCode], { type: 'application/javascript' });
      const workletUrl = URL.createObjectURL(blob);
      
      try {
        await this.audioContext.audioWorklet.addModule(workletUrl);
        logger.debug('🎵 AudioWorklet モジュール登録完了');
      } finally {
        URL.revokeObjectURL(workletUrl);
      }

      // AudioWorkletNode作成
      this.workletNode = new AudioWorkletNode(this.audioContext, 'pcm-processor');
      
      // WorkletNodeからのメッセージ処理
      this.workletNode.port.onmessage = (event) => {
        this.handleWorkletMessage(event.data);
      };
      
      logger.debug('🎵 AudioWorkletNode作成完了');

      // 音声ストリームをAudioWorkletに接続
      this.stream = stream;
      this.sourceNode = this.audioContext.createMediaStreamSource(stream);
      
      // 音量レベル解析用AnalyserNode作成
      this.analyserNode = this.audioContext.createAnalyser();
      this.analyserNode.fftSize = 256;
      this.audioLevelData = new Uint8Array(this.analyserNode.frequencyBinCount);
      
      // 接続: SourceNode -> AnalyserNode -> WorkletNode
      this.sourceNode.connect(this.analyserNode);
      this.analyserNode.connect(this.workletNode);
      
      logger.debug('🎵 音声ストリーム接続完了');

      // MP3エンコーダー初期化
      this.initializeMp3Encoder();
      
      // 録音状態初期化
      this.isRecording = true;
      this.recordingStartTime = Date.now();
      this.chunkCount = 0;
      this.totalDataSize = 0;
      this.processedSamples = 0;
      this.mp3Buffer = [];
      this.emittedChunks = [];
      this.pendingChunkFrames = 0;
      // SD-2: 無音検出の蓄積・ノイズフロアを初期化して録音ごとに独立させる
      this.chunkDetector?.reset();
      
      // 統計更新開始
      this.startStatsUpdates();
      
      // 音量レベル更新開始
      this.startAudioLevelUpdates();
      
      // 文字起こし機能の初期化（エンジン起動は数秒かかるため待たない）。
      // 接続完了までに生成されたチャンクはキューに保持され、
      // 接続後に順番どおり送信される（録音冒頭の欠落防止）
      if (this.transcriptionConfig?.enabled) {
        this.transcriptionStartupPhase = 'connecting';
        this.transcriptionInitPromise = this.initializeTranscriptionService();
      }
      
      logger.debug('🎵 AudioWorkletRecordingService: 録音開始完了');
      
    } catch (error) {
      logger.error('🎵 録音開始エラー:', error);
      await this.cleanup();
      throw error;
    }
  }

  /**
   * PCMProcessorWorkletのコードを生成
   */
  private createPCMProcessorCode(): string {
    return `
      /**
       * PCMProcessorWorklet - AudioWorkletProcessorベースのPCMデータ取得
       */
      class PCMProcessorWorklet extends AudioWorkletProcessor {
        constructor() {
          super();
          this.processCount = 0;
          this.lastReportTime = 0;
        }

        process(inputs, outputs, parameters) {
          const input = inputs[0];
          
          if (!input || input.length === 0) {
            return true;
          }

          const channelData = input[0];
          
          if (!channelData || channelData.length === 0) {
            return true;
          }

          try {
            // PCMデータをメインスレッドに送信
            this.port.postMessage({
              type: 'pcm-data',
              data: channelData,
              sampleRate: sampleRate,
              timestamp: currentTime,
              frameCount: channelData.length
            });

            this.processCount++;

            // 1秒ごとに処理統計をレポート
            if (currentTime - this.lastReportTime >= 1.0) {
              this.port.postMessage({
                type: 'stats',
                processCount: this.processCount,
                sampleRate: sampleRate,
                timestamp: currentTime
              });
              this.lastReportTime = currentTime;
            }

          } catch (error) {
            this.port.postMessage({
              type: 'error',
              message: error.message,
              timestamp: currentTime
            });
          }

          return true;
        }
      }

      // AudioWorkletProcessorとして登録
      registerProcessor('pcm-processor', PCMProcessorWorklet);
    `;
  }

  /**
   * 文字起こしサービス初期化
   */
  private async initializeTranscriptionService(): Promise<void> {
    if (!this.transcriptionConfig?.enabled) {
      logger.debug('🎵 文字起こし機能は無効です');
      return;
    }

    try {
      logger.debug('🎵 文字起こしサービス初期化開始');
      
      const serverUrl = this.transcriptionConfig.serverUrl || 'ws://localhost:8770';
      
      this.transcriptionService = new IpcTranscriptionEngine(serverUrl, {
        onConnectionChange: (connected) => {
          logger.debug('🎵 文字起こしサーバー接続状態:', connected);
        },
        onChunkTranscriptionResult: (result) => {
          logger.debug('🎵 文字起こし結果受信:', result.text);
          this.onChunkTranscriptionResult?.(result);
          this.finishTranscription(result.chunkNumber);
        },
        onChunkTranscriptionProgress: (progress) => {
          logger.debug('🎵 文字起こし進捗:', progress.status);
          this.onChunkTranscriptionProgress?.(progress);
          if (progress.status === 'failed') this.finishTranscription(progress.chunkNumber);
        },
        onError: (error) => {
          logger.error('🎵 文字起こしエラー:', error);
          this.onError(new Error(`文字起こしエラー: ${error}`));
        }
      }, this.transcriptionConfig.language, this.transcriptionConfig.connectionId, {
        engine: this.transcriptionConfig.engine,
        model: this.transcriptionConfig.model
      });

      // サーバーに接続
      const connected = await this.transcriptionService.connect();
      this.transcriptionStartupPhase = 'done';
      if (connected) {
        logger.debug('🎵 文字起こしサービス初期化完了');
      } else {
        logger.warn('🎵 文字起こしサーバーへの接続に失敗');
        // 接続失敗時は1度だけ通知する（チャンクごとのエラー表示はしない）
        this.onError(new Error('文字起こしエラー: サーバーに接続できませんでした'));
      }

      // 保持していたチャンクを順番どおり送信する
      // （接続失敗時はポンプがそのまま破棄する）
      void this.pumpTranscriptionQueue();

    } catch (error) {
      logger.error('🎵 文字起こしサービス初期化エラー:', error);
      this.transcriptionStartupPhase = 'done';
      this.transcriptionService = null;
      // 初期化に失敗した場合は保持チャンクを破棄して1度だけ通知する
      this.pendingTranscriptionChunks = [];
      this.onError(new Error('文字起こしエラー: サービスの初期化に失敗しました'));
    }
  }

  /**
   * MP3エンコーダー初期化（lamejsグローバル変数使用）
   */
  private initializeMp3Encoder(): void {
    try {
      logger.debug('🎵 MP3エンコーダー初期化開始');

      // モノラル、44.1kHz、128kbps
      this.mp3Encoder = new Mp3Encoder(1, 44100, 128);
      logger.debug('🎵 MP3エンコーダー初期化完了');
      
    } catch (error) {
      logger.error('🎵 MP3エンコーダー初期化エラー:', error);
      
      // エラー時はフォールバック（WAV形式）
      logger.warn('🎵 MP3エンコーダー初期化失敗、WAV形式にフォールバック');
      this.mp3Encoder = {
        isWavFallback: true,
        initialized: true,
        sampleRate: 44100,
        channels: 1
      };
    }
  }

  /**
   * AudioWorkletからのメッセージ処理
   */
  private handleWorkletMessage(data: any): void {
    try {
      switch (data.type) {
        case 'pcm-data':
          this.processPcmData(data.data, data.frameCount);
          break;
          
        case 'stats':
          // Worklet側の統計情報（デバッグ用）
          logger.debug('🎵 Worklet統計:', data);
          break;
          
        case 'error':
          logger.error('🎵 Workletエラー:', data.message);
          this.onError(new Error(`AudioWorkletエラー: ${data.message}`));
          break;
          
        default:
          logger.warn('🎵 未知のWorkletメッセージ:', data.type);
      }
    } catch (error) {
      logger.error('🎵 Workletメッセージ処理エラー:', error);
      this.onError(error as Error);
    }
  }

  /**
   * PCMデータ処理・MP3エンコード
   */
  private processPcmData(pcmData: Float32Array, frameCount: number): void {
    if (!this.mp3Encoder || !this.isRecording) {
      return;
    }

    try {
      // Float32ArrayをInt16Arrayに変換（MP3エンコード用）
      const int16Data = new Int16Array(frameCount);
      for (let i = 0; i < frameCount; i++) {
        // Float32 (-1.0 to 1.0) を Int16 (-32768 to 32767) に変換
        const sample = Math.max(-1, Math.min(1, pcmData[i]));
        int16Data[i] = sample * 32767;
      }

      // MP3エンコーダーの種類に応じて処理を分岐
      if (this.isWavOutput()) {
        // WAV出力：PCMデータを直接保存
        // 明示 WAV 選択時は設定レートへリサンプルしてから格納する
        const wavData = this.outputFormat === 'wav'
          ? resampleFloat32(pcmData, this.audioContext?.sampleRate ?? 44100, this.wavSampleRate)
          : pcmData;
        const wavInt16 = new Int16Array(wavData.length);
        for (let i = 0; i < wavData.length; i++) {
          const sample = Math.max(-1, Math.min(1, wavData[i]));
          wavInt16[i] = sample * 32767;
        }
        const pcmBuffer = new Int8Array(wavInt16.buffer);
        this.mp3Buffer.push(pcmBuffer);
        this.totalDataSize += pcmBuffer.length;
        // WAV: 出力レート基準のフレーム数（リサンプル後の長さ）
        this.pendingChunkFrames += wavInt16.length;
      } else {
        // lamejsでMP3エンコード
        // （フォールバック時は isWavOutput() 側に流れるためここでは実エンコーダー）
        if (this.mp3Encoder !== null && !('isWavFallback' in this.mp3Encoder)) {
          const mp3buf = this.mp3Encoder.encodeBuffer(int16Data);
          if (mp3buf && mp3buf.length > 0) {
            // エンコード結果をバッファに追加
            this.mp3Buffer.push(new Int8Array(mp3buf));
            this.totalDataSize += mp3buf.length;
          }
        }
        // MP3: 入力（デバイスレート・モノラル）のフレーム数
        this.pendingChunkFrames += int16Data.length;
      }

      this.processedSamples += frameCount;

      // チャンクサイズチェック（SD-2: モードで分岐）
      if (this.chunkingMode === 'silence' && this.chunkDetector) {
        // リサンプル前の生 PCM を入力レートで検出器へ渡す
        const inputSampleRate = this.audioContext?.sampleRate ?? 44100;
        const decision = this.chunkDetector.processFrame(pcmData, inputSampleRate);
        if (decision.shouldFlush && this.mp3Buffer.length > 0) {
          logger.debug('🎵 無音切りチャンク分割:', {
            reason: decision.reason,
            duration: decision.chunkDurationSeconds.toFixed(2),
            noiseFloor: decision.noiseFloor.toFixed(4)
          });
          this.flushChunk();
        }
      } else {
        this.checkAndFlushChunk();
      }
      
    } catch (error) {
      logger.error('🎵 PCMデータ処理エラー:', error);
      this.onError(error as Error);
    }
  }

  /**
   * WAV ヘッダ（44バイト）を生成する
   *
   * 明示 WAV 選択時はリサンプル後の設定レート、
   * フォールバック時は AudioContext の実レートをヘッダに書く。
   */
  private buildWavHeader(totalPcmSize: number): Uint8Array {
    const sampleRate = this.effectiveWavSampleRate();
    const channels = 1;
    const bitsPerSample = 16;
    const headerSize = 44;
    const fileSize = headerSize + totalPcmSize - 8;

    const wavHeader = new ArrayBuffer(headerSize);
    const view = new DataView(wavHeader);

    const writeString = (offset: number, str: string) => {
      for (let i = 0; i < str.length; i++) {
        view.setUint8(offset + i, str.charCodeAt(i));
      }
    };

    writeString(0, 'RIFF');
    view.setUint32(4, fileSize, true);
    writeString(8, 'WAVE');

    // fmtチャンク
    writeString(12, 'fmt ');
    view.setUint32(16, 16, true); // fmtチャンクサイズ
    view.setUint16(20, 1, true);  // PCMフォーマット
    view.setUint16(22, channels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * channels * bitsPerSample / 8, true); // バイトレート
    view.setUint16(32, channels * bitsPerSample / 8, true); // ブロックアライン
    view.setUint16(34, bitsPerSample, true);

    // dataチャンク
    writeString(36, 'data');
    view.setUint32(40, totalPcmSize, true);

    return new Uint8Array(wavHeader);
  }

  /**
   * PCMデータからWAVファイルを作成
   */
  private createWavBlob(pcmBuffers: Int8Array[]): Blob {
    try {
      const totalPcmSize = pcmBuffers.reduce((sum, buffer) => sum + buffer.length, 0);
      return new Blob([this.buildWavHeader(totalPcmSize), ...pcmBuffers], { type: 'audio/wav' });
    } catch (error) {
      logger.error('🎵 WAVファイル作成エラー:', error);
      // エラー時はPCMデータをそのまま返す
      return new Blob(pcmBuffers, { type: 'audio/pcm' });
    }
  }

  /**
   * 出力済み WAV チャンク群を1つの WAV ファイルに結合する
   *
   * 各チャンクは 44 バイトの RIFF ヘッダを持つため、先頭ヘッダを剥がして
   * PCM だけを連結し、総サイズを反映した新しいヘッダを付け直す。
   * RIFF シグネチャを持たない Blob（audio/pcm フォールバック等）は
   * ヘッダなしと見なして全体を PCM として扱う。
   */
  private async combineWavChunks(chunks: Blob[]): Promise<Blob> {
    const HEADER_SIZE = 44;
    const parts: ArrayBuffer[] = [];
    for (const chunk of chunks) {
      const buffer = await chunk.arrayBuffer();
      const head = new Uint8Array(buffer, 0, Math.min(4, buffer.byteLength));
      const isRiff =
        head.length === 4 &&
        head[0] === 0x52 && // 'R'
        head[1] === 0x49 && // 'I'
        head[2] === 0x46 && // 'F'
        head[3] === 0x46;   // 'F'
      parts.push(buffer.slice(isRiff ? HEADER_SIZE : 0));
    }
    const totalPcmSize = parts.reduce((sum, part) => sum + part.byteLength, 0);
    return new Blob([this.buildWavHeader(totalPcmSize), ...parts], { type: 'audio/wav' });
  }

  /**
   * チャンクサイズチェック・フラッシュ
   */
  private checkAndFlushChunk(): void {
    // バッファサイズを計算
    const currentBufferSize = this.mp3Buffer.reduce((total, chunk) => total + chunk.length, 0);
    
    if (currentBufferSize >= this.chunkSizeThreshold) {
      this.flushChunk();
    }
  }

  /**
   * チャンクフラッシュ（Blob生成・コールバック呼び出し）
   */
  private flushChunk(): void {
    if (this.mp3Buffer.length === 0) {
      return;
    }

    try {
      // MP3またはWAVチャンクをBlobとして生成
      let chunkBlob: Blob;
      
      if (this.isWavOutput()) {
        // WAV出力（明示選択 or lamejs 失敗フォールバック）
        chunkBlob = this.createWavBlob(this.mp3Buffer);
      } else {
        // MP3エンコード
        chunkBlob = new Blob(this.mp3Buffer, { type: 'audio/mp3' });
      }
      
      this.chunkCount++;

      // 実フレーム数から正確な長さを算出する
      // （エンコード後バイト数の逆算は WAV ヘッダ混入・CBR 丸めでずれる）
      const outputRate = this.isWavOutput()
        ? this.effectiveWavSampleRate()
        : (this.audioContext?.sampleRate ?? 44100);
      const durationSeconds = outputRate > 0 ? this.pendingChunkFrames / outputRate : undefined;

      // チャンクイベント発火
      const chunkEvent: ChunkReadyEvent = {
        chunk: chunkBlob,
        chunkNumber: this.chunkCount,
        timestamp: Date.now(),
        size: chunkBlob.size,
        durationSeconds
      };
      
      logger.debug('🎵 チャンク生成完了:', {
        chunkNumber: this.chunkCount,
        size: chunkBlob.size,
        bufferChunks: this.mp3Buffer.length
      });
      
      // バッファはコールバック呼び出しの前に切り離す。
      // コールバック内で停止処理（保持上限による自動停止など）が同期的に
      // 始まると stop() が残余フラッシュを行うが、その時点でバッファが
      // 残っていると同じ音声が重複チャンクとして再生成される。
      // Blob は構築時にバイト列を確定しているため、ここで切り離しても
      // 生成済みチャンクの内容は変わらない
      this.mp3Buffer = [];
      this.pendingChunkFrames = 0;

      // 最終結合用に参照を保持してからコールバック呼び出し
      this.emittedChunks.push(chunkBlob);
      this.onChunkReady(chunkEvent);

      // 文字起こしサーバーにチャンクを送信（非同期で実行）
      // 録音中のみ送信
      if (this.isRecording) {
        this.sendChunkForTranscription(chunkEvent).catch(error => {
          logger.error('🎵 文字起こしチャンク送信エラー:', error);
        });
      } else {
        logger.debug('🎵 録音停止中のためチャンク送信をスキップ:', chunkEvent.chunkNumber);
      }

    } catch (error) {
      logger.error('🎵 チャンクフラッシュエラー:', error);
      this.onError(error as Error);
    }
  }

  /**
   * 統計更新開始
   */
  private startStatsUpdates(): void {
    this.statsTimer = setInterval(() => {
      if (this.isRecording) {
        const stats: RecordingStats = {
          duration: (Date.now() - this.recordingStartTime) / 1000,
          chunksGenerated: this.chunkCount,
          totalDataSize: this.totalDataSize,
          currentBitrate: this.calculateCurrentBitrate(),
          processedSamples: this.processedSamples,
          audioLevel: this.currentAudioLevel
        };
        
        this.onStatsUpdate(stats);
      }
    }, 1000); // 1秒間隔
  }

  /**
   * 音量レベル更新開始
   */
  private startAudioLevelUpdates(): void {
    const updateAudioLevel = () => {
      if (this.isRecording && this.analyserNode && this.audioLevelData) {
        this.analyserNode.getByteFrequencyData(this.audioLevelData);
        
        // 平均音量レベルを計算 (0-255 -> 0.0-1.0)
        const average = this.audioLevelData.reduce((sum, value) => sum + value, 0) / this.audioLevelData.length;
        this.currentAudioLevel = average / 255;
        
        // 次のフレームで再実行
        requestAnimationFrame(updateAudioLevel);
      }
    };
    
    // 初回実行
    requestAnimationFrame(updateAudioLevel);
  }

  /**
   * 現在のビットレート計算
   */
  private calculateCurrentBitrate(): number {
    const duration = (Date.now() - this.recordingStartTime) / 1000;
    if (duration === 0) return 0;
    
    return (this.totalDataSize * 8) / duration; // bps
  }

  /**
   * 録音停止
   */
  async stop(): Promise<Blob> {
    logger.debug('🎵 AudioWorkletRecordingService: 録音停止開始');
    
    try {
      this.isRecording = false;
      
      // 最終チャンクをフラッシュ
      if (this.mp3Encoder && !('isWavFallback' in this.mp3Encoder)) {
        // MP3エンコーダーの場合は残りデータをフラッシュ
        if (!this.isWavOutput()) {
          try {
            const finalMp3buf = this.mp3Encoder.flush();
            if (finalMp3buf && finalMp3buf.length > 0) {
              this.mp3Buffer.push(new Int8Array(finalMp3buf));
            }
          } catch (error) {
            logger.warn('🎵 MP3エンコーダーフラッシュエラー:', error);
          }
        }
        
        // 録音停止フラグを設定（最終チャンク送信を禁止）
        this.isRecording = false;
        
        // 残りのデータをチャンクとして生成（文字起こし送信はスキップ）
        if (this.mp3Buffer.length > 0) {
          this.flushChunk();
        }
      }
      
      // 統計更新停止
      if (this.statsTimer) {
        clearInterval(this.statsTimer);
        this.statsTimer = null;
      }
      
      // emit 済みチャンクを結合した最終ファイルを生成
      // MP3 はフレーム連続ストリームなので Blob 連結でそのまま全体になる。
      // WAV は各チャンクのヘッダを剥がして PCM を連結し直す。
      const finalBlob = this.isWavOutput()
        ? await this.combineWavChunks(this.emittedChunks)
        : new Blob(this.emittedChunks, { type: 'audio/mp3' });
      
      // クリーンアップ
      await this.cleanup();
      
      logger.debug('🎵 AudioWorkletRecordingService: 録音停止完了', {
        chunksGenerated: this.chunkCount,
        totalDataSize: this.totalDataSize
      });
      
      return finalBlob;
      
    } catch (error) {
      logger.error('🎵 録音停止エラー:', error);
      throw error;
    }
  }

  /**
   * リソースクリーンアップ
   */
  private async cleanup(): Promise<void> {
    logger.debug('🎵 AudioWorkletRecordingService: クリーンアップ開始');
    
    try {
      // 統計更新停止
      if (this.statsTimer) {
        clearInterval(this.statsTimer);
        this.statsTimer = null;
      }
      
      // AudioWorkletNode切断
      if (this.workletNode) {
        this.workletNode.disconnect();
        this.workletNode = null;
      }
      
      // AnalyserNode切断
      if (this.analyserNode) {
        this.analyserNode.disconnect();
        this.analyserNode = null;
      }
      
      // SourceNode切断
      if (this.sourceNode) {
        this.sourceNode.disconnect();
        this.sourceNode = null;
      }
      
      // 音量レベルデータクリア
      this.audioLevelData = null;
      this.currentAudioLevel = 0;
      
      // ストリーム停止
      if (this.stream) {
        this.stream.getTracks().forEach(track => track.stop());
        this.stream = null;
      }
      
      // AudioContext停止
      if (this.audioContext && this.audioContext.state !== 'closed') {
        await this.audioContext.close();
        this.audioContext = null;
      }
      
      // エンコーダークリア
      this.mp3Encoder = null;
      this.mp3Buffer = [];
      this.pendingChunkFrames = 0;
      
      // 文字起こしサービス切断
      await this.disconnectTranscriptionService();

      // ミックス録音サービス切断
      if (this.audioMixingService) {
        await this.audioMixingService.cleanup();
        this.audioMixingService = null;
      }
      
      logger.debug('🎵 AudioWorkletRecordingService: クリーンアップ完了');
      
    } catch (error) {
      logger.error('🎵 クリーンアップエラー:', error);
    }
  }

  /**
   * 現在の録音状態を取得
   */
  getCurrentState(): string {
    return this.isRecording ? 'recording' : 'inactive';
  }

  /**
   * 録音統計を取得
   */
  getCurrentStats(): RecordingStats {
    return {
      duration: this.isRecording ? (Date.now() - this.recordingStartTime) / 1000 : 0,
      chunksGenerated: this.chunkCount,
      totalDataSize: this.totalDataSize,
      currentBitrate: this.calculateCurrentBitrate(),
      processedSamples: this.processedSamples,
      audioLevel: this.currentAudioLevel
    };
  }

  /**
   * チャンクサイズ閾値設定
   */
  setChunkSizeThreshold(sizeInBytes: number): void {
    // 後方互換: 明示呼び出しはバイト閾値モードへ切り替える（SD-2）
    this.chunkingMode = 'bytes';
    this.chunkDetector = null;
    this.chunkSizeThreshold = Math.max(64 * 1024, sizeInBytes); // 最小64KB
    logger.debug('🎵 チャンクサイズ閾値更新:', this.chunkSizeThreshold);
  }

  /**
   * チャンク分割モードを設定する（SD-2）
   * 'silence' の場合は無音検出で可変長チャンクに切り替わる。
   * detector 省略時は既定パラメータの SilenceChunkDetector を使う。
   */
  setChunkingConfig(config: ChunkingConfig): void {
    if (config.mode === 'silence') {
      this.chunkingMode = 'silence';
      this.chunkDetector = config.detector ?? new SilenceChunkDetector(config.config);
      logger.debug('🎵 チャンク分割モード: silence（無音切り可変長）');
    } else {
      this.chunkingMode = 'bytes';
      this.chunkDetector = null;
      this.chunkSizeThreshold = Math.max(64 * 1024, config.thresholdBytes);
      logger.debug('🎵 チャンク分割モード: bytes', this.chunkSizeThreshold);
    }
  }

  /**
   * 文字起こしサーバーへのチャンク送信
   *
   * 常にキュー経由にして順序を保つ。エンジン接続前のチャンクは
   * 接続完了後にフラッシュされる（起動直後の冒頭欠落防止）。
   * 接続失敗・切断後は従来どおり失効させる（無制限には溜めない）
   */
  private async sendChunkForTranscription(chunkEvent: ChunkReadyEvent): Promise<void> {
    if (!this.transcriptionConfig?.enabled) {
      // 文字起こし機能が無効の場合はスキップ
      return;
    }
    this.pendingTranscriptionChunks.push(chunkEvent);
    await this.pumpTranscriptionQueue();
  }

  /**
   * 保持キューから接続中のサーバーへ順番どおり送信する
   *
   * connecting 中は送信せず保持したまま待機する。
   * 多重起動はポンプフラグで防ぎ、到着順＝送信順を担保する
   */
  private async pumpTranscriptionQueue(): Promise<void> {
    if (this.transcriptionPumpRunning) {
      return;
    }
    this.transcriptionPumpRunning = true;
    try {
      while (this.pendingTranscriptionChunks.length > 0) {
        const service = this.transcriptionService;
        if (!service || !service.getConnectionStatus()) {
          if (this.transcriptionStartupPhase === 'connecting') {
            // エンジン起動中: 接続後のフラッシュまで保持する
            break;
          }
          // 接続失敗・切断済み: 従来どおりそのチャンクは失効
          this.pendingTranscriptionChunks.shift();
          continue;
        }
        const next = this.pendingTranscriptionChunks.shift()!;
        this.awaitingResults.add(next.chunkNumber);
        try {
          logger.debug(`🎵 チャンク#${next.chunkNumber}を文字起こしサーバーに送信開始`);
          const success = await service.sendChunkForTranscription({
            chunkNumber: next.chunkNumber,
            audioData: next.chunk,
            timestamp: next.timestamp
          });
          if (success) {
            logger.debug(`🎵 チャンク#${next.chunkNumber}送信成功`);
          } else {
            this.finishTranscription(next.chunkNumber);
            logger.warn(`🎵 チャンク#${next.chunkNumber}送信失敗`);
          }
        } catch (error) {
          this.finishTranscription(next.chunkNumber);
          logger.error('🎵 文字起こしチャンク送信処理エラー:', error);
        }
      }
    } finally {
      this.transcriptionPumpRunning = false;
      this.checkDrained();
    }
  }

  private finishTranscription(chunkNumber: number): void {
    this.awaitingResults.delete(chunkNumber);
    this.checkDrained();
  }

  private checkDrained(): void {
    if (!this.transcriptionPumpRunning && !this.pendingTranscriptionChunks.length && !this.awaitingResults.size) {
      this.onDrained?.();
    }
  }

  private async disconnectTranscriptionService(): Promise<void> {
    await this.transcriptionInitPromise;
    this.transcriptionInitPromise = null;
    // IPC の送信成功は受付のみ。結果を待ち、応答が途絶えた分は既存の停止後補完に任せる。
    if (this.transcriptionPumpRunning || this.awaitingResults.size) {
      await new Promise<void>((resolve) => {
        const timeout = setTimeout(resolve, 10000);
        this.onDrained = () => {
          clearTimeout(timeout);
          resolve();
        };
        this.checkDrained();
      });
      this.onDrained = undefined;
    }
    this.pendingTranscriptionChunks = [];
    this.awaitingResults.clear();
    this.transcriptionStartupPhase = 'idle';
    if (this.transcriptionService) {
      try {
        this.transcriptionService.disconnect();
        this.transcriptionService = null;
        logger.debug('🎵 文字起こしサービス切断完了');
      } catch (error) {
        logger.error('🎵 文字起こしサービス切断エラー:', error);
      }
    }
  }

  /**
   * 実際に音声取り込みを開始した時刻（ms epoch。未開始は 0）
   *
   * エンジン接続を待たずに capture を始めるため、
   * セッションの開始時刻・ソース間の時間ずれ補正はこの値を基準にする
   */
  getCaptureStartTime(): number {
    return this.recordingStartTime;
  }
}