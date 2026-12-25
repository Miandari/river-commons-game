/**
 * How often people went to the river and left it in the 2023 games: chances per second, by
 * [oranges growing 0 | stopped 1][others in the river: 0, 1, 2 or more]. "Stopped" means no new
 * orange for more than 5 seconds. These are the numbers in config/bots/human_rates.csv (fitted by
 * river-commons analysis/findings.py), kept here so the engine stays free of file reading; a test
 * checks that the two agree.
 */
export const HUMAN_RATES = {
  enter: [
    [0.07793, 0.06045, 0.04829],
    [0.11097, 0.08103, 0.07491],
  ],
  leave: [
    [0.20076, 0.22889, 0.27297],
    [0.14231, 0.15805, 0.16004],
  ],
} as const;
