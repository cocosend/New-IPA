import { describe, it, expect } from 'vitest';
import { buildPlatterSvg, buildTonearmSvg, resolveJogPalette } from './platterRenderer';

describe('platterRenderer', () => {
  it('resolves light studio disc automatically under pure-white skin', () => {
    const palA = resolveJogPalette('A', {
      skin: 'pure-white',
      jogTheme: 'auto',
      jogColorA: null,
      jogColorB: null,
    });
    const palB = resolveJogPalette('B', {
      skin: 'pure-white',
      jogTheme: 'auto',
      jogColorA: null,
      jogColorB: null,
    });
    expect(palA.isLightDisc).toBe(true);
    expect(palA.ringCol).toBe('#0066ff');
    expect(palB.ringCol).toBe('#ff2d55');
  });

  it('applies independent custom ring accent colors per deck', () => {
    const palA = resolveJogPalette('A', {
      skin: 'cyber-milk',
      jogTheme: 'obsidian-vinyl',
      jogColorA: '#4f8cff',
      jogColorB: '#22d3ee',
    });
    const palB = resolveJogPalette('B', {
      skin: 'cyber-milk',
      jogTheme: 'obsidian-vinyl',
      jogColorA: '#4f8cff',
      jogColorB: '#22d3ee',
    });
    expect(palA.ringCol).toBe('#4f8cff');
    expect(palB.ringCol).toBe('#22d3ee');
  });

  it('renders valid platter and tonearm SVG markup with XML namespace', () => {
    const pal = resolveJogPalette('A', {
      skin: 'pure-white',
      jogTheme: 'arctic-white',
      jogColorA: null,
      jogColorB: null,
    });
    const svg = buildPlatterSvg('A', pal);
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(svg).toContain('id="platterRimA"');
    expect(svg).toContain('<svg class="artss-platter-svg"');

    const arm = buildTonearmSvg('B', false, '#22d3ee');
    expect(arm).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(arm).toContain('id="tonearmMetalB"');
    expect(arm).toContain('#22d3ee');
  });
});
