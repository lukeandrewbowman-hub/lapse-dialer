/**
 * A soft, slow chord the agent hears while a call rings, cut at once when anyone answers.
 * Only low notes: the ear tells voices from it by listening above 1,000 Hz, where it is silent.
 */
const KEY = 'npd.dialSound';
/** Volume from 0 (off) to 100, kept on this computer. */
export const dialVolume = () => {
  const saved = Number(localStorage.getItem(KEY) ?? 30);
  return Number.isFinite(saved) ? Math.min(100, Math.max(0, saved)) : 30;
};
export const setDialVolume = (v: number) => localStorage.setItem(KEY, String(Math.round(v)));

// A2, E3, A3, C#4: a gentle major chord, every note under 300 Hz.
const NOTES = [110, 164.81, 220, 277.18];

export class Hum {
  private audio: AudioContext | null = null;
  private out: GainNode | null = null;
  private notes: OscillatorNode[] = [];

  /** Starts the sound at the given volume (0–100). Fades in, over two seconds unless told otherwise. */
  start(volume: number, fade = 2) {
    if (this.out || volume <= 0) return;
    const audio = (this.audio ??= new AudioContext());
    void audio.resume();
    const now = audio.currentTime;
    const out = audio.createGain();
    out.gain.setValueAtTime(0, now);
    out.gain.linearRampToValueAtTime(0.12 * (volume / 100) ** 2, now + fade);
    const soft = audio.createBiquadFilter();
    soft.type = 'lowpass';
    soft.frequency.value = 500;
    soft.connect(out).connect(audio.destination);
    this.notes = NOTES.map((hz, i) => {
      const note = audio.createOscillator();
      note.frequency.value = hz;
      // Each note swells and fades on its own slow cycle, so the chord breathes.
      const level = audio.createGain();
      level.gain.value = 0.18;
      const swell = audio.createOscillator();
      swell.frequency.value = 1 / (6 + i * 1.7);
      const depth = audio.createGain();
      depth.gain.value = 0.12;
      swell.connect(depth).connect(level.gain);
      note.connect(level).connect(soft);
      note.start(now);
      swell.start(now);
      return [note, swell];
    }).flat();
    this.out = out;
  }

  /** Stops at once (a 60 ms fade, so it doesn't click). */
  stop() {
    const { audio, out, notes } = this;
    if (!audio || !out) return;
    const now = audio.currentTime;
    out.gain.cancelScheduledValues(now);
    out.gain.setValueAtTime(out.gain.value, now);
    out.gain.linearRampToValueAtTime(0, now + 0.06);
    notes.forEach((n) => n.stop(now + 0.08));
    this.out = null;
    this.notes = [];
  }

  close() {
    this.stop();
    void this.audio?.close();
    this.audio = null;
  }
}
