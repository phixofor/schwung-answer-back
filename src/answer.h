/*
 * answer.h -- remembers what you play, and makes an answer in the same style.
 *
 * After François Pachet's Continuator (2003). What you play is kept as steps: the pads
 * struck together, how long after the step before, how hard, how long they were held. An
 * answer is made one step at a time: look up every place in the memory where you played
 * what was just answered, the longer the match the better, and go on the way you did there.
 * So the notes, the timing and the touch are always yours; only the way through is new.
 *
 * Which answer is good is hard to say in advance, so many are drafted, a few steps per
 * audio block, and the best one so far is kept. See score().
 *
 * Only pads you have played yourself are used: the scale, the octave and the kit are right
 * without knowing any of them. No allocation, no I/O.
 */
#ifndef ANSWER_H
#define ANSWER_H
#include <stdint.h>
#include <string.h>

#define TICKS    384                 /* per beat */
#define PADS     32                  /* 8 in a row, from the bottom left */
#define STEPS    1024                /* remembered for each track */
#define LONGEST  64                  /* steps in an answer */
#define FINGERS  6
#define NEAR     (TICKS / 10)        /* the same place in the beat, played by a person */
#define MATCH    4                   /* steps looked back */
#define REACH    4                   /* pads an idea may be moved to the side */
#define BARS4    (16 * TICKS)        /* the longest answer */

typedef struct { uint8_t pad, vel; uint16_t late, len; } hit_t;       /* late: after the first of the step */
typedef struct {
    uint32_t pads;                   /* as bits */
    uint16_t gap;                    /* ticks since the step before */
    int16_t phase;                   /* where in the beat, -1 = Move was stopped */
    uint16_t phrase, hits;
    hit_t hit[FINGERS];
} step_t;
typedef struct {
    step_t s[STEPS];
    int n;
    uint32_t known;                  /* the pads that were ever played */
    uint32_t held[PADS];             /* and how long in all */
} memory_t;

typedef struct { int step, by, at; } pick_t;                          /* a step from memory, moved by so many pads */
typedef struct { pick_t p[LONGEST]; uint32_t pads[LONGEST]; int n, loose, score; } reply_t;      /* loose: steps out of the groove */

static struct {
    const memory_t *m;
    int from, steps, len;            /* the phrase to answer */
    int phase;                       /* where in the beat the answer begins, -1 = no beat */
    int daring, move;                /* 0-4; ideas may be moved to other pads */
    int drafts;
    uint32_t rng;
    reply_t draft, best;
} A;

static int chance(int n)             /* 0 to n - 1 */
{
    uint32_t x = A.rng ? A.rng : 0x6D2B79F5u;
    x ^= x << 13; x ^= x >> 17; x ^= x << 5;
    A.rng = x;
    return (int)(x % (uint32_t)n);
}
static int first(const memory_t *m, int i) { return !i || m->s[i].phrase != m->s[i - 1].phrase; }
static int last(const memory_t *m, int i)  { return i == m->n - 1 || m->s[i].phrase != m->s[i + 1].phrase; }

/* The same shape further to the side, 0 = over the edge. */
static uint32_t moved(uint32_t pads, int by)
{
    uint32_t edge = 0x01010101u * (by > 0 ? 0xFFu & (0xFFu << (8 - by)) : (1u << -by) - 1);
    return pads & edge ? 0 : by > 0 ? pads << by : pads >> -by;
}
/* From b to a in the beat, the short way round. */
static int apart(int a, int b)
{
    int d = (a - b) % TICKS;
    return d < -TICKS / 2 ? d + TICKS : d >= TICKS / 2 ? d - TICKS : d;
}

static void answer_begin(const memory_t *m, int from, int phase, int daring, int move)
{
    A.m = m; A.from = from; A.steps = m->n - from; A.phase = phase; A.daring = daring; A.move = move;
    A.len = 0;
    for (int i = from + 1; i < m->n; i++) A.len += m->s[i].gap;
    if (A.len > BARS4) A.len = BARS4;
    A.drafts = A.draft.n = A.best.n = 0;
}

/* Lower is better: as long as the phrase it answers, ends the way you end, and comes to
 * rest on the pad you rest on most, but is not the same thing over again. */
static int score(const reply_t *r)
{
    static const int most[5] = { 70, 60, 50, 40, 30 };                /* of 100 steps, in a row as in the phrase */
    const memory_t *m = A.m;
    int off = r->p[r->n - 1].at - A.len, home = 0, run = 0, row[LONGEST + 1] = { 0 };
    int seen = A.steps < LONGEST ? A.steps : LONGEST, chain = 1, told = 1;

    for (int p = 1; p < PADS; p++) if (m->held[p] > m->held[home]) home = p;
    for (int i = 0; i < r->n; i++)
        for (int k = seen; k > 0; k--) {
            row[k] = r->pads[i] == m->s[m->n - seen + k - 1].pads ? row[k - 1] + 1 : 0;
            if (row[k] > run) run = row[k];
        }
    /* nor a phrase from before, told once more */
    for (int i = 1; i < r->n; i++) {
        chain = r->p[i].step == r->p[i - 1].step + 1 && !r->p[i].by ? chain + 1 : 1;
        if (chain > told) told = chain;
    }
    int same = 100 * (run > told ? run : told) / r->n, s = 100 * (off < 0 ? -off : off) / TICKS;
    if (!last(m, r->p[r->n - 1].step)) s += 60;
    if (r->pads[r->n - 1] >> home & 1) s -= 25;
    if (same > most[A.daring]) s += 2 * (same - most[A.daring]);
    if (run == r->n && run >= seen) s += 300;
    if (r->n < 2) s += 500;
    s += 40 * r->loose;
    return s;
}

static void add(int step, int by, int at)
{
    reply_t *d = &A.draft;
    if (!d->n) d->loose = 0;
    if (A.phase >= 0 && A.m->s[step].phase >= 0) {
        int off = apart(A.m->s[step].phase, A.phase + at);
        d->loose += off > NEAR || off < -NEAR;
    }
    d->p[d->n].step = step; d->p[d->n].by = by; d->p[d->n].at = at;
    d->pads[d->n++] = moved(A.m->s[step].pads, by);
}
static void finish(void)
{
    A.draft.score = score(&A.draft);
    if (!A.best.n || A.draft.score < A.best.score) A.best = A.draft;
    A.draft.n = 0;
    A.drafts++;
}
static int recent(int i)             /* what you just said counts most, the closer the answer the more so */
{
    int age = (uint16_t)(A.m->s[A.m->n - 1].phrase - A.m->s[i].phrase);
    return age ? 1 + 24 / (1 + age) : 25 * (9 - 2 * A.daring);
}

/* An answer begins like the phrase did, or like some other phrase. */
static void open_draft(void)
{
    const memory_t *m = A.m;
    int j = A.from, by = 0, sum = 0, at = 0;
    if (chance(100) >= 80 - 15 * A.daring)
        for (int i = 0; i < m->n; i++) {
            if (!first(m, i)) continue;
            int w = recent(i);
            if (A.phase >= 0 && m->s[i].phase >= 0 && apart(m->s[i].phase, A.phase) <= NEAR && apart(m->s[i].phase, A.phase) >= -NEAR) w *= 8;
            if (chance(sum += w) < w) j = i;
        }
    if (A.move && chance(100) < 10 * A.daring) {
        by = chance(2 * REACH + 1) - REACH;
        uint32_t to = moved(m->s[j].pads, by);
        if (!to || to & ~m->known) by = 0;
    }
    if (A.phase >= 0 && m->s[j].phase >= 0) {
        at = apart(m->s[j].phase, A.phase);
        if (at > NEAR || at < -NEAR) at = 0;
    }
    add(j, by, at);
}

/* One step more of the draft. Cheap enough for the audio thread: one walk through the memory. */
static void answer_think(void)
{
    enum { SAME, MOVED, JUMP, WAYS };                                 /* as you did after this; the same to the side; anywhere */
    const memory_t *m = A.m;
    reply_t *d = &A.draft;
    int sum[WAYS] = { 0 }, step[WAYS], by[WAYS], at[WAYS];

    if (!d->n) { open_draft(); return; }
    const pick_t *now = &d->p[d->n - 1];
    uint32_t pads = d->pads[d->n - 1];
    int low = __builtin_ctz(pads);
    if (d->n >= 2 && now->at >= A.len * 6 / 10 && last(m, now->step) && chance(100) < 70) { finish(); return; }

    for (int j = 1; j < m->n; j++) {
        if (first(m, j)) continue;
        const step_t *s = &m->s[j];
        int t = now->at + s->gap, w = recent(j), way = -1, side = 0;
        if (A.phase >= 0 && s->phase >= 0) {                          /* stay in the groove: where you were in the beat */
            int off = apart(s->phase, A.phase + t);
            if (off <= NEAR && off >= -NEAR) { w *= 8; if (t + off > now->at) t += off; }
        }
        if (chance(sum[JUMP] += w) < w) { step[JUMP] = j; by[JUMP] = 0; at[JUMP] = t; }

        int was = __builtin_ctz(m->s[j - 1].pads);
        if (was >> 3 != low >> 3) continue;
        side = low - was;
        if (side > REACH || side < -REACH || moved(m->s[j - 1].pads, side) != pads) continue;
        if (!side) way = SAME;
        else {
            uint32_t to = moved(s->pads, side);
            if (!A.move || !to || to & ~m->known) continue;
            way = MOVED;
        }
        int long_ = 1;
        while (long_ < MATCH && d->n - 1 - long_ >= 0 && !first(m, j - long_) &&
               moved(m->s[j - 1 - long_].pads, side) == d->pads[d->n - 1 - long_]) long_++;
        w *= 1 + (long_ - 1) * (5 - A.daring);
        if (chance(sum[way] += w) < w) { step[way] = j; by[way] = side; at[way] = t; }
    }

    int r = chance(100), way = r < 2 + 3 * A.daring ? JUMP : r < 7 + 11 * A.daring ? MOVED : SAME;
    if (!sum[way]) way = sum[SAME] ? SAME : sum[MOVED] ? MOVED : JUMP;
    if (!sum[way] || at[way] > A.len + TICKS / 2) { finish(); return; }
    add(step[way], by[way], at[way]);
    if (d->n == LONGEST) finish();
}
#endif
