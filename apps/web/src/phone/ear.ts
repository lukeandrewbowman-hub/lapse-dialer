/**
 * Listens for voicemail greetings. CTM plays the call inside its own frame, where the page can't reach it,
 * so this hears the sound of the whole tab, which the agent has to share.
 */
import { isVoicemail } from '@npd/shared';

const CLIP_MS = 3000;
/** CTM may count the ringing as part of the call. */
const LONGEST_MS = 60_000;
/** After this much talking it is a person. */
const TALK_MS = 25_000;

async function words(sound: Blob): Promise<string> {
  const response = await fetch('/api/voicemail', { method: 'POST', headers: { 'content-type': 'audio/webm' }, body: sound });
  return response.ok ? ((await response.json()) as { said: string }).said : '';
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

  /** Calls `found` once if the call turns out to be a voicemail. Returns a function that stops listening. */
  listen(found: () => void): () => void {
    const tracks = this.sound?.getAudioTracks() ?? [];
    if (!tracks.length) return () => {};
    const began = Date.now();
    const said: string[] = [];
    let firstWords = 0;
    let on = true;
    let timer: ReturnType<typeof setTimeout>;
    let recorder: MediaRecorder;
    const stop = () => {
      on = false;
      clearTimeout(timer);
      if (recorder.state !== 'inactive') recorder.stop();
    };
    const clip = (n: number) => {
      recorder = new MediaRecorder(new MediaStream(tracks), { mimeType: 'audio/webm' });
      recorder.ondataavailable = async ({ data }) => {
        const text = on && data.size ? await words(data).catch(() => '') : '';
        if (!on || !text) return;
        firstWords ||= Date.now();
        said[n] = text;
        if (!isVoicemail(said.join(' '))) return;
        stop();
        found();
      };
      recorder.start();
      timer = setTimeout(() => {
        recorder.stop();
        const now = Date.now();
        if (now - began < LONGEST_MS && (!firstWords || now - firstWords < TALK_MS)) clip(n + 1);
      }, CLIP_MS);
    };
    clip(0);
    return stop;
  }

  close() {
    this.sound?.getTracks().forEach((t) => t.stop());
    this.sound = null;
    this.asked = null;
  }
}
