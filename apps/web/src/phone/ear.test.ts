import { describe, expect, it } from 'vitest';
import { Meter } from './ear';

const RATE = 48_000;
const BINS = 1024;
const bin = (hz: number) => Math.round((hz / (RATE / 2)) * BINS);

/** A spectrum: quiet everywhere, louder at these frequencies (Hz → dB). */
function spectrum(loud: Record<number, number> = {}, from = 0, to = 0, level = -100): Float32Array<ArrayBuffer> {
  const data = new Float32Array(BINS).fill(-100);
  for (let i = bin(from); i < bin(to); i++) data[i] = level;
  for (const [hz, db] of Object.entries(loud)) data[bin(Number(hz))] = db;
  return data;
}

function meter() {
  let now = spectrum();
  const analyser = { fftSize: BINS * 2, frequencyBinCount: BINS, getFloatFrequencyData: (a: Float32Array) => a.set(now) } as unknown as AnalyserNode;
  const m = new Meter(analyser, RATE);
  return { m, hear: (s: Float32Array<ArrayBuffer>, ticks = 1) => { now = s; let r = m.tick(); for (let i = 1; i < ticks; i++) r = m.tick(); return r; } };
}

describe('the ear', () => {
  it('takes ringing and the dialing sound for silence', () => {
    const { hear } = meter();
    expect(hear(spectrum(), 10)).toEqual({ voice: false, beep: false });
    expect(hear(spectrum({ 440: -40, 480: -40 }), 50)).toEqual({ voice: false, beep: false });
    expect(hear(spectrum({ 110: -30, 165: -30, 220: -30, 277: -30 }), 50)).toEqual({ voice: false, beep: false });
  });

  it('hears a voice within a few hundredths of a second', () => {
    const { hear } = meter();
    hear(spectrum(), 10);
    expect(hear(spectrum({}, 1000, 3400, -60), 2).voice).toBe(false);
    expect(hear(spectrum({}, 1000, 3400, -60)).voice).toBe(true);
  });

  it('hears the beep after a greeting, but not a beep with nothing said first', () => {
    const fresh = meter();
    fresh.hear(spectrum(), 10);
    expect(fresh.hear(spectrum({ 1000: -30 }), 15).beep).toBe(false);

    const { hear } = meter();
    hear(spectrum(), 10);
    hear(spectrum({}, 1000, 3400, -60), 45);
    expect(hear(spectrum({ 1000: -30 }), 5).beep).toBe(false);
    expect(hear(spectrum({ 1000: -30 }), 6).beep).toBe(true);
  });
});
