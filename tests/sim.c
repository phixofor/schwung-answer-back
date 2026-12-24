/* A small model of Move and Schwung around the real dsp, one call per 128 samples. Built
 * to wasm; tests/test.mjs runs the real ui.js against it. As in Schwung: presses from a
 * module wait until two blocks have gone by without any from the hands and go out in the
 * third, a module sees its own presses in the mailbox but never hears them, and the clock is
 * counted 24 a beat. */
#define _Static_assert(...) extern int sim_no_assert      /* the size check in the header is for 64-bit */
#include "../src/answer_back.c"
#undef _Static_assert
#define X __attribute__((visibility("default")))

static double beat, bpm;
static int playing, track, drum, seen, view, idle, bar;   /* bar: in quarter notes */
static int clips, cut_finger, twice;                      /* what must not happen */
static uint32_t blocks, fingers, ringing, cut_;
static struct { double at, beat; int pad, vel; } got[4096];
static int ngot;
static uint8_t ring[64][4], mail[4096];
static unsigned rr, rw;
static int16_t audio[256];
static char buf[4096];
static plugin_api_v2_t *P;

static int inject(const uint8_t *m, int l) { if (l != 4 || rw - rr >= 64) return 0; memcpy(ring[rw++ % 64], m, 4); return 4; }
static double get_beat(void) { return playing ? (double)(int)(beat * 24) / 24 : -1; }
static float get_bpm(void) { return (float)bpm; }
static host_api_v1_t H = { .midi_inject_to_move = inject, .get_beat_position = get_beat, .get_bpm = get_bpm, .mapped_memory = mail };
int schwung_move_info(move_info_t *out, size_t cap)
{
    memset(out, 0, cap);
    out->valid = (uint8_t)seen; out->selected_track = (int8_t)track; out->ts_upper = (uint8_t)bar; out->ts_lower = 4;
    for (int i = 0; i < 4; i++) { out->clips[i].valid = 1; out->clips[i].drum_rack = (int8_t)(drum >> i & 1); }
    return seen;
}
static void mv(const uint8_t *p)
{
    uint32_t bit = 1u << (p[2] - 68);
    if (p[0] >> 4 || p[2] < 68 || p[2] > 99) return;
    if ((p[1] & 0xF0) == 0x90 && p[3]) {
        if (view) clips++;
        if ((ringing | (fingers & ~cut_)) & bit) twice++;
        cut_ &= ~bit;
        if (!(fingers & bit)) ringing |= bit;
    } else { cut_ |= fingers & bit; ringing &= ~bit; }
    if (ngot < 4096) { got[ngot].at = blocks * 128 / 44.1; got[ngot].beat = beat; got[ngot].pad = p[2] - 68; got[ngot++].vel = (p[1] & 0xF0) == 0x90 ? p[3] : 0; }
}
X void sim_reset(void)
{
    beat = 0; bpm = 120; playing = track = drum = view = clips = cut_finger = twice = ngot = 0; seen = 1; idle = 9; bar = 4;
    blocks = fingers = ringing = cut_ = 0; rr = rw = 0;
    memset(mail, 0, sizeof mail);
    P = move_plugin_init_v2(&H); P->create_instance("", "");
}
X void frame_step(void)
{
    blocks++;
    if (playing) beat += 128 * bpm / 60 / 44100;
    if (idle >= 3) for (int i = 0; i < 31 && rr != rw; i++) { memcpy(mail + 2048 + 8 * i, ring[rr % 64], 4); mv(ring[rr++ % 64]); }
    idle++;
    P->render_block(0, audio, 128);
    memset(mail + 2048, 0, 248);
}
X void hand(int note, int vel)                             /* a finger on a pad or a step */
{
    uint8_t m[3] = { vel ? 0x90 : 0x80, (uint8_t)note, (uint8_t)vel };
    if (note >= 68) { uint32_t b = 1u << (note - 68); if (vel) { fingers |= b; cut_ &= ~b; } else { cut_finger += (cut_ & b) != 0; fingers &= ~b; } ringing &= ~b; }
    idle = 0;
    P->on_midi(0, m, 3, MOVE_MIDI_SOURCE_INTERNAL);
}
X void button(int cc, int v) { uint8_t *e = mail + 2048 + 8 * 3; e[0] = 0x0B; e[1] = 0xB0; e[2] = (uint8_t)cc; e[3] = (uint8_t)v; idle = 0; if (cc >= 40 && cc <= 43 && v) view = 0; }
X void injected(int a, int b, int c, int d) { uint8_t m[4] = { (uint8_t)a, (uint8_t)b, (uint8_t)c, (uint8_t)d }; inject(m, 4); }
X char *mem(void) { return buf; }
X void param(void) { char *v = buf; while (*v) v++; P->set_param(0, buf, v + 1); }
X int ask(void) { char key[32]; strncpy(key, buf, 31); key[31] = 0; return P->get_param(0, key, buf, sizeof buf); }
X double get(int w, int i)
{
    switch (w) {
    case 0: return beat; case 1: return ngot; case 2: return got[i].at; case 3: return got[i].beat; case 4: return got[i].pad; case 5: return got[i].vel;
    case 6: return ringing; case 7: return clips; case 8: return cut_finger; case 9: return twice; case 10: return S.mode; case 11: return blocks * 128 / 44.1;
    case 12: return M[i].n; case 13: return A.drafts; case 14: return S.start / TICKS; case 15: return A.best.n; case 16: return A.steps; case 17: return cut_; case 18: return S.ours;
    }
    return 0;
}
X void put_(int w, double v)
{
    switch (w) {
    case 0: playing = v != 0; beat = 0; break; case 1: bpm = v; break; case 2: track = (int)v; break; case 3: drum = (int)v; break;
    case 4: seen = (int)v; break; case 5: view = (int)v; break; case 6: bar = (int)v; break;
    }
}
