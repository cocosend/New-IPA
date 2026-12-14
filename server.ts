import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

type MixStyle = 'BASS_SWAP' | 'FILTER_SWEEP' | 'ECHO_OUT' | 'STEM_DROP' | 'ENERGY';

interface DeckSummary {
  id: 'A' | 'B';
  title: string;
  bpm: number;
  camelotKey: string;
  currentTime: number;
  duration: number;
}

interface AiMixResponse {
  style: MixStyle;
  transitionBars: 4 | 8 | 16;
  bassSwapPoint: number;
  filterArc: number;
  targetBpm: number;
  reasonRu: string;
  reasonEn: string;
  source: 'gemini' | 'dsp';
}

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  return Math.max(min, Math.min(max, n));
}

function sanitizeDeck(raw: unknown, fallbackId: 'A' | 'B'): DeckSummary {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    id: obj.id === 'B' ? 'B' : fallbackId,
    title: String(obj.title ?? `Deck ${fallbackId}`).slice(0, 80),
    bpm: clampNum(obj.bpm, 60, 200, 124),
    camelotKey: String(obj.camelotKey ?? '8A').slice(0, 6),
    currentTime: clampNum(obj.currentTime, 0, 7200, 0),
    duration: clampNum(obj.duration, 1, 7200, 180),
  };
}

function buildDspFallbackPlan(from: DeckSummary, to: DeckSummary): AiMixResponse {
  const bpmDiff = Math.abs(from.bpm - to.bpm);
  const sameKey = from.camelotKey === to.camelotKey;
  let style: MixStyle = 'BASS_SWAP';
  let transitionBars: 4 | 8 | 16 = 8;
  let filterArc = 0.22;

  if (bpmDiff > 9) {
    style = 'ECHO_OUT';
    transitionBars = 4;
    filterArc = 0.55;
  } else if (bpmDiff > 4.5) {
    style = 'FILTER_SWEEP';
    transitionBars = 8;
    filterArc = 0.65;
  } else if (sameKey) {
    style = 'BASS_SWAP';
    transitionBars = 16;
    filterArc = 0.18;
  }

  const targetBpm = Number(
    (from.bpm + Math.max(-6, Math.min(6, to.bpm - from.bpm))).toFixed(1)
  );

  return {
    style,
    transitionBars,
    bassSwapPoint: 0.5,
    filterArc,
    targetBpm,
    reasonRu: `ИИ-DSP: ${style.replace('_', ' ')} · ${transitionBars} тактов · ${targetBpm} BPM`,
    reasonEn: `AI-DSP: ${style.replace('_', ' ')} · ${transitionBars} bars · ${targetBpm} BPM`,
    source: 'dsp',
  };
}

async function computeGeminiMixPlan(
  from: DeckSummary,
  to: DeckSummary
): Promise<AiMixResponse> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey.trim().length < 8) {
    return buildDspFallbackPlan(from, to);
  }

  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });

    const prompt = [
      'You are an expert club DJ & mastering engineer directing a live transition between two decks.',
      `Outgoing Deck ${from.id}: "${from.title}", BPM=${from.bpm.toFixed(1)}, Key=${from.camelotKey}, Pos=${Math.round(from.currentTime)}s/${Math.round(from.duration)}s.`,
      `Incoming Deck ${to.id}: "${to.title}", BPM=${to.bpm.toFixed(1)}, Key=${to.camelotKey}, Pos=${Math.round(to.currentTime)}s/${Math.round(to.duration)}s.`,
      'Pick the smoothest, cleanest musical transition without bass clash or jarring tempo jumps.',
      'Return strict JSON with style, transitionBars (4, 8, or 16), bassSwapPoint (0.38..0.62), filterArc (0..0.85), targetBpm (close to incoming BPM within +-8 BPM of outgoing), reasonRu (short natural Russian DJ note <= 58 chars), and reasonEn (short English DJ note <= 58 chars).',
    ].join('\n');

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: prompt,
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            style: {
              type: Type.STRING,
              enum: ['BASS_SWAP', 'FILTER_SWEEP', 'ECHO_OUT', 'STEM_DROP', 'ENERGY'],
            },
            transitionBars: { type: Type.INTEGER },
            bassSwapPoint: { type: Type.NUMBER },
            filterArc: { type: Type.NUMBER },
            targetBpm: { type: Type.NUMBER },
            reasonRu: { type: Type.STRING },
            reasonEn: { type: Type.STRING },
          },
          required: [
            'style',
            'transitionBars',
            'bassSwapPoint',
            'filterArc',
            'targetBpm',
            'reasonRu',
            'reasonEn',
          ],
        },
      },
    });

    const rawText = response.text;
    if (!rawText) return buildDspFallbackPlan(from, to);
    const parsed = JSON.parse(rawText) as Record<string, unknown>;

    const validStyles: MixStyle[] = [
      'BASS_SWAP',
      'FILTER_SWEEP',
      'ECHO_OUT',
      'STEM_DROP',
      'ENERGY',
    ];
    const style = validStyles.includes(parsed.style as MixStyle)
      ? (parsed.style as MixStyle)
      : 'BASS_SWAP';

    const rawBars = Number(parsed.transitionBars);
    const transitionBars: 4 | 8 | 16 =
      rawBars <= 4 ? 4 : rawBars >= 14 ? 16 : 8;

    const targetBpm = Number(
      clampNum(
        parsed.targetBpm,
        Math.max(70, from.bpm - 8),
        Math.min(190, from.bpm + 8),
        to.bpm
      ).toFixed(1)
    );

    return {
      style,
      transitionBars,
      bassSwapPoint: Number(clampNum(parsed.bassSwapPoint, 0.36, 0.64, 0.5).toFixed(2)),
      filterArc: Number(clampNum(parsed.filterArc, 0, 0.85, 0.25).toFixed(2)),
      targetBpm,
      reasonRu: String(parsed.reasonRu ?? `ИИ-Сводка · ${transitionBars} тактов`).slice(0, 72),
      reasonEn: String(parsed.reasonEn ?? `AI Mix · ${transitionBars} bars`).slice(0, 72),
      source: 'gemini',
    };
  } catch (err) {
    console.warn('[ARTSS AI Mix Director] Gemini fallback to local DSP:', err);
    return buildDspFallbackPlan(from, to);
  }
}

async function startServer(): Promise<void> {
  const app = express();
  const port = Number(process.env.PORT) || 3000;

  app.use(express.json({ limit: '64kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      engine: 'ARTSS-C++20-DSP',
      aiDirector: Boolean(process.env.GEMINI_API_KEY),
    });
  });

  app.post('/api/ai-mix', async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const from = sanitizeDeck(body.fromDeck, 'A');
      const to = sanitizeDeck(body.toDeck, 'B');
      const plan = await computeGeminiMixPlan(from, to);
      res.json(plan);
    } catch {
      res.status(400).json({ error: 'Invalid AI mix payload' });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.use((_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`[ARTSS DJ] Server listening on http://0.0.0.0:${port}`);
  });
}

void startServer();
