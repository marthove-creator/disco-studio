const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

const path = require('node:path');
const htmlA = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
if (process.argv[2]) {
  assert.equal(htmlA, fs.readFileSync(process.argv[2], 'utf8'), 'The delivered HTML must match the project');
}

// 2. Generative UI & CSP audit
assert(!/:root\s*\{/.test(htmlA), 'Must not declare :root fallback overrides');
assert(!/var\(--vscode-/.test(htmlA), 'Must not reference --vscode-*');
assert(!/var\(--app-/.test(htmlA), 'Must not reference --app-*');
assert(!/\b(h-screen|min-h-screen|100vh)\b/.test(htmlA), 'Must not size top-level containers relative to viewport');
assert(htmlA.includes('https://www.gstatic.com/antigravity/web/dev/tailwindcss.min.js'), 'Must include allowlisted Tailwind');
assert(htmlA.includes('themechange'), 'Must listen for themechange');

const externalUrls = [...new Set([...htmlA.matchAll(/https?:\/\/[^\s"'<>`]+/g)].map(m => m[0]))];
const allowed = externalUrls.every(u =>
  u.includes('gstatic.com/antigravity') ||
  u.includes('generativelanguage.googleapis.com') ||
  u.includes('din-worker.workers.dev')
);
assert(allowed, 'Unexpected external URLs: ' + JSON.stringify(externalUrls));

// 3. DOM ID integrity
const ids = [...new Set([...htmlA.matchAll(/id="([^"]+)"/g)].map(m => m[1]))];
const refs = [...new Set([...htmlA.matchAll(/getElementById\('([^']+)'\)/g)].map(m => m[1]))];
const missing = refs.filter(r => !ids.includes(r));
assert.strictEqual(missing.length, 0, 'Missing HTML IDs: ' + missing.join(', '));

// 4. Extract JS & compile check
const scriptMatches = [...htmlA.matchAll(/<script(?![^>]*src=)[^>]*>([\s\S]*?)<\/script>/g)];
assert.strictEqual(scriptMatches.length, 1, 'Expected exactly 1 inline script block');
const jsCode = scriptMatches[0][1];
new vm.Script(jsCode); // throws on syntax error

// 5. Full runtime test with mocked DOM + Canvas + Web Audio API
function makeParam(val = 0) {
  return {
    value: val,
    setValueAtTime() {},
    linearRampToValueAtTime() {},
    exponentialRampToValueAtTime() {},
    setTargetAtTime(target) { this.target = target; },
    cancelScheduledValues() {},
    cancelAndHoldAtTime() {}
  };
}
function makeNode() {
  return {
    gain: makeParam(1),
    playbackRate: makeParam(1),
    frequency: makeParam(440),
    detune: makeParam(0),
    Q: makeParam(1),
    delayTime: makeParam(0.25),
    pan: makeParam(0),
    threshold: makeParam(-10),
    knee: makeParam(10),
    ratio: makeParam(4),
    attack: makeParam(0.005),
    release: makeParam(0.1),
    connect() { return this; },
    disconnect() {},
    start() {},
    stop() {},
    getByteFrequencyData(arr) { arr.fill(64); }
  };
}
class MockAudioContext {
  constructor() {
    this.sampleRate = 44100;
    this.currentTime = 1.0;
    this.state = 'running';
    this.destination = makeNode();
  }
  resume() { return Promise.resolve(); }
  createGain() { return makeNode(); }
  createOscillator() { return makeNode(); }
  createBiquadFilter() { return makeNode(); }
  createDelay() { return makeNode(); }
  createChannelMerger() { return makeNode(); }
  createConvolver() { return Object.assign(makeNode(), { buffer: null }); }
  createWaveShaper() { return Object.assign(makeNode(), { curve: null, oversample: '2x' }); }
  createDynamicsCompressor() { return makeNode(); }
  createAnalyser() { return Object.assign(makeNode(), { fftSize: 128, frequencyBinCount: 64, smoothingTimeConstant: 0.75 }); }
  createStereoPanner() { return makeNode(); }
  createScriptProcessor() { return makeNode(); }
  createMediaStreamSource() { return makeNode(); }
  createBuffer(ch, len, sr) {
    const chs = Array.from({ length: ch }, () => new Float32Array(len));
    return { sampleRate: sr, duration: len / sr, length: len, numberOfChannels: ch, getChannelData: i => chs[i] };
  }
  createBufferSource() { return Object.assign(makeNode(), { buffer: null }); }
}

const elCache = new Map();
function makeEl(id = '') {
  const listeners = {};
  const classes = new Set();
  return {
    id,
    tagName: 'DIV',
    value: '',
    textContent: '',
    innerHTML: '',
    checked: true,
    disabled: false,
    dataset: {},
    style: { setProperty() {}, left: '', top: '', width: '', height: '', opacity: '', gridTemplateColumns: '' },
    classList: {
      add(...c) { c.forEach(x => classes.add(x)); },
      remove(...c) { c.forEach(x => classes.delete(x)); },
      toggle(c, force) { if (force === undefined) classes.has(c) ? classes.delete(c) : classes.add(c); else force ? classes.add(c) : classes.delete(c); },
      contains(c) { return classes.has(c); }
    },
    addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
    setAttribute() {},
    play() { return Promise.resolve(); },
    appendChild(child) { return child; },
    append(...children) {},
    remove() {},
    focus() {},
    click() { return Promise.all((listeners.click || []).map(fn => fn({target: this}))); },
    closest() { return null; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 420, height: 260 }; },
    getContext() {
      const grad = { addColorStop() {} };
      return {
        setTransform() {}, clearRect() {}, fillText() {}, createRadialGradient: () => grad, createLinearGradient: () => grad,
        fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, stroke() {}, fill() {}, arc() {}, save() {}, restore() {}
      };
    }
  };
}

const storage = new Map();
const sandbox = {
  console,
  Math,
  Date,
  JSON,
  Array,
  Object,
  Map,
  Set,
  Number,
  String,
  Float32Array,
  Uint8Array,
  ArrayBuffer,
  DataView,
  Blob: class MockBlob { constructor(parts, opts) { this.parts = parts; this.type = opts?.type; } },
  URL: { createObjectURL: () => 'blob:mock', revokeObjectURL() {} },
  performance: { now: () => 1000 },
  setTimeout: (fn) => 1,
  clearTimeout() {},
  setInterval: () => 1,
  clearInterval() {},
  requestAnimationFrame: () => 1,
  AudioContext: MockAudioContext,
  SpeechRecognition: class {
    start() {}
    stop() { this.onend(); }
  },
  getComputedStyle: () => ({ getPropertyValue: () => '' }),
  localStorage: {
    getItem: k => storage.get(k) || null,
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: k => storage.delete(k)
  },
  navigator: { clipboard: { writeText: () => Promise.resolve() } },
  document: {
    documentElement: makeEl('html'),
    body: makeEl('body'),
    activeElement: { tagName: 'BODY' },
    getElementById(id) {
      if (!elCache.has(id)) elCache.set(id, makeEl(id));
      return elCache.get(id);
    },
    createElement(tag) { const e = makeEl(); e.tagName = tag.toUpperCase(); return e; },
    querySelectorAll() { return []; },
    querySelector() { return null; }
  },
  window: {}
};
sandbox.window = sandbox;
sandbox.window.addEventListener = () => {};
sandbox.window.devicePixelRatio = 2;

vm.runInNewContext(jsCode, sandbox);
const api = sandbox.window.__DISCO_STUDIO__;
assert(api, 'Expected __DISCO_STUDIO__ test hooks');

// Test A: Key transposition of topline!
const dmNote0 = api.getToplineMidi(api.state.topline[0]); // Dm padBase=62 + 7 = 69 (A4)
assert.strictEqual(dmNote0, 69, 'Dm first topline note should be MIDI 69 (A4)');
api.parseLocalCommand('Bytt til A moll');
assert.strictEqual(api.state.keyId, 'Am', 'Key should switch to Am');
const amNote0 = api.getToplineMidi(api.state.topline[0]); // Am padBase=57 + 7 = 64 (E4)
assert.strictEqual(amNote0, 64, 'Am first topline note must auto-transpose to MIDI 64 (E4)');

// Test B: Fixed word-boundary bug ("heavy", "have", "flute" must NOT turn tracks OFF!)
api.parseLocalCommand('I want to have heavy drums and slap bass');
assert.strictEqual(api.state.tracks.drums.on, true, '"have heavy drums" must keep drums ON (not trigger "av")');
assert.strictEqual(api.state.tracks.drums.mode, 'club', '"heavy drums" should pick club mode');
assert.strictEqual(api.state.tracks.bass.on, true, '"have ... slap bass" must keep bass ON');
assert.strictEqual(api.state.tracks.bass.mode, 'slap', '"slap bass" should pick slap mode');

api.parseLocalCommand('Switch lead to flute');
assert.strictEqual(api.state.tracks.lead.on, true, '"flute" must NOT trigger "ut" turnOff bug');
assert.strictEqual(api.state.tracks.lead.mode, 'flute', '"flute" should set lead mode to flute');

api.parseLocalCommand('Skru av orgel');
assert.strictEqual(api.state.tracks.chords.on, false, '"Skru av orgel" must turn chords OFF');

api.parseLocalCommand('Bytt til Leslie orgel, legg på gitar og stryk og 126 bpm i E moll');
assert.strictEqual(api.state.tracks.chords.on, true, 'Chords should turn ON');
assert.strictEqual(api.state.tracks.chords.mode, 'organ', 'Chords should be Leslie organ');
assert.strictEqual(api.state.tracks.texture.on, true, 'Texture should turn ON');
assert.strictEqual(api.state.tracks.texture.mode, 'both', 'Guitar + strings should select both');
assert.strictEqual(api.state.bpm, 126, 'BPM should be 126');
assert.strictEqual(api.state.keyId, 'Em', 'Key should be Em');

api.parseLocalCommand('D minor 7 into F');
assert.strictEqual(api.state.keyId, 'Dm');
assert.strictEqual(api.state.progId, 'video');

// Live directions must change the mix even when the requested instrument is already on.
api.applyStyle('disco', false);
api.parseLocalCommand('Mer bass');
assert(Math.abs(api.state.tracks.bass.vol - 1.3) < 1e-6);
api.parseLocalCommand('Fjern vokalen og legg på gitar');
assert.equal(api.state.tracks.vocal.on, false);
assert.equal(api.state.tracks.texture.on, true);
api.parseLocalCommand('Fransk house med piano og 132 bpm');
assert.equal(api.state.styleId, 'french');
assert.equal(api.state.tracks.chords.mode, 'piano');
assert.equal(api.state.bpm, 132);
api.parseLocalCommand('Bare bass og trommer');
assert.deepEqual(Object.keys(api.state.tracks).filter(id => api.state.tracks[id].on), ['drums','bass']);
api.parseLocalCommand('Gjør det minimalistisk');
assert.equal(api.state.patterns.kick.reduce((a,b) => a+b), 2);
api.parseLocalCommand('Mer energi uten vokal');
assert.equal(api.state.bpm, 134);
assert.equal(api.state.tracks.vocal.on, false);
assert.equal(api.state.patterns.kick.reduce((a,b) => a+b), 5);
const beforeUnknown = JSON.stringify([api.state.tracks, api.state.bpm, api.state.patterns]);
assert.equal(api.parseLocalCommand('papirfly'), false);
assert.equal(JSON.stringify([api.state.tracks, api.state.bpm, api.state.patterns]), beforeUnknown);
api.parseLocalCommand('Mindre romklang');
assert(Math.abs(api.state.spaceAmt - 0.07) < 1e-6);
api.parseLocalCommand('Bass 75%');
assert.equal(api.state.tracks.bass.vol, 0.75);
api.parseLocalCommand('Bass 75%');
assert.match(elCache.get('commandFeedback').textContent, /allerede/);

// Test C: All 6 style presets
['disco', 'french', 'piano90', 'nudisco', 'studio54', 'video'].forEach(st => {
  api.applyStyle(st, false);
  assert.strictEqual(api.state.styleId, st);
  const chord0 = api.getBarChord(0);
  assert(chord0.midis.length >= 3, 'Chord must have >=3 notes for style ' + st);
});

// Test D: Macro DROP turns drums & bass ON and opens filter
api.state.tracks.drums.on = false;
api.state.tracks.bass.on = false;
api.state.filterCutoff = 600;
api.triggerMacro('drop');
assert.strictEqual(api.state.tracks.drums.on, true, 'DROP must turn drums ON');
assert.strictEqual(api.state.tracks.bass.on, true, 'DROP must turn bass ON');
assert(api.state.filterCutoff >= 14000, 'DROP must open filter');

// Test E: MIDI binary integrity
const midi = api.buildMidiBytes();
assert.strictEqual(String.fromCharCode(midi[0], midi[1], midi[2], midi[3]), 'MThd', 'Valid MIDI header');
const trackCount = (midi[10] << 8) | midi[11];
assert(trackCount >= 4, 'Expected at least 4 MIDI tracks, got ' + trackCount);

// Test F: WAV encoder integrity
const wavBlob = api.encodeWav([new Float32Array(100)], [new Float32Array(100)], 100, 44100);
assert.strictEqual(wavBlob.type, 'audio/wav');
const wavBytes = new Uint8Array(wavBlob.parts[0]);
assert.strictEqual(String.fromCharCode(wavBytes[0], wavBytes[1], wavBytes[2], wavBytes[3]), 'RIFF', 'Valid RIFF header');
assert.strictEqual(String.fromCharCode(wavBytes[8], wavBytes[9], wavBytes[10], wavBytes[11]), 'WAVE', 'Valid WAVE header');
assert.strictEqual(wavBytes.length, 44 + 100 * 4, 'Exact 16-bit stereo PCM byte length');
const peaks = new Float32Array([0.5, 1, 1.5, -1.5]);
const pcm = new Int16Array(api.encodeWav([peaks], [peaks], 4, 44100).parts[0], 44);
assert.equal(pcm[0], 16383);
assert(pcm[2] < pcm[4] && pcm[4] < 32767 && pcm[6] > -32768);

// Test G: Full 64-step audio synthesis stress test across every instrument mode + build->auto-drop
const eng = api.ensureAudio();
Object.values(api.state.tracks).forEach(tr => { tr.on = true; });
const modeMatrix = [
  { drums: '909', tambourine: 'groove', bass: 'octave', chords: 'synth', texture: 'guitar', arp: 'up', vocal: 'ah', lead: 'synth' },
  { drums: 'club', tambourine: 'fast', bass: 'slap', chords: 'organ', texture: 'strings', arp: 'down', vocal: 'ee', lead: 'flute' },
  { drums: 'funk', tambourine: 'shaker', bass: 'moog', chords: 'piano', texture: 'both', arp: 'updown', vocal: 'hey', lead: 'pluck' },
  { drums: '909', tambourine: 'groove', bass: 'acid', chords: 'rhodes', texture: 'both', arp: 'rnd', vocal: 'ah', lead: 'synth' }
];
modeMatrix.forEach((modes, idx) => {
  Object.entries(modes).forEach(([id, m]) => { api.state.tracks[id].mode = m; });
  for (let s = 0; s < 16; s++) {
    api.runStepOnEngine(eng, s, idx, 1.0 + s * 0.125, { offline: false });
  }
});
// Verify build auto-climax transitions cleanly into DROP
api.triggerMacro('build');
assert.strictEqual(api.state.macro, 'build');
for (let s = 0; s < 16; s++) {
  api.runStepOnEngine(eng, s, 0, 5.0 + s * 0.125, { offline: false });
}
assert.strictEqual(api.state.macro, null, 'Build must complete after 16 steps');
assert.strictEqual(api.state.pendingDrop, true, 'Build climax must schedule DROP crash');
api.runStepOnEngine(eng, 0, 1, 7.0, { offline: false });
assert.strictEqual(api.state.pendingDrop, false, 'DROP crash must fire on next downbeat');

// Test H: Pitch detector accuracy on D4 (293.66 Hz), low male hum E2 (82.41 Hz), and silence
function makeSine(hz, sr = 48000, len = 2048, amp = 0.08) {
  const b = new Float32Array(len);
  for (let i = 0; i < len; i++) b[i] = Math.sin(2 * Math.PI * hz * i / sr) * amp;
  return b;
}
const pD4 = api.detectPitchAutoCorr(makeSine(293.66, 48000, 2048, 0.04), 48000);
assert(Math.abs(pD4.hz - 293.66) < 4, 'D4 pitch detection failed: ' + pD4.hz);
const pE2 = api.detectPitchAutoCorr(makeSine(82.41, 48000, 2048, 0.04), 48000);
assert(Math.abs(pE2.hz - 82.41) < 3, 'Low male E2 pitch detection failed: ' + pE2.hz);
const pQuiet = api.detectPitchAutoCorr(new Float32Array(2048), 48000);
assert.strictEqual(pQuiet.hz, -1, 'Silence must return -1');

// Recorded vocals work without credentials, with the same timing in every mode.
assert(!/elevenlabs|speech-to-speech/i.test(htmlA));
api.parseLocalCommand('Skru av min vokal');
assert.equal(api.state.tracks.aiVocal.on, false);
const cutoff = api.state.filterCutoff;
for (const [command, mode] of [
  ['Kvinnevokal', 'octave'], ['Lys stemme', 'bright'], ['Original', 'clean'],
  ['Diva', 'diva'], ['Fransk vokal', 'french'], ['Lys oktav', 'octave']
]) {
  assert(api.parseLocalCommand(command));
  assert.equal(api.state.tracks.aiVocal.on, true);
  assert.equal(api.state.tracks.aiVocal.mode, mode);
  assert.equal(api.state.filterCutoff, cutoff);
  eng.playVocalLoopBuffer(1.0, eng.ctx.createBuffer(1, 44100, 44100), 0.9, mode, 0.25);
}
for (const sr of [44100, 48000]) {
  const low = makeSine(110, sr, sr / 2, 0.4);
  const original = low.slice();
  for (const octave of [false, true]) {
    const result = api.shapeVocal(low, sr, octave);
    assert.equal(result.length, original.length);
    assert.deepEqual(low, original);
    assert(result.every(x => Number.isFinite(x) && Math.abs(x) < 1));
    const middle = Math.floor(sr / 4);
    const pitch = api.detectPitchAutoCorr(result.subarray(middle, middle + 4096), sr);
    assert(Math.abs(pitch.hz - (octave ? 220 : 110)) < 3, 'Unexpected pitch ' + pitch.hz);
  }
  assert(api.shapeVocal(new Float32Array(2048), sr, true).every(sample => sample === 0));
}

// Read emitted MIDI chunks back independently, including program changes and swing.
function readMidiChannels(bytes) {
  const file = Buffer.from(bytes);
  const channels = new Map();
  let offset = 14;
  function readLength() {
    let value = 0;
    let byte;
    do {
      byte = file.readUInt8(offset++);
      value = value * 128 + (byte & 127);
    } while (byte & 128);
    return value;
  }
  for (let track = 0; track < file.readUInt16BE(10); track++) {
    assert.equal(file.toString('ascii', offset, offset + 4), 'MTrk');
    const end = offset + 8 + file.readUInt32BE(offset + 4);
    offset += 8;
    let tick = 0;
    while (offset < end) {
      tick += readLength();
      const status = file.readUInt8(offset++);
      if (status === 255) {
        const type = file.readUInt8(offset++);
        const size = readLength();
        offset += size;
        if (type === 47) assert.equal(tick, 4 * 4 * 480);
      } else if ((status & 240) === 192) {
        offset++;
      } else {
        const note = file.readUInt8(offset++);
        const velocity = file.readUInt8(offset++);
        assert(note < 128 && velocity < 128);
        if ((status & 240) === 144) {
          const id = status & 15;
          if (!channels.has(id)) channels.set(id, []);
          channels.get(id).push({ tick, note, velocity });
        }
      }
    }
    assert.equal(offset, end);
  }
  assert.equal(offset, file.length);
  return channels;
}
api.parseLocalCommand('Mer energi');
api.state.tracks.arp.mode = 'down';
const parts = readMidiChannels(api.buildMidiBytes());
assert.deepEqual(Array.from(parts.keys()).sort(), [0,1,2,3,4,5,6,9]);
assert.equal(parts.get(6).length, 16);
assert.equal(parts.get(3).length, 64);
assert(parts.get(3)[0].note > parts.get(3)[1].note);
assert(parts.get(3)[1].tick > 120);
api.parseLocalCommand('Bare bass og trommer');
api.parseLocalCommand('Bass 0%');
assert.deepEqual(Array.from(readMidiChannels(api.buildMidiBytes()).keys()), [9]);
assert.equal(api.parseLocalCommand('Skru på gitar og stryk'), true);
api.parseLocalCommand('Ta bort gitar og legg på orgel');
assert.equal(api.state.tracks.texture.mode, 'strings');
assert.equal(api.state.tracks.texture.on, true);
assert.equal(api.state.tracks.chords.mode, 'organ');
assert.equal(api.state.tracks.chords.on, true);
// All starting songs have their own melody, bass, harmony and beat. Compare
// actual note scheduling to the MIDI file so a changed label cannot pass.
function testStartingSongs() {
  const state = api.state;
  const signatures = new Map([0, 1, 2, 9].map(channel => [channel, new Set()]));
  const originalVolume = state.masterVol;
  const singer = state.tracks.aiVocal;
  for (const [id, key, bpm, lead, bass] of [
    ['neon', 'Dm', 122, 'synth', 'octave'],
    ['riviera', 'Fm', 124, 'synth', 'moog'],
    ['studio79', 'Gm', 120, 'pluck', 'slap'],
    ['ibiza94', 'Am', 126, 'flute', 'octave']
  ]) {
    assert(api.selectSong(id, true));
    assert.equal(state.songId, id);
    assert.equal(state.keyId, key);
    assert.equal(state.bpm, bpm);
    assert.equal(state.tracks.lead.mode, lead);
    assert.equal(state.tracks.bass.mode, bass);
    assert.equal(state.tracks.aiVocal, singer);
    assert.equal(state.masterVol, originalVolume);
    assert.equal(state.macro, null);
    const channels = readMidiChannels(api.buildMidiBytes());
    const melody = channels.get(2);
    const phrase = state.topline.length;
    assert.equal(melody.length, 2 * phrase);
    const pitches = melody.map(event => event.note);
    if (id === 'neon') {
      assert.deepEqual(pitches.slice(0, phrase), [69,65,67,62,65,69,67,69,72,69,67,65,64]);
      assert.deepEqual(pitches.slice(phrase), pitches.slice(0, phrase));
    } else {
      assert.equal(state.backingVersion, 2);
      assert.deepEqual(pitches.slice(0, 4), pitches.slice(phrase, phrase + 4), 'Opening motif must return');
      assert.notDeepEqual(pitches.slice(phrase - 5, phrase), pitches.slice(-5), 'Vary the last bar');
      assert(new Set(melody.map(n => n.velocity)).size > 3, 'Preserve accents');
      assert.equal(state.tracks.arp.on, false);
    }
    for (const [ch, variants] of signatures) {
      const notes = channels.get(ch);
      assert(notes.length > 8);
      // Ignore volume, tempo, swing and simple key changes.
      variants.add(JSON.stringify(notes.map(n => [Math.round(n.tick / 120), n.note - notes[0].note])));
    }
    const events = [[], [], []];
    const collect = (channel, t, pitch) => events[channel].push([Math.round(t * bpm * 8), pitch]);
    const spy = {
      ...eng,
      playBass(t, m) { collect(1, t, m); },
      playLead(t, m) { collect(2, t, m); },
      playChord(t, notes) { notes.forEach(m => collect(0, t, m)); }
    };
    for (let step = 0; step < 64; step++) {
      api.runStepOnEngine(spy, step % 16, Math.floor(step / 16), step * 15 / bpm);
    }
    events.forEach((notes, channel) => assert.deepEqual(notes,
      channels.get(channel).map(n => [n.tick, n.note]), id + ' playback vs MIDI, channel ' + channel));
    state.topline[0].semi = -42;
    state.patterns.kick[0] = 0;
  }
  for (const [channel, variants] of signatures) assert.equal(variants.size, 4, 'Distinct parts on channel ' + channel);
  assert(api.parseLocalCommand('Bytt til Riviera'));
  assert.equal(state.topline[0].semi, -42);
  assert(api.selectSong('riviera', true));
  assert.equal(state.topline[0].semi, 15);
  assert.equal(state.patterns.kick[0], 1);
  assert(api.parseLocalCommand('sett tre'));
  assert.equal(state.songId, 'studio79');
  assert(api.parseLocalCommand('Ibiza 94'));
  assert.equal(state.songId, 'ibiza94');
  assert(api.parseLocalCommand('Bytt melodi til blås'));
  assert.equal(state.tracks.lead.mode, 'brass');
  assert(api.parseLocalCommand('Bytt melodi til puls'));
  assert.equal(state.tracks.lead.mode, 'pulse');
  assert(api.parseLocalCommand('Neon Disco'));
  assert(api.selectSong('neon', true));
  assert.equal(state.topline[0].semi, 7);
  assert.equal(state.patterns.kick[0], 1);
  assert.equal(api.selectSong('unknown'), false);
  assert.equal(state.songId, 'neon');
}
testStartingSongs();
async function testMicLevels() {
  let streams = 0;
  sandbox.navigator.audioSession = {type: 'playback'};
  sandbox.navigator.mediaDevices = {getUserMedia: async () => {
    streams++;
    return {getTracks: () => [{stop() { streams--; }}]};
  }};
  const master = eng.masterGain.gain;
  const level = param => param.target ?? param.value;
  const music = () => level(master) * (eng.monitorGain ? level(eng.monitorGain.gain) : 1);
  const original = api.state.masterVol;
  const input = (id, value) => elCache.get(id).oninput({target: {value: String(value)}});
  for (const id of ['singVocalBtn', 'humBtn', 'voiceBtn']) {
    const button = elCache.get(id);
    await button.click();
    assert.equal(sandbox.navigator.audioSession.type, 'play-and-record');
    assert.equal(streams, id === 'voiceBtn' ? 0 : 1);
    assert.equal(music(), original, id + ' lowered music to ' + music() / original);
    input('sliderMicMusic', 65);
    assert.equal(music(), original * 0.65);
    assert.equal(level(master), original, 'Monitor control changed the recording bus');
    input('sliderMaster', 50);
    assert.equal(music(), 0.5 * 0.65);
    await button.click();
    assert.equal(streams, 0);
    assert.equal(sandbox.navigator.audioSession.type, 'playback');
    assert.equal(music(), 0.5);
    input('sliderMaster', original * 100);
    input('sliderMicMusic', 100);
  }
  sandbox.navigator.mediaDevices.getUserMedia = async () => { throw Error('Denied'); };
  input('sliderMicMusic', 0);
  for (const id of ['humBtn', 'singVocalBtn']) {
    await elCache.get(id).click();
    assert.equal(sandbox.navigator.audioSession.type, 'playback');
    assert.equal(music(), original, 'Mic rejection left the monitor muted');
  }
}
testMicLevels().then(() => console.log('ALL CHECKS PASSED!')).catch(err => {
  console.error(err);
  process.exitCode = 1;
});
console.log({
  bytes: Buffer.byteLength(htmlA, 'utf8'),
  lines: htmlA.split(/\r?\n/).length,
  ids: ids.length,
  refs: refs.length,
  missingIds: missing.length,
  midiBytes: midi.length,
  midiTracks: trackCount
});
