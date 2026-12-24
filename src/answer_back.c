/*
 * Answer Back -- you play a phrase and stop; Move answers in your own style.
 *
 * Pads go from the hardware straight to Move; this code only listens to them, so it adds
 * nothing to the time between a pad and its sound. When you have stopped, it makes an
 * answer (answer.h) and plays it by pressing Move's pads. So it is heard on the track you
 * are on, with that sound, and Move can record it like anything else you play.
 *
 * With Move running, an answer starts a whole number of half bars after your phrase did.
 * Playing, or pressing any button, ends it at once: a pad press in another view would
 * launch a clip.
 *
 * Runs on Schwung's audio callback, once per 128 samples: no allocation, no I/O. How to
 * share the pads with Move, and to read its MIDI, is learned from SHMOVE by clownbaby.
 */
#include "host/plugin_api_v1.h"
#define MOVE_INFO_NO_READER
#include "host/move_info.h"
#include "answer.h"

/* Exported by Schwung; weak, so an older Schwung without it still loads us. */
extern int schwung_move_info(move_info_t *out, size_t cap) __attribute__((weak));

#define MS(x)     ((x) * 441 / 1280)     /* in blocks */
#define MIDI_IN   2048                   /* in Schwung's mailbox: 31 events of 8 bytes */
#define PAD       68                     /* the note of the first pad */
#define CLOCK     (TICKS / 24)           /* Schwung counts Move's clock, 24 a beat */
#define TOGETHER  MS(30)                 /* pads this close are one step */
#define THINK     MS(60)                 /* start to think when it has been quiet this long */
#define SWITCH    MS(300)                /* after a button the view may have changed: ui.js tells within this time */
#define ALIVE     MS(1000)               /* ui.js asks at least this often while it is on screen */
#define ON_ITS_WAY 3                     /* Schwung hands our presses to Move when the hands have been still for this many blocks */
#define DRAFTS    5                      /* enough to choose from */
#define TRACKS    5                      /* the last is for when Schwung can't tell which */

enum { QUIET, HEARING, WAITING, ANSWERING, PAUSED };                 /* PAUSED: for ui.js, the pads aren't notes */
enum { UNKNOWN, SESSION, NOTES, SETS };                             /* Move's view, as Schwung tells it */
static const uint8_t MODS[] = { 49, 58, 60, 88, 119 };      /* Shift, Loop, Copy, Mute, Delete: pads are shortcuts */

static const host_api_v1_t *host;
static memory_t M[TRACKS];
static struct {
    int on, view, daring;                /* from ui.js */
    int notes;                           /* the pads play notes in this view */
    int mode, over;                      /* over: 1 = your turn is, unless you play on before the answer; 2 = asked for by the wheel */
    uint32_t now, asked, hit_at, up_at, button_at;     /* in blocks */
    double pos, tempo, half;             /* in ticks; ticks per second; half a bar, or a whole one that has no half, as in 3/4 */
    int running, track, drums;
    uint32_t mods, steps, down, ours;    /* what is held; ours: the pads we press */

    int from;                            /* your last phrase, -1 = none */
    double began, hit, up;               /* it; its last step; the last pad let go */
    double rest;                         /* the longest silence in it */
    struct { int step, hit; double at; } held[PADS];

    double start, end[PADS];             /* the answer */
    uint32_t on_way;                     /* pads we pressed or let go of, but Move may not know yet */
    int still;                           /* blocks without anything from the hands */
    int k, h;
    uint8_t q[128][4];                   /* on its way to Move */
    unsigned qr, qw;
} S;

/* ---------- to Move ---------- */
static void press(int p, int vel)        /* cable 0: Move's own pads */
{
    if (S.qw - S.qr >= 128) return;
    uint8_t *q = S.q[S.qw++ % 128];
    q[0] = vel ? 0x09 : 0x08; q[1] = vel ? 0x90 : 0x80; q[2] = (uint8_t)(PAD + p); q[3] = (uint8_t)vel;
    if (vel) S.ours |= 1u << p; else S.ours &= ~(1u << p);
    S.on_way |= 1u << p;
}
static void drain(void)
{
    while (S.qr != S.qw && host->midi_inject_to_move && host->midi_inject_to_move(S.q[S.qr % 128], 4)) S.qr++;
}
/* End the answer now. Presses that weren't sent yet never are, but for a pad under your finger; letting go always is. */
static void hush(void)
{
    unsigned end = S.qw;
    S.qw = S.qr;
    for (unsigned i = S.qr; i != end; i++) {
        const uint8_t *q = S.q[i % 128];
        if (!q[3] || S.down >> (q[2] - PAD) & 1) memmove(S.q[S.qw++ % 128], q, 4);
    }
    for (int p = 0; p < PADS; p++) if (S.ours >> p & 1) press(p, 0);
    if (S.mode == WAITING && S.over < 2) S.mode = HEARING;    /* you only paused */
    else if (S.mode >= WAITING) S.mode = QUIET;
}
/* What is being played can't be timed or belongs elsewhere: the next pad is a new phrase. */
static void cut(void)
{
    hush();
    S.mode = QUIET;
    S.began = 0;
    for (int p = 0; p < PADS; p++) S.held[p].step = -1;
}

/* ---------- what you play ---------- */
static int listening(void) { return S.on && S.notes && !S.mods && !S.steps && S.now - S.asked < ALIVE; }
static uint16_t ticks(double t, int most) { return (uint16_t)(t < 0 ? 0 : t > most ? most : t); }

static void pad_down(int p, int vel)
{
    memory_t *m = &M[S.track];
    uint32_t bit = 1u << p, ending = S.on_way & ~S.ours & bit;
    S.down |= bit;
    S.ours &= ~bit;                      /* your finger lets go of it now */
    hush();
    if (ending) { press(p, vel); S.ours &= ~bit; }             /* our release is about to end your note: strike it again */
    if (!listening()) return;
    A.rng = A.rng * 31 + S.now + (uint32_t)vel;
    if (S.mode == QUIET || S.now - S.hit_at > TOGETHER || m->s[m->n - 1].hits == FINGERS || m->s[m->n - 1].pads & bit) {
        if (m->n == STEPS) {             /* full: forget the older half */
            memmove(m->s, m->s + STEPS / 2, sizeof m->s / 2);
            m->n -= STEPS / 2;
            S.from = S.from < STEPS / 2 ? 0 : S.from - STEPS / 2;
            for (int i = 0; i < PADS; i++) S.held[i].step = S.held[i].step < STEPS / 2 ? -1 : S.held[i].step - STEPS / 2;
        }
        int fresh = S.mode == QUIET;
        step_t *s = &m->s[m->n];
        memset(s, 0, sizeof *s);
        s->phase = (int16_t)(S.running ? (int)S.pos % TICKS : -1);
        s->phrase = (uint16_t)(m->n ? m->s[m->n - 1].phrase + fresh : 0);
        if (fresh) { S.from = m->n; S.began = S.pos; S.rest = 0; }
        else {
            s->gap = ticks(S.pos - S.hit, 65535);
            if (S.down == bit && S.pos - S.up > S.rest) S.rest = S.pos - S.up;
        }
        m->n++;
        S.hit = S.pos;
        S.hit_at = S.now;
        S.mode = HEARING;
    }
    step_t *s = &m->s[m->n - 1];
    hit_t *h = &s->hit[s->hits];
    h->pad = (uint8_t)p; h->vel = (uint8_t)vel; h->late = ticks(S.pos - S.hit, TICKS); h->len = TICKS / 4;
    S.held[p].step = m->n - 1; S.held[p].hit = s->hits++; S.held[p].at = S.pos;
    s->pads |= bit;
    m->known |= bit;
}
static void pad_up(int p)
{
    memory_t *m = &M[S.track];
    S.down &= ~(1u << p);
    if (S.on_way >> p & 1) press(p, 0);  /* a strike of ours may come after your finger is gone */
    S.up = S.pos;
    S.up_at = S.now;
    if (S.held[p].step < 0) return;
    uint16_t len = ticks(S.pos - S.held[p].at, 8 * TICKS);
    m->s[S.held[p].step].hit[S.held[p].hit].len = len;
    m->held[p] += len;
    S.held[p].step = -1;
}

/* ---------- once per block ---------- */
static void clock_(int samples)
{
    double beat = host->get_beat_position ? host->get_beat_position() : -1, q = beat * TICKS;
    int running = beat >= 0, jump = running != S.running;
    float bpm = host->get_bpm ? host->get_bpm() : 120;
    S.tempo = (bpm > 0 ? bpm : 120) * TICKS / 60;
    S.pos += samples * S.tempo / MOVE_SAMPLE_RATE;
    if (running && (jump || S.pos < q - TICKS / 4 || S.pos > q + TICKS / 4)) { jump = 1; S.pos = q; }
    else if (running && S.pos < q) S.pos = q;
    else if (running && S.pos > q + CLOCK) S.pos = q + CLOCK;
    S.running = running;
    if (jump) cut();
}
static void buttons(void)
{
    if (!host->mapped_memory) return;
    for (const uint8_t *e = host->mapped_memory + MIDI_IN, *end = e + 31 * 8; e < end; e += 8) {
        if (e[0] && (e[0] > 0x09 || e[2] < PAD)) S.still = 0;         /* a pad may be our own press; yours are in on_midi() */
        if (e[0] != 0x0B || (e[1] & 0xF0) != 0xB0) continue;
        for (unsigned i = 0; i < sizeof MODS; i++) if (e[2] == MODS[i]) S.mods = e[3] ? S.mods | 1u << i : S.mods & ~(1u << i);
        if (e[3] && e[2] != 14 && (e[2] < 71 || e[2] > 79)) { hush(); S.button_at = S.now; }      /* not the wheel, the knobs and the volume */
        /* While a tool is open Schwung doesn't see that a track button leads to its notes. Menu may lead away again. */
        if (e[3] && e[2] >= 40 && e[2] <= 43 && !S.mods && S.view != SETS) S.notes = 1;
        if (e[3] && e[2] == 50) S.notes = S.view == NOTES;
    }
}
static void which_track(void)
{
    move_info_t mi;
    int ok = schwung_move_info && schwung_move_info(&mi, sizeof mi) && mi.valid && mi.selected_track >= 0 && mi.selected_track < 4;
    int track = ok ? mi.selected_track : TRACKS - 1;
    S.drums = ok && mi.clips[track].valid && mi.clips[track].drum_rack == 1;
    S.half = ok && mi.ts_upper && mi.ts_lower ? 4.0 * TICKS * mi.ts_upper / mi.ts_lower / (mi.ts_upper % 2 ? 1 : 2) : 2 * TICKS;
    if (track == S.track) return;
    cut();
    S.track = track;
    S.from = M[track].n - 1;
    while (S.from > 0 && !first(&M[track], S.from)) S.from--;
}

/* Has your turn ended? Longer pauses in the phrase make it more patient. With Move running
 * the answer waits for the next half bar, and until then you can still go on. */
static int finished(void)
{
    const memory_t *m = &M[S.track];
    int most = 0;
    double slack = S.running ? 1.1 : 1.5, limit = S.tempo * (S.running ? 1.2 : 2.5);
    if (S.now - S.up_at < (S.running ? MS(120) : MS(450))) return 0;
    if (m->n - S.from < 2) return S.pos - S.hit > (S.running ? 2 * TICKS : limit);     /* too early to know your pace */
    for (int i = S.from + 1; i < m->n; i++) if (m->s[i].gap > most) most = m->s[i].gap;
    double wait = most * slack, rest = S.rest * slack;
    if (wait > limit) wait = limit;
    if (rest > S.tempo) rest = S.tempo;
    return S.pos - S.hit > wait && S.pos - S.up > rest;
}
static void prepare(void) { answer_begin(&M[S.track], S.from, S.running ? (int)S.began % TICKS : -1, S.daring, !S.drums); }
static void wait_turn(int over)
{
    S.start = S.running ? S.began + S.half * (double)((long long)((S.pos - S.began) / S.half) + 1) : S.pos;
    S.mode = WAITING;
    S.over = over;
}

static void play(void)
{
    const memory_t *m = A.m;
    double t = S.pos - S.start;
    for (int p = 0; p < PADS; p++) if (S.ours >> p & 1 && t >= S.end[p]) press(p, 0);
    while (S.k < A.best.n) {
        const pick_t *k = &A.best.p[S.k];
        const step_t *s = &m->s[k->step];
        const hit_t *h = &s->hit[S.h];
        int p = h->pad + k->by;
        if (t < k->at + h->late) return;
        if (S.ours >> p & 1) press(p, 0);
        press(p, h->vel);
        S.end[p] = k->at + h->late + (h->len < TICKS / 16 ? TICKS / 16 : h->len);
        if (++S.h == s->hits) { S.h = 0; S.k++; }
    }
    if (!S.ours) S.mode = QUIET;
}

static void block(int samples)
{
    if (!host) return;
    S.now++;
    clock_(samples);
    buttons();
    if (S.still++ >= ON_ITS_WAY && S.qr == S.qw) S.on_way = 0;
    if (S.now % 8 == 0) which_track();
    if (!listening() && S.mode) cut();

    if (S.mode == HEARING && !S.down && S.now - S.hit_at > THINK) { prepare(); S.mode = WAITING; S.over = 0; }
    if (S.mode == WAITING) {
        int n = M[S.track].n;
        for (int i = n > 512 ? 2 : n > 128 ? 4 : 8; i; i--) answer_think();
        if (!S.over && finished()) {
            if (A.steps < 2) S.mode = QUIET;                  /* one tap is not a phrase */
            else wait_turn(1);
        } else if (S.over && S.pos >= S.start) {
            if (A.drafts >= DRAFTS && S.now - S.button_at > SWITCH) {
                if (!S.running) S.start = S.pos;
                S.mode = ANSWERING;
                S.k = S.h = 0;
            } else if (S.running && S.pos > S.start + TICKS / 32) S.start += S.half;
        }
    }
    if (S.mode == ANSWERING) play();
    drain();
}

/* ---------- Schwung's plugin interface ---------- */
static int is(const char *a, const char *b) { return !strcmp(a, b); }

static void forget(void)
{
    cut();
    for (int i = 0; i < TRACKS; i++) { M[i].n = 0; M[i].known = 0; memset(M[i].held, 0, sizeof M[i].held); }
    S.from = -1;
}
static void *create(const char *dir, const char *json)
{
    (void)dir; (void)json;
    memset(&S, 0, sizeof S);
    forget();
    S.now = SWITCH;
    S.track = -1;
    S.running = -1;
    S.daring = 1;
    if (host) which_track();
    return &S;
}
static void destroy(void *i) { (void)i; }
static void on_midi(void *i, const uint8_t *m, int len, int source)
{
    (void)i;
    if (len < 3 || source != MOVE_MIDI_SOURCE_INTERNAL) return;
    int type = m[0] & 0xF0, on = type == 0x90 && m[2], n = m[1];
    if (type != 0x90 && type != 0x80) return;
    S.still = 0;
    if (n >= PAD && n < PAD + PADS) { if (on) pad_down(n - PAD, m[2]); else pad_up(n - PAD); }
    else if (n >= 16 && n < 32) { hush(); S.steps = on ? S.steps | 1u << (n - 16) : S.steps & ~(1u << (n - 16)); }
}

/* on: 0 or 1; view: 0-3; daring: 0-4; again: another answer to the last phrase */
static void set_param(void *i, const char *key, const char *val)
{
    (void)i;
    int v = *val - '0';
    if (is(key, "on")) { S.on = v == 1; S.asked = S.now; S.mods = S.steps = 0; if (!S.on) cut(); }
    else if (is(key, "view")) {
        S.view = v;
        S.notes = v == NOTES;
        if (v == SETS) forget();                              /* another set has other sounds under the pads */
        else if (!S.notes) cut();
    }
    else if (is(key, "daring")) { if (v >= 0 && v <= 4) S.daring = v; }
    else if (is(key, "again") && listening() && !S.down && S.mode != HEARING && S.from >= 0 && M[S.track].n - S.from > 1) {
        hush();
        prepare();
        wait_turn(2);
    }
}

static int put(char *b, int o, uint32_t v)
{
    char d[12]; int n = 0;
    do d[n++] = (char)('0' + v % 10); while (v /= 10);
    while (n) b[o++] = d[--n];
    b[o++] = ' ';
    return o;
}
/* "state": mode, track, steps remembered, your pads, our pads, still sending */
static int get_param(void *i, const char *key, char *buf, int len)
{
    (void)i;
    if (len < 80 || !is(key, "state")) return -1;
    S.asked = S.now;
    int o = put(buf, 0, !S.notes ? PAUSED : S.mode == WAITING && !S.over ? HEARING : (uint32_t)S.mode);
    o = put(buf, o, (uint32_t)S.track);
    o = put(buf, o, (uint32_t)M[S.track].n);
    o = put(buf, o, S.down);
    o = put(buf, o, S.ours);
    o = put(buf, o, S.qr != S.qw);
    buf[--o] = 0;
    return o;
}
static int get_error(void *i, char *b, int l) { (void)i; (void)b; (void)l; return 0; }

static void render(void *i, int16_t *out, int frames)
{
    (void)i;
    memset(out, 0, (size_t)frames * 4);
    block(frames);
}

__attribute__((visibility("default")))
plugin_api_v2_t *move_plugin_init_v2(const host_api_v1_t *h)
{
    static plugin_api_v2_t api = {
        MOVE_PLUGIN_API_VERSION_2, create, destroy, on_midi, set_param, get_param, get_error, render
    };
    host = h;
    return &api;
}
