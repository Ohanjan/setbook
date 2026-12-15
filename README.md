# Setbook

A training log that runs in the browser. Pick an exercise, log your sets, and it tells you what to lift next time.

## Run it

Double-click `index.html` to open it in a browser, or serve the folder from the parent directory:

```
python -m http.server 5178 --directory gym-log
```

There is no build step and no backend. Data is kept in the browser's `localStorage` under the key `setbook.v1`. Use Settings → Export backup to keep a copy.

## Files

- `index.html`, `styles.css`, `app.js`: the app
- `data/curated.js`: hand-picked exercises (classic, research-backed, trending), with cues and notes
- `data/library.js`: about 820 more exercises, generated from wger.de by `tools/build_library.py`
- `tools/wger_raw.json`: the raw wger dump the library is built from

## How "next session" is worked out

Double progression, per exercise:

1. Each exercise has a rep range (compound 6–10, isolation 10–15, bodyweight 8–15) and a weight step (for example 2.5 kg on a barbell press, 5 kg on a squat). Both can be changed per exercise.
2. If every set at your top weight reached the top of the range, add one step (two steps if you logged 3+ reps left in the tank).
3. If all sets were inside the range, keep the weight and add a rep.
4. If some sets fell under the range, keep the weight. If that happens two sessions in a row, drop about 10%.
5. Bodyweight sets (weight 0) progress by reps until the top of the range, then suggest adding load.

## Licence note

Exercises in `data/library.js` come from [wger](https://wger.de) and are CC-BY-SA 4.0. Keep the attribution in the app if you publish it.
