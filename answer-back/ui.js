/*
 * Answer Back -- play a phrase and stop: Move answers in your own style.
 *
 *   Pads           play; everything you play is learned, for each track by itself
 *   Wheel          how far from what you played the answers may go
 *   Click          another answer to the same phrase
 *   Shift          Move's own, and shows Move's screen while held
 *   Back           leave
 *
 * All the rest is Move's, lights included (Schwung's "co-run"). dsp.so listens to the pads
 * and plays the answers; this file sets that up and draws the screen. Sharing Move like
 * this is learned from SHMOVE by clownbaby.
 */

import {
    MidiCC, MoveBack, MoveShift, MoveMainButton, MoveMainKnob
} from '/data/UserData/schwung/shared/constants.mjs';
import { decodeDelta } from '/data/UserData/schwung/shared/input_filter.mjs';
import { announce } from '/data/UserData/schwung/shared/screen_reader.mjs';

const HOME = '/data/UserData/schwung/modules/tools/answer-back/';
const CONFIG = HOME + 'config.json';                 /* the name Schwung keeps when the module is updated */
const FEATURES = '/data/UserData/schwung/config/features.json';
const DARING = ['very close', 'close', 'halfway', 'free', 'very free'];
const STATUS = ['Your turn', 'Listening', 'Thinking', 'Answering'];
const POLL_MS = 30, DRAW_MS = 60, LOAD_MS = 5000, LEAVE_MS = 500;

let config = {}, missing = '';
let ready = false, loadedBy = 0, told = {};
let mode = 0, track = 9, steps = 0, yours = 0, ours = 0, busy = 0;        /* what dsp.so last said */
let keepMask = 0, moveScreen = false, gestures = null;
let dirty = true, drawnAt = 0, polledAt = 0, leaving = 0, left = false;

function tell(k, v) { return host_module_set_param_blocking(k, String(v), 100); }
function tellIfNew(k, v) { if (told[k] !== v && tell(k, v)) told[k] = v; }
function poll() {
    const s = String(host_module_get_param('state') || '').split(' ').map(Number);
    if (s.length !== 6) return false;
    const was = [mode, track, steps, yours, ours].join();
    [mode, track, steps, yours, ours, busy] = s;
    if (was !== [mode, track, steps, yours, ours].join()) dirty = true;
    return true;
}
/* In Session view and Set Overview (1, 3) the pads are clips and sets. */
function padsAreNotes() { const view = shadow_get_move_ui_mode(); return view !== 1 && view !== 3; }

/* While a tool is open, Schwung still acts on Track and Menu: one press opens its own pages
 * in place of the tool. Here both should be just Move's. Only the live settings are
 * changed, not the saved ones, and Shift + step 13 still opens the Tools menu. */
function trackIsMoves(on) { if (gestures) shadow_ui_trigger_set_shm(on ? 1 : gestures[1]); }      /* 1 = only with Shift + volume */
function quietGestures() {
    if (gestures || typeof stay_in_shadow_set_shm !== 'function' || typeof shadow_ui_trigger_set_shm !== 'function') return;
    gestures = [stay_in_shadow_get(), shadow_ui_trigger_get()];
    try {                                            /* the live ones may be left over from a crash */
        const saved = JSON.parse(host_read_file(FEATURES)), i = ['long_press', 'shift_vol', 'both'].indexOf(saved.shadow_ui_trigger);
        gestures = [saved.stay_in_shadow !== false, i >= 0 ? i : saved.long_press_shadow === false ? 1 : 2];
    } catch (e) { /* no such file: the live ones it is */ }
    stay_in_shadow_set_shm(0);
    trackIsMoves(true);
}
function restoreGestures() {
    if (!gestures) return;
    stay_in_shadow_set_shm(gestures[0] ? 1 : 0);
    trackIsMoves(false);
    gestures = null;
}

function showMove(on) {
    moveScreen = on;
    dirty = true;
    if (typeof shadow_corun_overlay === 'function') shadow_corun_overlay(on ? 0 : 1, keepMask);
}
/* Move gets everything but these. Shift goes to both, by button_passthrough. */
function share() {
    const all = CORUN_GRP_OLED | CORUN_GRP_PADS | CORUN_GRP_STEPS | CORUN_GRP_JOG | CORUN_GRP_TRACK_BUTTONS |
        CORUN_GRP_KNOBS | CORUN_GRP_MASTER | CORUN_GRP_SHIFT | CORUN_GRP_BACK | CORUN_GRP_MENU | CORUN_GRP_TOUCH |
        CORUN_GRP_MUTE | CORUN_GRP_TRANSPORT | CORUN_GRP_EDIT | CORUN_GRP_NAV;
    const keep = CORUN_GRP_OLED | CORUN_GRP_JOG | CORUN_GRP_BACK | CORUN_GRP_SHIFT;
    shadow_corun_begin_cede(CORUN_TARGET_MOVE_NATIVE, 0, all & ~keep, CORUN_F_OWN_BACK);
    shadow_corun_set_led_cede_mask(all);             /* every light is Move's */
    const st = shadow_corun_state();
    keepMask = st ? st.keep_mask : 0;
    showMove(false);
}

/* ---------- the screen ---------- */
const right = (s, y) => print(127 - text_width(s), y, s, 1);
function message(a, b) {
    clear_screen();
    print(0, 0, 'Answer Back', 1);
    print(0, 20, a, 1);
    if (b) print(0, 32, b, 1);
    print(0, 55, 'Back: leave', 1);
}
function draw() {
    clear_screen();
    print(0, 0, 'Answer Back', 1);
    if (track < 4) right('Track ' + (track + 1), 0);
    /* the pads: yours are filled, Move's are rings */
    for (let p = 0; p < 32; p++) {
        const x = (p & 7) * 7, y = 38 - (p >> 3) * 8;
        if (yours >>> p & 1) fill_rect(x, y, 6, 7, 1);
        else if (ours >>> p & 1) { draw_rect(x, y, 6, 7, 1); draw_rect(x + 1, y + 1, 4, 5, 1); }
        else fill_rect(x + 2, y + 3, 2, 1, 1);
    }
    print(62, 14, padsAreNotes() ? !mode && !steps ? 'Play some' : STATUS[mode] : 'Paused', 1);
    if (steps) print(62, 28, 'Knows ' + steps, 1);
    else print(62, 28, 'then stop', 1);
    print(0, 55, 'Close', 1);
    DARING.forEach((d, i) => (i <= config.daring ? fill_rect : draw_rect)(37 + i * 11, 56, 9, 6, 1));
    right('Free', 55);
}

/* ---------- Schwung's hooks ---------- */
globalThis.init = function () {
    told = {}; ready = false; mode = 0; track = 9; steps = yours = ours = busy = 0;
    keepMask = 0; moveScreen = false; dirty = true; drawnAt = polledAt = leaving = 0; left = false;
    try { config = JSON.parse(host_read_file(CONFIG)) || {}; } catch (e) { config = {}; }
    config = { daring: 1, ...config };
    missing = typeof shadow_corun_begin_cede !== 'function' || typeof shadow_corun_set_led_cede_mask !== 'function' ? 'Update Schwung' : '';
    loadedBy = Date.now() + LOAD_MS;
    if (!missing) quietGestures();
};

globalThis.tick = function () {
    const t = Date.now();
    if (leaving) {
        if (left || (ready && t - leaving < LEAVE_MS && (busy || t - leaving < 60))) { if (!left) poll(); return; }
        left = true;
        host_exit_module();                          /* ends in Schwung's Tools menu... */
        if (typeof shadow_request_exit === 'function') shadow_request_exit();      /* ...so go on to Move */
        return;
    }
    if (missing) { message(missing); return; }
    if (!ready) {                                    /* dsp.so is loaded in the background */
        if (!poll()) { message(t > loadedBy ? "dsp.so didn't load" : 'Loading', t > loadedBy ? 'Install again' : ''); return; }
        ready = true;
        share();
        announce('Answer Back. Play some, then stop');
    }
    if (t - polledAt >= POLL_MS) { polledAt = t; poll(); }
    tellIfNew('daring', config.daring);
    tellIfNew('notes', +padsAreNotes());
    tellIfNew('on', 1);
    if (dirty && !moveScreen && t - drawnAt >= DRAW_MS) { drawnAt = t; dirty = false; draw(); }
};

globalThis.onMidiMessageInternal = function (data) {
    if (!data || leaving || (data[0] & 0xF0) !== MidiCC) return;
    const cc = data[1], v = data[2];
    if (cc === MoveBack) {
        if (!v) return;
        leaving = Date.now();
        host_write_file(CONFIG, JSON.stringify(config));
        if (ready) tell('on', 0);
        announce('Answer Back off');
    } else if (!ready) return;
    else if (cc === MoveShift) { trackIsMoves(!v); showMove(v > 0); }
    else if (cc === MoveMainButton) { if (v) tell('again', 1); }
    else if (cc === MoveMainKnob) {
        const to = Math.max(0, Math.min(4, config.daring + Math.sign(decodeDelta(v))));
        if (to === config.daring) return;
        config.daring = to;
        dirty = true;
        announce('Answers ' + DARING[to]);
    }
};
globalThis.onMidiMessageExternal = function () {};

globalThis.onUnload = function () {
    restoreGestures();
    /* Closed from outside: what waits in dsp.so is thrown away, so let go of its pads from here. */
    if (!left && ready) {
        poll();
        for (let p = 0; p < 32; p++) if (ours >>> p & 1) move_midi_inject_to_move([0x08, 0x80, 68 + p, 0]);
        tell('on', 0);
    }
};
