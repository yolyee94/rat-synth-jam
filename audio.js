// WebAudio port of the Blender aud synths in rat_synth_jam.py
export const MAJOR = [0, 2, 4, 5, 7, 9, 11, 12], PENTA = [0, 2, 4, 7, 9, 12, 14, 16];
let AC = null, OUT = null, NOISE = null;
const KS = new Map();

export function audioStart() {
  if (!AC) {
    AC = new (window.AudioContext || window.webkitAudioContext)();
    const comp = AC.createDynamicsCompressor();
    comp.threshold.value = -10; comp.ratio.value = 4;
    OUT = AC.createGain(); OUT.gain.value = 0.9;
    OUT.connect(comp); comp.connect(AC.destination);
    const n = AC.sampleRate * 0.8, b = AC.createBuffer(1, n, AC.sampleRate), d = b.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
    NOISE = b;
  }
  if (AC.state !== 'running') AC.resume();
  return AC;
}
export const ready = () => AC && AC.state === 'running';

function hz(i, base, scale = MAJOR) { const o = Math.floor(i / 8), k = i % 8; return base * 2 ** ((scale[k] + 12 * o) / 12); }
const cut = f => 250 + f * 6000;
const qdb = q => 20 * Math.log10(q);

// ---- tiny graph helpers. Every voice is built at time t, offset `at` seconds.
function gain(v) { const g = AC.createGain(); g.gain.value = v; return g; }
function osc(type, f, t, len, vol = 1, dst) {
  const o = AC.createOscillator(); o.type = type; o.frequency.value = f;
  const g = gain(vol); o.connect(g); g.connect(dst); o.start(t); o.stop(t + len + 0.02); return o;
}
function noise(t, len, dst, vol = 1) {
  const s = AC.createBufferSource(); s.buffer = NOISE; s.loop = true;
  const g = gain(vol); s.connect(g); g.connect(dst); s.start(t, Math.random() * 0.5); s.stop(t + len + 0.02); return s;
}
function filt(type, f, q, dst) { const b = AC.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; b.connect(dst); return b; }
const lp = (f, dst, q = 0.5) => filt('lowpass', f, qdb(q), dst);
const hp = (f, dst, q = 0.5) => filt('highpass', f, qdb(q), dst);
// env(): hold at vol, fade out over `rel` at the end of `len` (like aud limit+fadeout+volume)
function env(t, len, rel, vol, dst = OUT) {
  const g = AC.createGain();
  g.gain.setValueAtTime(vol, t); g.gain.setValueAtTime(vol, t + Math.max(0, len - rel)); g.gain.linearRampToValueAtTime(0, t + len);
  g.connect(dst); return g;
}

const kick = t => { const e = env(t, 0.32, 0.28, 0.85); osc('sine', 56, t, 0.32, 1, e); osc('sine', 110, t, 0.03, 0.6, e); };
const snare = t => { noise(t, 0.18, lp(5000, env(t, 0.18, 0.17, 0.35))); osc('triangle', 190, t, 0.1, 1, env(t, 0.1, 0.1, 0.4)); };
const hat = t => noise(t, 0.05, hp(7000, env(t, 0.05, 0.05, 0.25)));
const ohat = t => noise(t, 0.3, hp(6500, env(t, 0.3, 0.28, 0.18)));
const clap = t => {
  for (const d of [0, 0.012, 0.024]) noise(t + d, 0.02, hp(900, lp(3000, OUT)), 0.5);
  noise(t + 0.03, 0.2, hp(900, lp(3000, env(t + 0.03, 0.2, 0.2, 0.15))));
};
const tom = (k) => t => osc('sine', [90, 120, 160, 210][k % 4], t, 0.3, 1, env(t, 0.3, 0.28, 0.6));
const crash = t => noise(t, 1.2, hp(4000, env(t, 1.2, 1.15, 0.22)));

function pluck(freq, sec = 1.6, decay = 0.996) {
  const key = freq.toFixed(2); if (KS.has(key)) return KS.get(key);
  const SR = AC.sampleRate, N = Math.max(2, Math.floor(SR / freq)), total = Math.floor(SR * sec);
  let buf = new Float32Array(N); for (let i = 0; i < N; i++) buf[i] = Math.random() * 2 - 1;
  const b = AC.createBuffer(1, total, SR), out = b.getChannelData(0); let pos = 0;
  while (pos < total) {
    const n = Math.min(N, total - pos); out.set(buf.subarray(0, n), pos); pos += n;
    const nb = new Float32Array(N); for (let i = 0; i < N; i++) nb[i] = 0.5 * (buf[i] + buf[(i - 1 + N) % N]) * decay; buf = nb;
  }
  KS.set(key, b); return b;
}
function play(b, t, vol, dst) { const s = AC.createBufferSource(); s.buffer = b; const g = gain(vol); s.connect(g); g.connect(dst); s.start(t); }

const VOWELS = [[700, 1200], [400, 2000], [300, 900], [600, 1000], [500, 1700]];

export const SOUNDS = {
  moog(i, f, t) { const x = hz(i, 130.81), e = lp(cut(f), env(t, 0.7, 0.5, 0.15), 1.2); osc('sawtooth', x, t, .7, 1, e); osc('sawtooth', x * 1.006, t, .7, 1, e); osc('square', x / 2, t, .7, .5, e); },
  bass(i, f, t) { const x = hz(i, 65.41), e = lp(cut(f) * .5, env(t, .5, .35, .3), 1.5); osc('sawtooth', x, t, .5, 1, e); osc('square', x * .5, t, .5, .6, e); },
  pulse(i, f, t) { const x = hz(i, 261.63), e = lp(cut(f), env(t, .4, .3, .1)); osc('square', x, t, .4, 1, e); osc('square', x * 1.01, t, .4, .7, e); },
  organ(i, f, t) { const x = hz(i, 261.63), e = env(t, .8, .3, .16); osc('sine', x, t, .8, 1, e); osc('sine', x * 2, t, .8, .5, e); osc('sine', x * 3, t, .8, .3, e); osc('sine', x * 4, t, .8, .15 + .3 * f, e); },
  brass(i, f, t) { const x = hz(i, 196), e = lp(cut(f) * .6, env(t, .55, .3, .13), .9); osc('sawtooth', x, t, .55, 1, e); osc('sawtooth', x * 1.004, t, .55, 1, e); },
  chip(i, f, t) { const x = hz(i, 523.25), g = gain(.22 + .1 * f); g.connect(OUT); [1, 1.26, 1.5, 1].forEach((m, k) => osc('triangle', x * m, t + k * .06, .06, 1, g)); },
  lead(i, f, t) { osc('square', hz(i, 523.25), t, .32, 1, lp(cut(f), env(t, .32, .25, .11))); },
  lead2(i, f, t) { const x = hz(i, 392), e = lp(cut(f), env(t, .4, .3, .11)); osc('sawtooth', x, t, .4, 1, e); osc('square', x * 2, t, .4, .3, e); },
  bell(i, f, t) { const x = hz(i, 523.25), e = env(t, 1, .95, .28); osc('triangle', x, t, 1, 1, e); osc('sine', x * 2.76, t, 1, .25, e); osc('sine', x * 5.4, t, 1, .1, e); },
  tr909(i, f, t) { [kick, snare, hat, ohat, clap, tom(0), tom(1), tom(2)][i % 8](t); },
  pads(i, f, t) { [kick, clap, tom(1), hat, snare, tom(3), ohat, tom(0)][i % 8](t); },
  scratch(i, f, t) {
    noise(t, .12, lp(800 + (i % 8) * 500, hp(200, env(t, .12, .1, .4))));
    noise(t + .12, .08, lp(1500 + (i % 8) * 300, env(t + .12, .08, .07, .3)));
  },
  horn(i, f, t) { const x = hz(i, 220), e = lp(cut(f) * .7, env(t, .6, .35, .14), 2); osc('sawtooth', x, t, .6, 1, e); osc('sawtooth', x * 1.5, t, .6, .4, e); osc('square', x * .5, t, .6, .3, e); },
  tape(i, f, t) { const x = hz(i, 261.63, PENTA), e = lp(cut(f), env(t, 1.1, .9, .22)); osc('sine', x, t, 1.1, 1, e); osc('sine', x * 1.003, t, 1.1, .8, e); osc('triangle', x * 2, t, 1.1, .2, e); },
  tower(i, f, t) { const x = hz(i, 55), e = lp(cut(f) * .35, env(t, .55, .4, .35), 1.8); osc('sawtooth', x, t, .55, 1, e); osc('sine', x, t, .55, .8, e); },
  casio(i, f, t) { const x = hz(i, 523.25), e = lp(cut(f), env(t, .35, .33, .09)); osc('square', x, t, .35, 1, e); osc('sine', x * 2, t, .35, .4, e); },
  toy(i, f, t) { const x = hz(i, 1046.5, PENTA); osc('square', x, t, .12, 1, env(t, .12, .1, .08)); osc('square', x * 1.5, t + .12, .1, 1, env(t + .12, .1, .09, .06)); },
  gb(i, f, t) { const x = hz(i, 523.25), g = gain(.09); g.connect(OUT); [1, 1.25, 1.5, 1.25, 1].forEach((m, k) => osc('square', x * m, t + k * .05, .05, 1, g)); },
  drumkit(i, f, t) { [kick, snare, tom(0), tom(1), hat, ohat, tom(3), crash][i % 8](t); },
  guitar(i, f, t) {
    const x = hz(i, 82.41, PENTA), g = gain(.35); g.connect(OUT);
    const l = lp(900 + f * 4000, g);
    play(pluck(x), t, 1, l); play(pluck(x * 1.4983), t, .8, l); play(pluck(x * 2), t, .5, l);
  },
  vocal(i, f, t) {
    const x = hz(i, 220, PENTA), [f1, f2] = VOWELS[i % VOWELS.length];
    const o = AC.createOscillator(); o.type = 'sawtooth';
    for (let k = 0; k < 10; k++) o.frequency.setValueAtTime(x * (1 + .012 * Math.sin(k * 1.3)), t + k * .07);
    const g = AC.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(.25, t + .05);
    g.gain.setValueAtTime(.25, t + .5); g.gain.linearRampToValueAtTime(0, t + .7); g.connect(OUT);
    o.connect(lp(f2, hp(f1 * .5, g), 2)); const m = gain(.6); m.connect(g); o.connect(lp(f1, m, 4));
    o.start(t); o.stop(t + .72);
  },
};
export const DRUMS = new Set(['tr909', 'pads', 'drumkit']);
export function note(inst, i, f) { if (!ready()) return; const fn = SOUNDS[inst]; if (fn) fn(i, f, AC.currentTime + 0.005); }
export function beatHit(k, s, h) { if (!ready()) return; const t = AC.currentTime + 0.005; if (k) kick(t); if (s) snare(t); if (h) hat(t); }
