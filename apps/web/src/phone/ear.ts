/**
 * Listens to who picks up. CTM plays the call inside its own frame, where the page can't reach it,
 * so this hears the sound of the whole tab, which the agent has to share.
 */
import type { Heard } from '@npd/shared';

const STEP_MS = 1500;
/** CTM may count the ringing as part of the call. */
const LONGEST_MS = 60_000;
/** After this much talking it is a person. */
const TALK_MS = 25_000;

async function hear(sound: Blob): Promise<{ said: string; who: Heard } | null> {
  const response = await fetch('/api/voicemail', { method: 'POST', headers: { 'content-type': 'audio/webm' }, body: sound });
  return response.ok ? response.json() : null;
}

export class Ear {
  private sound: MediaStream | null = null;
  private asked: Promise<boolean> | null = null;

  /** Asks to share the tab, once per page load. Must be called from a click or key press. False when it can't hear. */
  open(): Promise<boolean> {
    this.asked ??= this.ask().catch(() => false);
    return this.asked;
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
    // The agent stopped sharing: ask again at the next start.
    track.addEventListener('ended', () => {
      this.sound = null;
      this.asked = null;
    });
    return true;
  }

  /** Reports the words heard so far, until it is clear who picked up. Returns a function that stops listening. */
  listen(report: (said: string, who: Heard) => void): () => void {
    const tracks = this.sound?.getAudioTracks() ?? [];
    if (!tracks.length) return () => {};
    const began = Date.now();
    let firstWords = 0;
    let on = true;
    let busy = false;
    let doubted = false;
    let recorder: MediaRecorder;
    let current: Blob[];
    const stop = () => {
      on = false;
      if (recorder.state !== 'inactive') recorder.stop();
    };
    // Each time, everything since the first words is sent again: whole sentences are understood far better than pieces.
    const record = () => {
      const parts: Blob[] = [];
      current = parts;
      recorder = new MediaRecorder(new MediaStream(tracks), { mimeType: 'audio/webm' });
      recorder.ondataavailable = async ({ data }) => {
        parts.push(data);
        if (!on || busy || parts !== current) return;
        busy = true;
        const heard = await hear(new Blob(parts, { type: 'audio/webm' })).catch(() => null);
        busy = false;
        if (!on) return;
        const now = Date.now();
        // Hanging up on a call screener loses the client, so "nobody" has to be heard twice, on more words.
        let who = heard?.who ?? '';
        if (who === 'nobody' && !doubted) [doubted, who] = [true, ''];
        else if (who !== 'nobody') doubted = false;
        if (heard?.said) {
          firstWords ||= now;
          report(heard.said, who);
        }
        if (who || now - began > LONGEST_MS || (firstWords && now - firstWords > TALK_MS)) stop();
        else if (!firstWords && parts.length >= 4) {
          // Only ringing so far.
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
  }
}
