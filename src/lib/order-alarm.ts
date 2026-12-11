// Browser-only helpers for the admin "new order" alarm (no audio file needed).
let ctx: AudioContext | null = null;
let timer: ReturnType<typeof setInterval> | null = null;

/** Must be called from a tap/click once, because browsers block sound until the user interacts. */
export function unlockAudio(): boolean {
  try {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return false;
    ctx ??= new Ctor();
    if (ctx.state === "suspended") void ctx.resume();
    return true;
  } catch {
    return false;
  }
}

function tone(freq: number, at: number, length: number) {
  if (!ctx) return;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "square";
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(0.4, at + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
  osc.connect(gain).connect(ctx.destination);
  osc.start(at);
  osc.stop(at + length + 0.05);
}

function ring() {
  if (!ctx) return;
  if (ctx.state === "suspended") void ctx.resume();
  const t = ctx.currentTime;
  tone(880, t, 0.2);
  tone(1175, t + 0.28, 0.2);
  tone(880, t + 0.56, 0.2);
  tone(1175, t + 0.84, 0.2);
  try {
    navigator.vibrate?.([300, 150, 300]);
  } catch {
    /* vibration is optional */
  }
}

/** Rings every 3 seconds until stopAlarm() is called. */
export function startAlarm() {
  if (timer) return;
  ring();
  timer = setInterval(ring, 3000);
}

export function stopAlarm() {
  if (timer) clearInterval(timer);
  timer = null;
}
