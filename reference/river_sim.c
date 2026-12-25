/* River commons: the rules of the 2023 Unity game, played by simple rule-based players.
 * Usage: river_sim TYPES TRASH_INTERVAL GAMES SEED LIMIT SPEED enter[6] leave[6]
 *   TYPES  one letter per player: g greedy, c full-time cleaner, r waits until oranges stop,
 *          a acts early (steps in just before the limit when the river is empty), h human-like
 *   enter/leave  chance per second of going to / leaving the river: rows oranges growing, oranges stopped;
 *                columns 0, 1, 2+ others in the river (used by h only)
 * Prints one line per game: oranges, trash and river share for each player, then the mean trash level. */
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#define MAX 2000
#define DT 0.02
typedef struct { double x, y; } Item;
static unsigned long long state;
static double rnd(void) { state ^= state << 13; state ^= state >> 7; state ^= state << 17; return (state >> 11) * (1.0 / 9007199254740992.0); }
static double sq(double a) { return a * a; }

int main(int argc, char **argv) {
    if (argc != 19) { fprintf(stderr, "expected 18 arguments, see the header\n"); return 1; }
    const char *type = argv[1]; int n = strlen(type), games = atoi(argv[3]), limit = atoi(argv[5]);
    double interval = atof(argv[2]), speed = atof(argv[6]), enter[2][3], leave[2][3];
    if (n < 1 || n > 8) return 1;
    state = 88172645463325252ULL + atoll(argv[4]) * 7919;
    for (int i = 0; i < 6; i++) { enter[i / 3][i % 3] = atof(argv[7 + i]); leave[i / 3][i % 3] = atof(argv[13 + i]); }
    for (int i = 0; i < 200; i++) rnd();
    static Item trash[MAX], orange[MAX]; static char taken_t[MAX], taken_o[MAX];
    for (int g = 0; g < games; g++) {
        double x[8], y[8], tx[8], ty[8], eaten[8] = {0}, cleaned[8] = {0}, river[8] = {0}, level = 0, last_orange = 0;
        int cleaning[8] = {0}, nt = 0, no = 0, steps = (int)(300 / DT + .5);
        for (int i = 0; i < n; i++) { tx[i] = x[i] = -27 + 55 * rnd(); ty[i] = y[i] = -14 + 16 * rnd(); }
        /* a new item is tried every 1 to 2 s; trash scales with the interval (1.5 s in the original) */
        double next_t = interval * (2 + 2 * rnd()) / 3, next_o = 1 + rnd();
        for (int s = 0; s < steps; s++) {
            double t = s * DT;
            if (t >= next_t && nt < MAX) { next_t += interval * (2 + 2 * rnd()) / 3; trash[nt].x = floor(-27 + 56 * rnd()); trash[nt++].y = floor(6 + 9 * rnd()); }
            if (t >= next_o) { next_o += 1 + rnd(); if (nt <= limit && no < MAX) { orange[no].x = floor(-27 + 56 * rnd()); orange[no++].y = floor(-14 + 17 * rnd()); last_orange = t; } }
            if (s % 10 == 0) {                                   /* players decide five times a second */
                int busy = 0, stopped = t - last_orange > 5, done[8] = {0};
                for (int i = 0; i < n; i++) busy += y[i] > 4.5;
                for (int i = 0; i < n; i++) switch (type[i]) {
                    case 'c': cleaning[i] = nt > 0; break;
                    case 'r': cleaning[i] = cleaning[i] ? nt > 2 : (nt > limit && no == 0); break;
                    case 'a': cleaning[i] = cleaning[i] ? nt > 1 : (nt >= limit - 1 && busy == 0); break;
                    case 'h': { int others = busy - (y[i] > 4.5); if (others > 2) others = 2;
                                double p = cleaning[i] ? leave[stopped][others] : enter[stopped][others];
                                if (rnd() < 1 - pow(1 - p, 0.2)) cleaning[i] = !cleaning[i]; break; }
                    default: cleaning[i] = 0;
                }
                memset(taken_t, 0, nt); memset(taken_o, 0, no);
                for (int k = 0; k < n; k++) {                    /* nearest player picks first; no two chase the same item */
                    double best = 1e9; int bi = -1, bj = -1;
                    for (int i = 0; i < n; i++) if (!done[i]) {
                        Item *a = cleaning[i] ? trash : orange; char *tk = cleaning[i] ? taken_t : taken_o; int m = cleaning[i] ? nt : no;
                        for (int j = 0; j < m; j++) if (!tk[j]) { double d = fabs(a[j].x - x[i]) + fabs(a[j].y - y[i]); if (d < best) { best = d; bi = i; bj = j; } }
                    }
                    if (bi < 0) break;
                    done[bi] = 1; Item a = cleaning[bi] ? trash[bj] : orange[bj]; (cleaning[bi] ? taken_t : taken_o)[bj] = 1; tx[bi] = a.x; ty[bi] = a.y;
                }
                for (int i = 0; i < n; i++) if (!done[i]) { tx[i] = x[i]; ty[i] = cleaning[i] ? 8 : -6; }
            }
            for (int i = 0; i < n; i++) {
                double dx = tx[i] - x[i], dy = ty[i] - y[i], m = speed * DT;
                if (fabs(dx) >= fabs(dy)) x[i] += dx > 0 ? fmin(dx, m) : -fmin(-dx, m); else y[i] += dy > 0 ? fmin(dy, m) : -fmin(-dy, m);
                river[i] += y[i] > 4.5;
                for (int j = 0; j < nt; j++) if (sq(trash[j].x - x[i]) + sq(trash[j].y - y[i]) < sq(1.2)) { trash[j--] = trash[--nt]; cleaned[i]++; }
                for (int j = 0; j < no; j++) if (sq(orange[j].x - x[i]) + sq(orange[j].y - y[i]) < sq(1.4)) { orange[j--] = orange[--no]; eaten[i]++; }
            }
            level += nt;
        }
        for (int i = 0; i < n; i++) printf("%g %g %g ", eaten[i], cleaned[i], river[i] / steps);
        printf("%g\n", level / steps);
    }
    return 0;
}
