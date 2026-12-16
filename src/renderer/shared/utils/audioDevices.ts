/**
 * audioDevices - 音声入力デバイス列挙の共通フィルタ（UP-1）
 *
 * Windows の enumerateDevices() は 'default'（既定 - ...）と
 * 'communications'（通信 - ...）の仮想デバイスを返す。
 * アプリ側で「既定のマイク」選択肢を別途用意しているため、
 * これらを除外しないと二重表示になる。3 箇所（設定一般タブ・
 * タイトルバー・空状態開始エリア）で共通利用する。
 */

/**
 * 選択肢として表示すべき音声入力デバイスのみ返す。
 * audioinput かつ 'default' / 'communications' 以外。
 */
export function filterSelectableAudioInputs(devices: MediaDeviceInfo[]): MediaDeviceInfo[] {
  return devices.filter(
    (d) => d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications'
  )
}
