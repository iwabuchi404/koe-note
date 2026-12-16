/**
 * filterSelectableAudioInputs のテスト（UP-1）
 * Windows の 'default' / 'communications' 仮想デバイスを除外し二重表示を防ぐ
 */
import { describe, it, expect } from 'vitest'
import { filterSelectableAudioInputs } from '@renderer/shared/utils/audioDevices'

const dev = (deviceId: string, kind = 'audioinput'): MediaDeviceInfo =>
  ({ deviceId, kind, label: `label-${deviceId}`, groupId: 'g', toJSON: () => ({}) }) as MediaDeviceInfo

describe('filterSelectableAudioInputs', () => {
  it('default と communications を除外する', () => {
    const result = filterSelectableAudioInputs([
      dev('default'),
      dev('communications'),
      dev('real-mic-1')
    ])
    expect(result.map((d) => d.deviceId)).toEqual(['real-mic-1'])
  })

  it('audioinput 以外の kind を除外する', () => {
    const result = filterSelectableAudioInputs([
      dev('mic-1', 'audioinput'),
      dev('spk-1', 'audiooutput'),
      dev('cam-1', 'videoinput')
    ])
    expect(result.map((d) => d.deviceId)).toEqual(['mic-1'])
  })

  it('空配列なら空を返す', () => {
    expect(filterSelectableAudioInputs([])).toEqual([])
  })
})
