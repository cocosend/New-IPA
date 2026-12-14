import { describe, it, expect } from 'vitest';
import { buildPlatterSvg, resolveJogPalette } from './platterRenderer';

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
    expect(palB.ringCol).toBe('#e11d48');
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

  it('renders valid SVG markup with deck-scoped sheen gradient id', () => {
    const pal = resolveJogPalette('A', {
      skin: 'pure-white',
      jogTheme: 'arctic-white',
      jogColorA: null,
      jogColorB: null,
    });
    const svg = buildPlatterSvg('A', pal);
    expect(svg).toContain('id="platterSheenA"');
    expect(svg).toContain('<svg class="artss-platter-svg"');
  });
});
