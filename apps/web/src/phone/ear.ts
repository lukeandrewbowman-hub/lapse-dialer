/**
 * Listens to who picks up. CTM plays the call inside its own frame, where the page can't reach it,
 * so this hears the sound of the whole tab, which the agent has to share.
 */
import type { Heard } from '@npd/shared';

/** How often what was heard is sent to be read. Shorter is faster, as long as answers keep up. */
const STEP_MS = 750;
/** Answers that may be on their way at once. */
const IN_FLIGHT = 2;
/** CTM may count the ringing as part of the call. */
const LONGEST_MS = 60_000;
/** After this much talking it is a person. */
const TALK_MS = 25_000;
/** How often the sound is measured. */
const TICK_MS = 40;
/** Quieter than this (per frequency, in dB) is silence. A voice on the line is far louder. */
const QUIET_DB = -95;

async function hear(sound: Blob): Promise<{ said: string; who: Heard; sure?: boolean } | null> {
  const response = await fetch('/api/voicemail', { method: 'POST', headers: { 'content-type': 'audio/webm' }, body: sound });
  return response.ok ? response.json() : null;
}

/**
 * Tells voices and beeps from ringing and from the dialing sound. Ringing (440 and 480 Hz) and the dialing
 * sound stay under 1,000 Hz; voices and recordings don't.
 */
export class Meter {
  private floor = NaN;
  private loud = 0;
  private tone = { bin: -1, ticks: 0 };
  /** Measured time of voice so far, in ticks. */
  voiced = 0;
  constructor(private readonly analyser: AnalyserNode, private readonly rate: number) {}

  private bins(lo: number, hi: number) {
    const size = this.analyser.fftSize / 2;
    return [Math.round((lo / (this.rate / 2)) * size), Math.round((hi / (this.rate / 2)) * size)] as const;
  }

  /** Reads one moment of sound. */
  tick(data = new Float32Array(this.analyser.frequencyBinCount)): { voice: boolean; beep: boolean } {
    this.analyser.getFloatFrequencyData(data);
    // Silence reads as minus infinity; anything this quiet is silence too, whatever leaks from the dialing sound or the ringing.
    for (let i = 0; i < data.length; i++) data[i] = Math.max(data[i]!, QUIET_DB);
    const [lo, hi] = this.bins(1000, 3400);
    let sum = 0;
    for (let i = lo; i < hi; i++) sum += data[i]!;
    const level = sum / (hi - lo);
    // The quiet line slowly sets the floor; a voice is well above it for a moment.
    if (Number.isNaN(this.floor)) this.floor = level;
    else if (level < this.floor + 6) this.floor = this.floor * 0.95 + level * 0.05;
    // Steady line noise that starts mid-call becomes the new quiet, a little at a time.
    else this.floor += 0.05;
    this.loud = level > this.floor + 12 ? this.loud + 1 : 0;
    const voice = this.loud >= 3;
    if (voice) this.voiced++;
    // A beep: one steady pure tone, far above everything around it, after someone or something has spoken.
    const [blo, bhi] = this.bins(500, 2500);
    let peak = blo;
    for (let i = blo; i < bhi; i++) if (data[i]! > data[peak]!) peak = i;
    const around = [...data.slice(blo, bhi)].sort((a, b) => a - b)[Math.floor((bhi - blo) / 2)]!;
    const pure = data[peak]! - around > 30 && data[peak]! > this.floor + 20;
    this.tone = pure && Math.abs(peak - this.tone.bin) <= 1 ? { bin: peak, ticks: this.tone.ticks + 1 } : { bin: pure ? peak : -1, ticks: pure ? 1 : 0 };
    return { voice, beep: this.voiced * TICK_MS >= 1500 && this.tone.ticks * TICK_MS >= 400 };
  }
}

export class Ear {
  private sound: MediaStream | null = null;
  private asked: Promise<boolean> | null = null;
  private audio: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;

  /** Asks to share the tab, once per page load. Must be called from a click or key press. False when it can't hear. */
  open(): Promise<boolean> {
    this.asked ??= this.ask().catch(() => false);
    return this.asked;
  }

  get hears() {
    return !!this.sound;
  }

  private async ask() {
    const options = {
      preferCurrentTab: true,
      video: { displaySurface: 'browser', frameRate: 1 },
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    };
    const sound = await navigator.mediaDevices.getDisplayMedia(options as DisplayMediaStreamOptions);
    const [track] = sound.getAudioTracks();
    if (!track) {
      sound.getTracks().forEach((t) => t.stop());
      return false;
    }
    this.sound = sound;
    const audio = (this.audio = new AudioContext());
    this.analyser = Object.assign(audio.createAnalyser(), { fftSize: 2048, smoothingTimeConstant: 0.2 });
    audio.createMediaStreamSource(new MediaStream([track])).connect(this.analyser);
    // The agent stopped sharing: ask again at the next start.
    track.addEventListener('ended', () => this.close());
    return true;
  }

  /** Calls back the moment a voice or recording is heard on the line (not ringing). Returns a function that stops watching. */
  onVoice(heard: () => void): () => void {
    const { analyser, audio } = this;
    if (!analyser || !audio) return () => {};
    void audio.resume();
    const meter = new Meter(analyser, audio.sampleRate);
    const t = setInterval(() => {
      if (meter.tick().voice) {
        clearInterval(t);
        heard();
      }
    }, TICK_MS);
    return () => clearInterval(t);
  }

  /** Reports the words heard so far, until it is clear who picked up. Returns a function that stops listening. */
  listen(report: (said: string, who: Heard) => void): () => void {
    const tracks = this.sound?.getAudioTracks() ?? [];
    if (!tracks.length) return () => {};
    const meter = this.analyser && this.audio ? new Meter(this.analyser, this.audio.sampleRate) : null;
    const began = Date.now();
    let voiced = !meter;
    let firstWords = 0;
    let on = true;
    let flying = 0;
    let sent = 0;
    let latest = 0;
    let doubted = false;
    let recorder: MediaRecorder;
    let current: Blob[];
    const stop = () => {
      on = false;
      clearInterval(ticking);
      if (recorder.state !== 'inactive') recorder.stop();
    };
    // A beep ends any greeting: the recording starts right after it.
    const ticking = setInterval(() => {
      if (!meter || !on) return;
      const { voice, beep } = meter.tick();
      voiced ||= voice;
      if (beep) {
        report('(beep)', 'nobody');
        stop();
      }
    }, TICK_MS);
    const judge = (heard: Awaited<ReturnType<typeof hear>>) => {
      const now = Date.now();
      // Hanging up on a call screener loses the client, so a guess of "nobody" has to be heard twice, on more words.
      // Wording that leaves no doubt counts at once.
      let who = heard?.who ?? '';
      if (who === 'nobody' && !heard?.sure && !doubted) [doubted, who] = [true, ''];
      else if (who !== 'nobody') doubted = false;
      if (heard?.said) {
        firstWords ||= now;
        report(heard.said, who);
      }
      if (who || now - began > LONGEST_MS || (firstWords && now - firstWords > TALK_MS)) stop();
    };
    // Each time, everything since the first words is sent again: whole sentences are understood far better than pieces.
    const record = () => {
      const parts: Blob[] = [];
      current = parts;
      recorder = new MediaRecorder(new MediaStream(tracks), { mimeType: 'audio/webm' });
      recorder.ondataavailable = async ({ data }) => {
        parts.push(data);
        if (!on || parts !== current) return;
        if (!voiced) {
          // Only ringing so far: nothing to read. Start over so the sound sent later stays short.
          if (parts.length >= 4) {
            recorder.stop();
            record();
          }
          return;
        }
        if (flying >= IN_FLIGHT) return;
        flying++;
        const mine = ++sent;
        const heard = await hear(new Blob(parts, { type: 'audio/webm' })).catch(() => null);
        flying--;
        // An older answer that comes back after a newer one has nothing to add.
        if (!on || mine < latest) return;
        latest = mine;
        judge(heard);
        if (on && !firstWords && !meter && parts.length >= 4) {
          recorder.stop();
          record();
        }
      };
      recorder.start(STEP_MS);
    };
    record();
    return stop;
  }

  close() {
    this.sound?.getTracks().forEach((t) => t.stop());
    this.sound = null;
    this.asked = null;
    void this.audio?.close();
    this.audio = null;
    this.analyser = null;
  }
}
