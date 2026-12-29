# Measuring what she costs

Before a release, measure her and compare the numbers with those of the last release, so that you can see
whether she became lighter or heavier.

| Command | What it measures |
| --- | --- |
| `npm run measure:cpu` | The installed app on the desktop: the processes of AIRI (the background processes by name), the `natsume-*` helpers, `WindowServer`, `coreaudiod`, and `replayd`, with their share of one core, their memory, and the totals. |
| `npm run measure:stage` | The stage of a checkout alone in Electron: while she only breathes, and while she passes her usual time. |

The memory of the graphics process is its `footprint`. The memory of the other processes is the resident
size (`rss`), which counts shared pages in each process, so the total is too high. Compare it only with another
total of the same kind.

## Before you measure

- Connect the charger. On the battery she breathes at 20 frames a second, so the gate of 29 frames fails.
- Quit Hammerspoon, games, recording and video programs, and browsers. `measure:cpu` reminds you of some of
  the programs that are still running.
- Do not change the display setup or the refresh rate between two releases.
- Run the commands from the checkout that you installed. The result records the commit of the checkout, not
  of the installed files.
- Let the machine rest for a few minutes after the build.

## Measure

Keep the results outside the repository, for example in `~/natsume-measure/<machine>/`. Do not commit them.

```sh
npm run measure:cpu -- --seconds 60 --json ~/natsume-measure/cpu-new.json --compare ~/natsume-measure/cpu-last.json
npm run measure:stage -- --json ~/natsume-measure/stage-new.json --compare ~/natsume-measure/stage-last.json
```

For the first release leave out `--compare`. Do not touch her or the pointer while it counts.

Run each command three times and take the run with the middle `每帧毫秒数` as the result of the release.
`measure:cpu` needs AIRI running with her installed and standing. `measure:stage` needs no running AIRI.

A result has the model of the hardware, the refresh rate, the source of power, the commit, and the time. It has
no host name. `--machine <name>` adds a name for two machines of one model.

## Locate a slow frame

Add `--actions` to draw a fixed sequence after the two baseline sections. It takes about 16 extra
seconds, independent of `--seconds`. Use `--hidden` to run without showing the window. This keeps
background throttling off. Compare runs with the same window mode.

```sh
npm run measure:stage -- --hidden --scale 0.6 --json ~/natsume-measure/baseline.json
npm run measure:stage -- --hidden --actions --scale 0.6 --json ~/natsume-measure/actions-1.json --compare ~/natsume-measure/baseline.json
```

Repeat the second command twice with fresh output names. Keep all three reports, the full commit
from `git rev-parse HEAD`, and the same machine, power source, scale and refresh rate. Check
`meta` on each run. To compare diagnostics, pass the first action report to `--compare`.
Older reports without `actions` still work. Omit `--actions` when measuring a checkout that predates
frame events. The existing sections and release gates are independent of the action run.

The script turns through six views, picks her up, throws and catches her, throws her again through
landing, sits her down, stands her up, then starts and stops a synthetic beat. It drives stage messages
without moving the desktop window or capturing audio. The optional `actions` object gives overall and
per-action counts, nearest-rank P95, P99 and maxima in milliseconds.

- `intervalMs` measures time between completed stage draws. The action is the one requested for the
  ending frame, including the first frame after a switch. This measures renderer cadence, not hardware
  presentation time.
- `renderMs` measures the work of one stage draw, including animation and submission to the renderer.
  A long gap with a short draw warrants checking scheduling and message handling.
- `longest` records the action, elapsed time since the first draw, pace, target interval and draw cost.
  The previous draw sets the target from the actual display stride and governor rates. A gap over
  1.5 times that target counts toward `late`. Normal rest intervals stay in the distribution.
  `worstDelay` records the largest excess among late frames, or is null.

## The gates

The exit code is not 0, and the failed items are named, when:

- while she stands and only breathes, she draws fewer than 29 frames a second (on a display that cannot give
  that, such as 144 Hz with its 28.8, the gate is 97% of what it can give);
- with `--compare`, the time of a frame or the memory of the graphics process is more than 1.15 times the older one;
- a number of a gate is missing, for example because the installed version gives no account.

A comparison is refused for another machine, another refresh rate, or an unknown refresh rate. Rates within
3% of each other are the same: the reading of one display differs a little from run to run.
`measure:cpu` learns the refresh rate from the account of her stage.

## Who reads it

The person who prepares the release runs it on each test machine and puts the failed items and the changes of
the totals on the issue of the change. The coordinator of the project decides what to do with a failed gate.
