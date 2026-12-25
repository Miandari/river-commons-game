"""Compile the simulator and compare mixes of player types.

python simulation/run_mixes.py            (needs a C compiler; writes simulation/mixes.csv)
"""
from pathlib import Path
import argparse, subprocess, tempfile
import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parent
RATES = HERE / "human_rates.csv"      # written by analysis/findings.py
MIXES = {"All greedy": "gggg", "All generous": "cccc", "Human-like": "hhhh", "Wait for failure": "rrrr", "One full-time cleaner": "gggc", "Step in early": "aaaa"}


def compile_sim(folder=None):
    exe = Path(folder or tempfile.mkdtemp()) / "river_sim"
    subprocess.run(["cc", "-O3", "-ffast-math", "-o", str(exe), str(HERE / "river_sim.c"), "-lm"], check=True)
    return exe


def simulate(exe, types, trash_interval=1.5, games=300, seed=1, limit=5, speed=8.0, rates=None):
    r = pd.read_csv(rates or RATES); r = np.r_[r.sort_values(["oranges_stopped", "others_in_river"]).enter, r.sort_values(["oranges_stopped", "others_in_river"]).leave]
    out = subprocess.run([str(exe), types, *map(str, (trash_interval, games, seed, limit, speed)), *(f"{x:.5f}" for x in r)], check=True, capture_output=True, text=True).stdout
    a = np.loadtxt(out.splitlines(), ndmin=2); n = len(types)
    return dict(oranges=a[:, 0:3 * n:3], trash=a[:, 1:3 * n:3], river=a[:, 2:3 * n:3], level=a[:, -1])


if __name__ == "__main__":
    ap = argparse.ArgumentParser(); ap.add_argument("--out", default=str(HERE)); ap.add_argument("--rates"); a = ap.parse_args(); exe = compile_sim(); rows = []
    for name, t in MIXES.items():
        s = simulate(exe, t, rates=a.rates); rows.append(dict(mix=name, types=t, trash_interval=1.5, oranges=s["oranges"].sum(1).mean(), sd=s["oranges"].sum(1).std(), people_in_river=s["river"].sum(1).mean()))
    for gap in (1.5, 1.0, 0.7, 0.5):
        for k in (1, 2, 3):
            t = "g" * (4 - k) + "c" * k; s = simulate(exe, t, trash_interval=gap, rates=a.rates)
            rows.append(dict(mix=f"{k} full-time cleaners of 4", types=t, trash_interval=gap, oranges=s["oranges"].sum(1).mean(), sd=s["oranges"].sum(1).std(), people_in_river=s["river"].sum(1).mean()))
    d = pd.DataFrame(rows).round(2); d.to_csv(Path(a.out) / "mixes.csv", index=False); print(d.to_string(index=False))
