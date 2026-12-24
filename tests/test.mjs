/* node tests/test.mjs sim.wasm path/to/schwung/src/ [0/3: the first of three parts]
 * The real ui.js + the real dsp + a model of Move and of the hands of a player. */
import fs from 'fs'; import assert from 'assert'; import os from 'os';
const [, , WASM, R, PART = '0/1'] = process.argv, FR = 128 / 44.1;
const mod = new WebAssembly.Module(fs.readFileSync(WASM)), imports = {};
for (const i of WebAssembly.Module.imports(mod)) (imports[i.module] ??= {})[i.name] = () => 0;
const W = new WebAssembly.Instance(mod, imports).exports; W._initialize?.();
const get = (w, i = 0) => W.get(w, i), put = (w, v) => W.put_(w, v), mem = () => new Uint8Array(W.memory.buffer, W.mem(), 4096);

/* ---------- Schwung ---------- */
let T, files, said, shown, lines, exits, view, corun, overlay, live, loaded;
Date.now = () => Math.floor(T);
Object.assign(globalThis, {
    clear_screen() { lines = []; }, text_width: s => s.length * 6,
    print(x, y, s) { assert(typeof s === 'string' && !/undefined|NaN|null/.test(s), 'prints ' + s); assert(x >= 0 && x + s.length * 6 <= 129 && y <= 56, 'off screen: ' + s); lines.push(s); shown = lines.join('|'); },
    fill_rect(x, y, w, h) { assert([x, y, w, h].every(Number.isInteger) && x >= 0 && y >= 9 && w > 0 && h > 0 && x + w <= 128 && y + h <= 64, 'off screen ' + [x, y, w, h]); }, draw_rect(...a) { fill_rect(...a); },
    host_read_file: f => files[f] ?? null, host_write_file(f, s) { files[f] = String(s); return true; },
    host_exit_module() { exits++; onUnload(); }, shadow_request_exit() {}, host_send_screenreader(t) { said.push(t); }, host_announce_screenreader(t) { said.push(t); }, shadow_get_move_ui_mode: () => view,
    host_module_set_param_blocking(k, v) { assert.equal(typeof v, 'string'); mem().set(new TextEncoder().encode(k + '\0' + v + '\0')); W.param(); return true; },
    host_module_get_param(k) { if (!loaded) return null; mem().set(new TextEncoder().encode(k + '\0')); const n = W.ask(); return n < 0 ? null : new TextDecoder().decode(mem().slice(0, n)); },
    move_midi_inject_to_move(p) { W.injected(...p); },
    stay_in_shadow_get: () => live[0], stay_in_shadow_set_shm(v) { live[0] = v; }, shadow_ui_trigger_get: () => live[1], shadow_ui_trigger_set_shm(v) { live[1] = v; },
    shadow_corun_begin_cede(t, id, cede, f) { corun = { cede, f }; }, shadow_corun_set_led_cede_mask(m) { corun.led = m; }, shadow_corun_state: () => ({ keep_mask: ~corun.cede }), shadow_corun_overlay(on) { overlay = on; },
    CORUN_TARGET_MOVE_NATIVE: 2, CORUN_F_OWN_BACK: 1, CORUN_GRP_TRANSPORT: 0xE000 | 1 << 17, CORUN_GRP_EDIT: 0xF << 18, CORUN_GRP_NAV: 0xF << 22
});
['OLED', 'PADS', 'STEPS', '', 'JOG', 'TRACK_BUTTONS', 'KNOBS', 'MASTER', 'SHIFT', 'BACK', 'MENU', 'TOUCH', 'MUTE'].forEach((n, i) => { globalThis['CORUN_GRP_' + n] = 1 << i; });
const tmp = os.tmpdir() + '/answer_ui_' + process.pid + '.mjs';
fs.writeFileSync(tmp, fs.readFileSync(new URL('../answer-back/ui.js', import.meta.url), 'utf8').replaceAll('/data/UserData/schwung/shared/', R + 'shared/'));
await import(tmp); fs.unlinkSync(tmp);

/* ---------- playing it ---------- */
let F = 0, due = [], bpm = 120;                              /* due: what the hands will do, [ms, note, velocity] */
const now = () => get(11);
const frame = () => {
    T += FR; while (due.length && due[0][0] <= now()) { const [, n, v] = due.shift(); W.hand(n, v); }
    W.frame_step(); if (++F % 5 === 0 && !exits) tick();
};
const run = ms => { for (let i = 0; i < ms / FR; i++) frame(); }, until = b => { while (get(0) < b) frame(); };
const cc = (n, v) => onMidiMessageInternal([0xB0, n, v]), back = () => { cc(51, 127); cc(51, 0); }, wheel = d => cc(14, d > 0 ? 1 : 127), click = () => { cc(3, 127); cc(3, 0); };
const open = (o = {}) => {
    T = 1e6; files = o.files || {}; said = []; shown = ''; exits = 0; view = 2; corun = null; overlay = -1; live = [1, 2]; loaded = 1; due = []; bpm = o.bpm || 120;
    W.sim_reset(); put(1, bpm); put(2, o.track ?? 1); put(3, o.drum ? 15 : 0); if (o.play) put(0, 1);
    if (o.daring !== undefined) files['/data/UserData/schwung/modules/tools/answer-back/config.json'] = JSON.stringify({ daring: o.daring });
    init(); run(100);
};
const ms = 60000;
/* A phrase: [beat, pad or pads, beats held, velocity]. late: how unsteady the hand is, in ms. */
let seed = 7; const rnd = () => { seed = seed * 1103515245 + 12345 & 0x7fffffff; return seed / 0x7fffffff; };
const hands = (notes, late = 0) => {
    const t0 = now() + 1;
    for (const [b, p, len = .4, v = 90] of notes) [p].flat().forEach((q, i) => { const a = t0 + b * ms / bpm + late * rnd() + i * 4; due.push([a, 68 + q, v], [a + len * ms / bpm, 68 + q, 0]); });
    due.sort((a, b) => a[0] - b[0] || a[2] - b[2]);
};
const phrase = (notes, late) => { hands(notes, late); while (due.length) frame(); };
/* What Move played since event `from`: [ms, beat, pad, velocity, ms held] */
const played = (from = 0) => { const out = []; for (let i = from; i < get(1); i++) { const v = get(5, i); if (v) out.push([get(2, i), get(3, i), get(4, i), v, 0]); else { const n = out.findLast(x => x[2] === get(4, i) && !x[4]); if (n) n[4] = get(2, i) - n[0]; } } return out; };
const answer = (most = 9000) => { const from = get(1), t = now(); while (get(10) !== 3 && now() - t < most) frame(); while (get(10) === 3) frame(); run(30); return played(from); };
const begins = () => { for (const t = now(); get(10) !== 3; frame()) assert(now() - t < 9000, 'no answer'); };
const clean = () => { run(200); assert.equal(get(6), 0, 'a pad is stuck'); assert.equal(get(7), 0, 'launched a clip'); assert.equal(get(8), 0, 'let go of a pad under a finger'); assert.equal(get(9), 0, 'struck a pad twice'); };
const pads = a => a.map(x => x[2]), beats = notes => Math.max(...notes.map(n => n[0]));
const TUNE = [[0, 8, .4, 100], [.5, 10, .4, 80], [1, 11, .9, 95], [2, 13, .4, 85], [2.5, 11, .4, 70], [3, 10, .8, 90]];
const RIFF = [[0, 0, .2], [.75, 0, .2], [1, 3, .2], [1.5, 5, .4], [2.25, 3, .2], [2.5, 0, .6]];
const LICKS = [TUNE, RIFF, [[0, 13, .3], [.5, 14, .3], [1, 13, .3], [1.5, 11, .3], [2, 10, 1]], [[0, 10, .4], [1, 8, .4], [1.5, 10, .4], [2, 11, .4], [3, 8, 1]], [[0, [8, 10, 13], .8], [1, [8, 11, 14], .8], [2, [8, 10, 13], 1.5]]];

let n = 0, bad = 0, all = 0; const [part, parts] = PART.split('/').map(Number);
const t = (name, f) => { if (all++ % parts !== part || (process.env.ONLY && !name.includes(process.env.ONLY))) return; try { f(); n++; console.log('ok  ', name); } catch (e) { bad++; console.log('FAIL', name, '|', e.message.split('\n').slice(0, 4).join(' '), process.env.V ? e.stack : ''); } };

t('says what to do, shares Move, and leaves things as they were', () => {
    open(); assert(/Play some/.test(shown), shown); assert.equal(overlay, 1);
    assert(!(corun.cede & (1 | 1 << 4 | 1 << 9 | 1 << 8)), 'screen, wheel, Back and Shift are ours'); assert(corun.cede & 2 && corun.cede & 4 && corun.cede & 1 << 5 && corun.cede & 1 << 14);
    assert.deepEqual(live, [0, 1]); cc(49, 127); assert.equal(overlay, 0); assert.deepEqual(live, [0, 2]); cc(49, 0); assert.equal(overlay, 1);
    back(); run(600); assert.equal(exits, 1); assert.deepEqual(live, [1, 2]);
});
t('answers a phrase soon after it, once, and it is your turn again', () => {
    for (const b of [70, 120, 170]) { open({ bpm: b }); phrase(TUNE); const end = now(), a = answer(); run(200); assert(a.length >= 3, 'only ' + a.length); assert(a[0][0] - end > 250 && a[0][0] - end < 1300, 'after ' + (a[0][0] - end)); assert(/Your turn/.test(shown), shown); const c = get(1); run(5000); assert.equal(get(1), c); clean(); }
});
t('only pads you have played, and never just the same back', () => {
    for (let i = 0; i < 60; i++) { open({ daring: i % 5, play: i & 1, drum: i % 3 === 0 }); const used = new Set(), l = LICKS[i % LICKS.length]; for (let k = 0; k <= i % 3; k++) { const m = LICKS[(i + k) % LICKS.length]; m.flatMap(x => x[1]).forEach(p => used.add(p)); phrase(m, 15); const a = answer(); assert(a.length); pads(a).forEach(p => assert(used.has(p), 'pad ' + p)); assert.notDeepEqual(pads(a), m.flatMap(x => x[1])); } clean(); }
});
t('with Move running: a whole number of half bars later, and in the groove', () => {
    const swing = [[0, 8, .3], [.66, 10, .2], [1, 11, .3], [1.66, 13, .2], [2, 11, .3], [2.66, 10, .2]], places = [0, .66];
    for (const at of [4, 5.5, 10.25]) for (const b of [90, 128]) { open({ play: 1, bpm: b }); until(at); phrase(swing); const a = answer(), off = (a[0][1] - at) / 2; assert(Math.abs(off - Math.round(off)) < .025, 'starts at ' + a[0][1]);
        for (const x of a) { const p = ((x[1] - at) % 1 + 1) % 1; assert(Math.min(...places.map(q => Math.min(Math.abs(p - q), 1 - Math.abs(p - q)))) < .06, 'out of the groove at ' + p); } clean(); }
});
t('as long as what you played, more or less', () => {
    const off = []; for (let i = 0; i < 80; i++) { const l = LICKS[i % LICKS.length]; open({ play: 1, daring: i % 5 }); phrase(LICKS[(i + 1) % 5]); answer(); phrase(l, 10); const a = answer(); off.push(Math.abs(a.at(-1)[1] - a[0][1] - beats(l))); } off.sort((a, b) => a - b); assert(off[60] <= .6 && off[79] <= 1.6, off[60] + ' ' + off[79]);
});
t('your touch: velocities and lengths are ones you played', () => {
    open(); phrase(TUNE); const a = answer(); const v = new Set(TUNE.map(x => x[3])); a.forEach(x => { assert(v.has(x[3]), 'velocity ' + x[3]); assert(TUNE.some(y => Math.abs(y[2] * 500 - x[4]) < 25) || x[4] < 480, 'held ' + x[4]); });
});
t('waits while you are still playing', () => {
    open(); for (const gap of [.5, .75, 1]) { const c = get(1); phrase([0, 1, 2, 3, 4, 5, 6, 7].map(i => [i * gap, 8 + i % 5, gap * .6])); assert.equal(get(1), c, 'broke in, gap ' + gap); answer(); }
    open(); phrase([0, 1, 2, 3].map(i => [i * 4, [8 + i, 10 + i, 12 + i], 3.7])); assert.equal(get(1), 0, 'broke in between chords'); assert(answer().length >= 3); clean();
});
t('a rest in a groove is not the end of it', () => {
    const beat = [[0, [0, 2], .12], [.5, 2, .12], [.75, 0, .12], [1, [1, 2], .12], [1.75, 1, .12], [2, [0, 2], .12], [2.5, 2, .12], [2.75, 1, .12], [3, 1, .12]];
    for (const b of [80, 96, 120, 160]) { open({ play: 1, bpm: b, drum: 1 }); until(4); phrase(beat, 10); assert.equal(get(1), 0, 'broke in at ' + b); const a = answer(); assert.equal(get(16), 9, 'heard ' + get(16) + ' steps'); const off = (a[0][1] - 4) / 2; assert(Math.abs(off - Math.round(off)) < .025, 'starts at ' + a[0][1]); assert(a[0][1] < 8.1, 'waited until ' + a[0][1]); clean(); }
    open({ play: 1 }); until(4); phrase([0, 1, 2, 3, 4, 5, 6, 7].map(i => [i, 8 + i % 5, .5]), 20); assert.equal(get(1), 0, 'broke in between quarter notes');
});
t('does not recite an old phrase', () => {
    let whole = 0; for (let i = 0; i < 60; i++) { open({ play: i & 1, daring: i % 3 }); const old = []; for (let k = 0; k < 4; k++) { const l = LICKS[(i + k) % 4]; phrase(l, 10); old.push(l.map(x => x[1]).join()); if (old.includes(pads(answer()).join())) whole++; } } assert(whole <= 12, whole + ' of 240'); /* 1 to 9 in 24 random starts */
});
t('to Session view just before the answer: no clip is launched', () => {
    for (let i = 0; i < 60; i++) { open({ play: i & 1 }); phrase(TUNE); run(i * 18); W.button(50, 127); put(5, 1); for (let k = 0; k < 20; k++) frame(); view = 1; run(3000); clean(); }
});
t('one tap is not a phrase', () => { open(); phrase([[0, 8]]); run(4000); assert.equal(get(1), 0); });
t('play on and it is quiet at once; your own pad is left alone', () => {
    for (let i = 0; i < 40; i++) { open({ play: i & 1 }); phrase(LICKS[i % 5]); begins(); run(20 + i * 37); if (get(10) !== 3) continue; const p = i % 3 ? 20 : played().at(-1)?.[2] ?? 8; W.hand(68 + p, 100); run(12); const c = played().length; run(400); assert.equal(played().length, c, 'went on'); assert.equal(get(8), 0); assert.equal(get(6), 0); W.hand(68 + p, 0); clean(); }
});
t('any button ends it at once: in Session view a pad would launch a clip', () => {
    for (const b of [50, 40, 86, 85, 49, 62]) for (let i = 0; i < 12; i++) { open({ play: 1 }); phrase(LICKS[i % 5]); begins(); run(i * 60); if (get(10) !== 3) continue; W.button(b, 127); frame(); run(9); put(5, 1); view = 1; run(3000); clean(); }
    open(); phrase(TUNE); view = 1; put(5, 1); run(4000); assert.equal(get(1), 0); assert(/Press a.track/.test(shown), shown);
});
t('a chord over the answer: every finger is heard, once, and nothing is stuck', () => {
    let n = 0; const frames = k => { while (k--) frame(); };
    for (const gaps of [[0], [1], [2], [3], [4], [0, 0], [1, 1], [2, 2], [3, 3], [2, 0], [0, 2], [1, 1, 1], [2, 2, 2], [3, 2, 3], [0, 0, 0]]) for (let i = 0; i < 8; i++) for (const tap of [2, 5, 60]) {
        open({ play: i & 1 }); phrase(LICKS[i % 5]); begins(); run(30 + i * 90); const rings = get(6); if (get(10) !== 3 || !rings) continue; const p = 31 - Math.clz32(rings & -rings), all = [24, 26, 28].slice(0, gaps.length); n++;
        all.forEach((q, k) => { W.hand(68 + q, 100); frames(gaps[k]); }); W.hand(68 + p, 100); if (i & 2) W.hand(68 + 30, 100); frames(tap); if (tap > 20) assert(!(get(17) >> p & 1), 'silenced under a finger, gaps ' + gaps); W.hand(68 + p, 0); if (i & 2) W.hand(68 + 30, 0); all.forEach(q => W.hand(68 + q, 0)); run(200);
        assert.equal(get(6), 0, 'stuck, gaps ' + gaps + ' held ' + tap); if (tap > 20) clean();
    } assert(n > 150, 'only ' + n);
    /* on the very pad the answer has just struck, before Move has heard that strike */
    let m = 0; for (let i = 0; i < 40; i++) for (const tap of [1, 2, 60]) { open({ play: i & 1 }); phrase(LICKS[i % 5]); begins(); let p = 0, q = 0, skip = i >> 3; while (get(10) === 3) { frame(); const r = get(18) & ~get(6); if (r && !skip--) { p = 31 - Math.clz32(r & -r); q = 1; break; } } if (!q) continue; m++;
        W.hand(68 + p, 100); frames(tap); if (tap > 20) assert(!(get(17) >> p & 1), 'silenced under a finger'); W.hand(68 + p, 0); run(200); assert.equal(get(6), 0, 'stuck after a tap of ' + tap); } assert(m > 60, 'only ' + m);
});
t('no notes for sure under the pads: silent, and a track button helps', () => {
    for (const v of [0, 1, 3]) { open(); view = v; put(5, 1); run(100); assert(/Press a.track/.test(shown), shown); phrase(TUNE); run(4000); assert.equal(get(7), 0, 'launched a clip'); assert.equal(get(12, 1), 0, 'learned clips'); }
    for (const v of [0, 1]) { open(); view = v; put(5, 1); run(100); W.button(49, 127); run(20); W.button(42, 127); run(20); W.button(42, 0); W.button(49, 0); run(100); assert(/Press a.track/.test(shown), 'Shift + track is something else');
        W.button(42, 127); run(100); W.button(42, 0); run(100); assert(/Play some/.test(shown), shown); phrase(TUNE); assert(answer().length); clean();
        W.button(50, 127); frame(); put(5, 1); W.button(50, 0); run(100); phrase(TUNE); run(4000); clean(); }
});
t('another set: forgets the old one', () => { open(); for (const l of LICKS) { phrase(l); answer(); } view = 3; run(200); view = 2; run(200); assert(/Play some/.test(shown), shown); phrase(RIFF); const r = new Set(RIFF.map(x => x[1])), a = pads(answer()); assert(a.length); a.forEach(p => assert(r.has(p), 'pad ' + p)); clean(); });
t('3/4: starts where the phrase did in the bar', () => {
    for (const from of [6, 10]) for (const b of [90, 150]) { open({ play: 1, bpm: b }); put(6, 3); run(100); until(from); phrase([0, 1, 2, 3, 4, 5].map(i => [i, 8 + i % 5, .4])); const off = (answer()[0][1] - from) / 3; assert(Math.abs(off - Math.round(off)) < .025, 'starts at ' + off + ' bars'); clean(); }
});
t('slow and short notes with Move stopped are one phrase', () => { for (const s of [1, 1.5, 2]) { open(); phrase([0, 1, 2, 3, 4].map(i => [i * s * 2, 8 + i, .4])); assert.equal(get(1), 0, 'broke in, ' + s + ' s'); assert(answer().length >= 2); assert.equal(get(16), 5); clean(); } });
t('knobs, wheel and volume do not end it', () => { open(); phrase(TUNE); begins(); for (const k of [71, 78, 79, 14]) { W.button(k, 1); run(30); assert.equal(get(10), 3); } answer(); clean(); });
t('pads as shortcuts are not learned', () => {
    open(); for (const b of [49, 58, 60, 88, 119]) { W.button(b, 127); run(20); phrase(TUNE); W.button(b, 0); run(20); } W.hand(20, 127); phrase(TUNE); W.hand(20, 0); run(3000); assert.equal(get(12, 1), 0); assert.equal(get(1), 0); phrase(TUNE); assert(answer().length);
});
t('each track by itself', () => {
    open(); phrase(TUNE); answer(); put(2, 0); run(60); phrase(RIFF); const r = new Set(RIFF.map(x => x[1])); pads(answer()).forEach(p => assert(r.has(p))); assert(/Track 1/.test(shown)); put(2, 1); run(60); assert(/Knows 6/.test(shown), shown); click(); const u = new Set(TUNE.map(x => x[1])), a = answer(); assert(a.length); pads(a).forEach(p => assert(u.has(p)));
    put(4, 0); run(60); phrase(RIFF); assert(answer().length, 'works when Schwung does not know the track'); clean();
});
t('click: another answer; not the same one every time', () => {
    open({ play: 1, daring: 2 }); phrase(TUNE); const s = new Set([pads(answer()).join()]); for (let i = 0; i < 12; i++) { click(); s.add(pads(answer()).join()); } assert(s.size >= 5, s.size + ' kinds'); clean(); open(); click(); run(2000); assert.equal(get(1), 0);
});
t('the wheel: from close to free', () => {
    const like = d => { let same = 0, all = 0; for (let i = 0; i < 60; i++) { open({ daring: d }); LICKS.forEach((l, k) => { if (k !== i % 5) { phrase(l); answer(); } }); const l = LICKS[i % 5]; phrase(l); const a = pads(answer()), b = l.flatMap(x => x[1]); for (let k = 1; k < a.length; k++) { all++; if (b.some((x, j) => j && x === a[k] && b[j - 1] === a[k - 1])) same++; } } return same / all; };
    const s = [0, 2, 4].map(like); assert(s[0] > s[1] && s[1] > s[2] && s[0] > .45 && s[2] > .1, s.map(x => x.toFixed(2)).join(' ')); if (process.env.V) console.log(s);
    open(); for (let i = 0; i < 9; i++) wheel(1); assert.equal(said.at(-1), 'Answers very free'); for (let i = 0; i < 9; i++) wheel(-1); assert.equal(said.at(-1), 'Answers very close'); back(); run(600); const keep = files; open({ files: keep }); wheel(1); assert.equal(said.at(-1), 'Answers close');
    exits = 1; onUnload(); open({ files }); wheel(1); assert.equal(said.at(-1), 'Answers halfway', 'kept when closed from outside'); open({ daring: 'x' }); wheel(1); assert.equal(said.at(-1), 'Answers halfway');
});
t('Play or Stop in the middle: nothing stuck, goes on listening', () => { for (let i = 0; i < 30; i++) { open({ play: i & 1 }); hands(TUNE); run(i * 130); put(0, !(i & 1)); while (due.length) frame(); run(3000); clean(); phrase(TUNE); assert(answer().length); clean(); } });
t('much more than it can remember', () => { open({ bpm: 170 }); for (let k = 0; k < 12; k++) { phrase(Array.from({ length: 220 }, (_, i) => [i / 4, (i * 7 + k * 3) % 23, .2])); assert(answer().length > 10); assert(get(12, 1) <= 1024); } clean(); });
t('Schwung is old, or dsp.so is missing: says so, and Back still leaves', () => {
    const f = globalThis.shadow_corun_begin_cede; delete globalThis.shadow_corun_begin_cede; open(); assert(/Update Schwung/.test(shown), shown); back(); run(600); assert.equal(exits, 1); globalThis.shadow_corun_begin_cede = f;
    T = 1e6; files = {}; exits = 0; loaded = 0; W.sim_reset(); init(); run(100); assert(/Loading/.test(shown), shown); run(5200); assert(/didn't load/.test(shown), shown); back(); run(600); assert.equal(exits, 1); assert.deepEqual(live, [1, 2]);
});
t('left or closed in the middle of an answer: nothing rings', () => {
    for (let i = 0; i < 30; i++) { open(); phrase(LICKS[i % 5]); begins(); run(i * 45); if (i & 1) { back(); run(700); assert.equal(exits, 1); } else { exits = 1; onUnload(); for (let k = 0; k < 40; k++) W.frame_step(); } assert.equal(get(6), 0); assert.deepEqual(live, [1, 2]); }
    open(); phrase(TUNE); begins(); exits = 1; for (let k = 0; k < 900; k++) W.frame_step(); assert.equal(get(6), 0, 'its screen was taken away: it ends by itself'); assert.equal(get(10), 0);
});
t('4000 random events: nothing is stuck afterwards', () => {
    open({ play: 1, bpm: 150 }); const down = new Set(), r = k => Math.floor(rnd() * k);
    for (let i = 0; i < 4000; i++) { const a = r(12); if (a < 5) { const p = r(32); if (!down.has(p) && down.size < 8) { down.add(p); W.hand(68 + p, 1 + r(127)); } } else if (a < 9) { const [p] = down; if (p !== undefined) { down.delete(p); W.hand(68 + p, 0); } } else if (a === 9) { r(2) ? click() : wheel(r(2) ? 1 : -1); } else if (a === 10 && r(6) === 0) { const b = [40, 49, 50, 58, 86, 88][r(6)]; W.button(b, 127); run(9); W.button(b, 0); } else if (a === 11 && r(12) === 0) { r(2) ? put(2, r(4)) : put(0, r(2)); } run(r(9) ? r(200) : r(3000)); assert.equal(get(8), 0); }
    for (const p of down) W.hand(68 + p, 0); run(200); clean(); for (let i = 0; i < 3; i++) { phrase(TUNE); assert(answer().length); } clean();
});
console.log(n, 'passed', bad, 'failed'); process.exit(bad ? 1 : 0);
