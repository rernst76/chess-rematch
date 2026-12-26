/**
 * Move sounds (spec §6.3), synthesized with Web Audio: a short wooden knock,
 * and a sharper double one for a capture. No audio files to license or cache.
 */
import { prefs } from './prefs.ts';

/** A sound that can't start within this long is dropped rather than played late. */
const LATE_MS = 300;

let audio: AudioContext | null = null;
let noise: AudioBuffer | null = null;

function context(): AudioContext | null {
  if (audio || typeof AudioContext === 'undefined') return audio;
  // iOS: mix with music that's playing, and follow the silent switch.
  const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
  if (session) session.type = 'ambient';
  audio = new AudioContext();
  noise = audio.createBuffer(1, Math.ceil(audio.sampleRate * 0.1), audio.sampleRate);
  const samples = noise.getChannelData(0);
  for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
  return audio;
}

/**
 * Browsers only let sound start from a tap, and iOS stops it again when the app
 * goes to the background, so every tap makes sure it's running: the moves the
 * app plays itself come later, outside any tap.
 */
export function unlockSoundOnTap() {
  const unlock = () => {
    if (!prefs().sound) return;
    const ctx = context();
    if (ctx && ctx.state !== 'running') void ctx.resume().catch(() => undefined);
  };
  for (const event of ['pointerup', 'click', 'keydown']) document.addEventListener(event, unlock, { capture: true, passive: true });
}

/** One knock: filtered noise for the contact, a falling low tone for the wood. */
function knock(ctx: AudioContext, at: number, pitch: number, volume: number) {
  const fade = (peak: number, seconds: number) => {
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(peak * volume, at);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + seconds);
    gain.connect(ctx.destination);
    return gain;
  };
  const click = ctx.createBufferSource();
  click.buffer = noise;
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.value = pitch * 6;
  filter.Q.value = 1.2;
  click.connect(filter).connect(fade(0.9, 0.04));
  click.start(at);
  click.stop(at + 0.05);

  const body = ctx.createOscillator();
  body.type = 'triangle';
  body.frequency.setValueAtTime(pitch, at);
  body.frequency.exponentialRampToValueAtTime(pitch * 0.6, at + 0.08);
  body.connect(fade(0.6, 0.09));
  body.start(at);
  body.stop(at + 0.1);
}

export function playMove(capture: boolean) {
  if (!prefs().sound) return;
  const ctx = context();
  if (!ctx) return;
  const sound = () => {
    const at = ctx.currentTime + 0.005;
    if (capture) {
      knock(ctx, at, 420, 0.7);
      knock(ctx, at + 0.045, 260, 0.8);
    } else {
      knock(ctx, at, 260, 0.6);
    }
  };
  if (ctx.state === 'running') {
    sound();
    return;
  }
  const asked = performance.now();
  void ctx.resume().then(() => performance.now() - asked < LATE_MS && sound()).catch(() => undefined);
}

export const playSan = (san: string) => playMove(san.includes('x'));
