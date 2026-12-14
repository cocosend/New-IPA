import { describe, it, expect } from 'vitest';
import {
  BUILDER_LANES,
  BUILDER_STYLES,
  DRUM_PADS,
  buildPattern64,
  knobDragValue,
} from './grooveBuilder';

describe('grooveBuilder', () => {
  it('builds a 5-lane 64-step numeric velocity pattern for every style', () => {
    expect(BUILDER_STYLES.length).toBeGreaterThan(0);
    BUILDER_STYLES.forEach((_style, idx) => {
      const pattern = buildPattern64(idx, 0);
      expect(pattern).toHaveLength(BUILDER_LANES.length);
      for (const lane of pattern) {
        expect(lane).toHaveLength(64);
        expect(lane.every((v) => typeof v === 'number' && v >= 0 && v <= 1)).toBe(true);
      }
      // Every style must have active kick hits
      expect(pattern[0]!.some((v) => v > 0)).toBe(true);
    });
  });

  it('produces musical variations when variation index > 0', () => {
    const base = buildPattern64(0, 0);
    const varied = buildPattern64(0, 1);
    expect(varied).not.toEqual(base);
  });

  it('defines all 16 drum pads mapped to valid lanes', () => {
    expect(DRUM_PADS).toHaveLength(16);
    for (const pad of DRUM_PADS) {
      expect(pad.laneIndex).toBeGreaterThanOrEqual(0);
      expect(pad.laneIndex).toBeLessThan(BUILDER_LANES.length);
    }
  });

  it('clamps rotary knob drag math and protects against NaN/zero step', () => {
    expect(knobDragValue(0, -36, -12, 12, 6)).toBe(6);
    expect(knobDragValue(0, -1000, -12, 12, 6)).toBe(12);
    expect(knobDragValue(0, 1000, -12, 12, 6)).toBe(-12);
    expect(knobDragValue(Number.NaN, 10, -12, 12, 6)).toBe(0);
    expect(knobDragValue(5, 12, -12, 12, 0)).toBe(5);
  });
});
