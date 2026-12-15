import { describe, it, expect } from 'vitest';
import {
  EDJ_SKIN_LIST,
  JOG_RING_COLOR_SWATCHES,
  JOG_THEME_LIST,
  LOOP_PERFORMANCE_PRESETS,
  getEdjSkinDef,
  getJogThemeDef,
  isEdjSkinId,
  isJogThemeId,
} from './jogPresetRegistry';

describe('jogPresetRegistry', () => {
  it('defaults to pure-white studio finish and validates known skins', () => {
    expect(EDJ_SKIN_LIST[0]?.id).toBe('pure-white');
    expect(EDJ_SKIN_LIST[0]?.isLight).toBe(true);
    expect(isEdjSkinId('pure-white')).toBe(true);
    expect(isEdjSkinId('cyber-milk')).toBe(true);
    expect(isEdjSkinId('unknown-skin')).toBe(false);
    expect(getEdjSkinDef('pure-white').themeColor).toBe('#ffffff');
  });

  it('provides 8 jog platter themes and 8 ring color swatches', () => {
    expect(JOG_THEME_LIST).toHaveLength(8);
    expect(JOG_RING_COLOR_SWATCHES).toHaveLength(8);
    expect(isJogThemeId('arctic-white')).toBe(true);
    expect(isJogThemeId('invalid')).toBe(false);
    expect(getJogThemeDef('arctic-white').isLightDisc).toBe(true);
  });

  it('provides performance loop presets with positive beat counts', () => {
    expect(LOOP_PERFORMANCE_PRESETS.length).toBeGreaterThanOrEqual(4);
    for (const preset of LOOP_PERFORMANCE_PRESETS) {
      expect(preset.beats).toBeGreaterThan(0);
    }
  });
});
