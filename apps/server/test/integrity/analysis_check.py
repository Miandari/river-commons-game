"""Loads one study's export with the river-commons analysis helpers (common.py) and prints, as
JSON, the numbers the analysis computes for each game of the 2023-format file: oranges and trash
that appeared, oranges eaten, trash cleaned, deaths, and the people in the river each second.
For the same seconds it also counts the people in the river from the 10 Hz positions file, and
gives, per player, the times of the rows common.py interpolates between, its position each second
and the exact one, so the two ways can be compared. Used by export.test.ts; it only reads.

    python3 -B analysis_check.py <export folder> <study id> <river-commons analysis folder>
"""
import json
import sys
from pathlib import Path

sys.dont_write_bytecode = True
out, study, analysis = Path(sys.argv[1]), sys.argv[2], Path(sys.argv[3])
sys.path.insert(0, str(analysis))

import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402
import common  # noqa: E402

common.CLEAN = out
rounds = pd.read_csv(out / "rounds.csv")
if (rounds.game_id != rounds.game).any():
    # Several rounds: each round is a game of the 2023-format file (docs/DATA.md).
    players = pd.read_csv(out / "player_rounds.csv")
    events = pd.read_csv(out / f"events_{study}.csv.gz", low_memory=False)
    rows = rounds[rounds.usable]
    games = [common.Game(r, players[players.game_id == r.game_id], events[events.game_id == r.game_id]) for r in rows.itertuples()]
    real = dict(zip(rows.game_id, zip(rows.game, rows["round"])))
else:
    rows, games = common.games(study)
    events = pd.read_csv(out / f"events_{study}.csv.gz", low_memory=False)
    real = {g: (g, 1) for g in rows.game_id}

positions = pd.read_csv(out / f"positions_{study}.csv.gz", low_memory=False)
result = []
for g in games:
    e = events[events.game_id == g.id]
    game, rnd = real[g.id]
    pos = positions[(positions.game_id == game) & (positions["round"] == rnd)]
    seconds = np.arange(g.T)
    whole = pos[np.isclose(pos.t, pos.t.round()) & pos.t.round().isin(seconds)]
    by_position = [int(((whole.t.round() == s) & whole.alive & (whole.y > common.RIVER_Y)).sum()) for s in seconds]
    players = []
    for u, y in g.y.items():
        # The rows common.py interpolates between, chosen as Game does.
        rows = e[e.event.isin(["move", "eat", "clean"]) & (e.player_id == u)].dropna(subset=["x", "y"]).drop_duplicates("t")
        mine = whole[(whole.player_id == u) & whole.alive]
        exact = {int(t): float(v) for t, v in zip(mine.t.round(), mine.y)}
        players.append(
            {
                "player_id": u,
                "times": [float(t) for t in rows.t],
                "y": [float(v) for v in y],
                "exact": [exact.get(s) for s in range(len(y))],
            }
        )
    result.append(
        {
            "game_id": g.id,
            "game": game,
            "round": int(rnd),
            "T": g.T,
            "oranges": int(len(g.oranges)),
            "trash": int(len(g.trash)),
            "eaten": int(len(g.eaten)),
            "cleaned": int((e.event == "clean").sum()),
            "deaths": int((e.event == "death").sum()),
            "tracked": len(g.x),
            "headcount": [float(v) for v in g.headcount()],
            "headcount_positions": by_position,
            "river_y": common.RIVER_Y,
            "players": players,
        }
    )
print(json.dumps(result))
