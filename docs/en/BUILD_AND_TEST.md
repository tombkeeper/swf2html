# Build and test

[简体中文](../构建与测试.md) · **English**

[Project home](README.md) · [User guide](USER_GUIDE.md) · [Technical design](DESIGN.md)

Run these commands in PowerShell from the project root. Choose tests based on what changed. The default build runs tests with synthetic inputs. You can build and run them without private movies, Python, a browser, or Flash Player.

| What to check | Command or procedure | Requirements |
| --- | --- | --- |
| Compilation, command-line behavior, and file integrity | `.\build.ps1` | Rust, a native linker, Node.js 24+, and npm |
| Graphics, scripts, touch input, and error handling | Run `.\tests\prepare.ps1`, then the browser tests | Python 3.10+, Playwright, and Edge |
| Extraction and conversion with two local inputs | `cargo test --locked --features real-samples` | The local SWF and Projector |
| Interaction and replay in three movies | `node tests/browser/compatibility.cjs --real` | The browser test environment and three HTML files |
| Graphics, playback progress, and sound compared with Adobe Flash Player | `.\tests\compare-adobe.ps1` | Local movies, exported pages, reviewed baselines, NumPy, Pillow, and the browser test environment |

## Build and default tests

Install stable Rust on Windows and the native linker for your toolchain. The first build downloads the dependencies pinned in [Cargo.lock](../../Cargo.lock) and [scripts/package-lock.json](../../scripts/package-lock.json). If the pinned version of Terser is missing, the build script runs npm with install scripts disabled and installs the packages in `scripts/node_modules/`. Before running Cargo directly, run `npm ci --prefix scripts --include=dev --ignore-scripts` once. Repeat this command after changes to the npm lockfile. With the npm packages installed and the Cargo cache populated, set `$env:CARGO_NET_OFFLINE = "true"` to build offline.

```powershell
rustc --version
cargo --version
node --version
npm.cmd --version
.\build.ps1
node --no-warnings tests/browser/avm1.cjs
```

The [build script](../../build.ps1) runs `cargo test --locked`, then `cargo build --locked --release --bins`. On success, it copies both executables to `bin/`. Intermediate files go to `.build/target/`. The last command above separately verifies the order of AVM1 frame waits and backward jumps. [Windows CI](../../.github/workflows/ci.yml) also checks that private inputs are absent, validates Node.js test script syntax, exercises the command-line tools, and converts both original examples. The HTML files generated with `--lang zh` and `--lang en` must match byte for byte for each example. CI also [compares both examples](../../tests/browser/scene.cjs) with their `--no-compress` exports. The decoded scene JSON must match byte for byte. Both the player and the HTML file must be smaller in the default export.

The PowerShell scripts first check the `NODE`, `PYTHON`, and `NODE_PATH` environment variables. For unspecified executable paths, they search `PATH` and then consult the optional `.build/local-tools.json` file. If Cargo is unavailable on the system path, the build script also checks `.build/cargo/` and `.build/rustup/`.

CI also uses `Get-UICulture` to check that the default help for each program matches the help for the explicitly selected language. `cargo test --locked --lib` covers Simplified and Traditional Chinese, other languages, and unknown language identifiers.

The [synthetic inputs](../../tests/support/mod.rs) cover FWS, CWS, ZWS, mock Projectors, event sounds, and gaps in streaming audio. You can run the test suites individually.

| Test | Acceptance criteria |
| --- | --- |
| [`cargo test --locked --test cli`](../../tests/cli.rs) | Dry runs write nothing. Conflicts never overwrite files. Batch inputs, exit codes, quiet mode, and timestamp options behave as described in the user guide. Check automatic selection, `--lang` overrides, help, argument errors, warnings, and summaries in both languages. Changing the command-line language must preserve output file contents. |
| [`cargo test --locked --test exe2swf`](../../tests/exe2swf.rs) | Extract all three formats byte for byte. Skip trailing data only after verifying the end of an embedded FWS. Reject damaged headers, lengths, and footers. Ignore unrelated FWS signatures in the player stub. |
| [`cargo test --locked --test swf2html`](../../tests/swf2html.rs) | The same movie produces equivalent content from an SWF file and a Projector. Check audio bytes, playback intervals, timestamps, and overwrite protection. |

## Test directories

| Location | Purpose |
| --- | --- |
| `tests/*.rs` and `tests/support/` | Rust integration tests and synthetic inputs |
| `tests/fixtures/` | SWF generators, structural checks, and [sample settings](../../tests/fixtures/cases.json) shared by browser and reference player tests |
| `tests/browser/` | Graphics, scripts, audio, replay, and error handling |
| `tests/adobe/` and `tests/ruffle/` | Capture and comparison scripts for each reference player |
| `tests/baselines/` | Local baselines. The `html/` directory holds historical pages, `adobe/` holds Adobe reference data, and `lighthouse/` holds lighthouse screenshots. |

Temporary samples and captures go to `.build/`. Reports go to `.build/reports/`. The public source distribution excludes third-party movies, third-party players, the desktop capture adapter, and private baselines.

## Browser regression tests

Build the tools first. Make sure Node.js can load `playwright`. Set `NODE_PATH` to the module directory if needed. The tests use Edge by default. To select a different installed browser channel, set `BROWSER_CHANNEL`.

```powershell
.\tests\prepare.ps1
node tests/browser/rendering.cjs --formats
node tests/browser/avm2.cjs
node tests/browser/compatibility.cjs
```

The [preparation script](../../tests/prepare.ps1) regenerates the SWF and HTML files for both original examples in `examples/`. **Save any manual edits elsewhere before running it.** The script also copies format samples from the local Cargo cache and writes synthetic test files to `.build/fixtures/`. Browser tests open the same offline pages with different preferred languages. They check the page language, conversion warnings, the pause notice after repeated rendering failures, and the AS3 error message. The tests also cover the Base64 fallback and localized messages for missing decompression support and corrupt data. These commands require no private baselines.

- [Graphics and text](../../tests/browser/rendering.cjs) covers *Dual Orbit Lab*, bitmap fills, fonts, editing Chinese text, instance removal, and nested playback.
- [AS3 and interaction](../../tests/browser/avm2.cjs) covers the light, counter, and backward jump between skies in *Moon Cape Lighthouse*, touch input in portrait and landscape, dynamic drawing, and execution limits. The test copies the exported HTML file alone to a temporary directory, opens it offline, and checks for embedded original SWF or ABC data.
- [Error handling](../../tests/browser/compatibility.cjs) uses [synthetic samples](../../tests/fixtures/tolerance.py) with missing bitmaps, out-of-range jumps, faulty scripts, and circular references. It then simulates failures in individual shapes, whole-frame rendering, and audio devices. Unaffected objects should keep playing. Repeated whole-frame failures should pause playback and stop audio.

### Lighthouse backward jumps and screenshots

In the distributed example, the backgrounds occupy different depths. During the AS3 tests, a [helper script](../../tests/fixtures/lighthouse.cjs) temporarily recreates the original version with both backgrounds at the same depth and converts it to HTML. The helper cleans up both files on completion or assertion failure. When invoked directly through Node.js, it looks for Python in the `PYTHON` environment variable, the `PYTHON` entry in `.build/local-tools.json`, and finally `python` on `PATH`, in that order.

```powershell
python -B tests/fixtures/lighthouse_audit.py
python -B tests/fixtures/lighthouse_audit.py --measure
```

The first [audit command](../../tests/fixtures/lighthouse_audit.py) checks both timelines, the original file's hash, and the generated version of the distributed example. It also creates three controlled variants in `.build/sky/`. The separate `--measure` mode reads local screenshots from `tests/baselines/lighthouse/` and uses NumPy and Pillow to recalculate image differences after the backward jump.

To reproduce the original version manually, run `python -B tests/fixtures/as3_fixture.py --same-depth .build/sky`, followed by `.\bin\swf2html.exe .build\sky\same-depth.swf`. In both Flash Player and the browser, click **切换天色** (Change sky) twice and check the background and corner label. Files generated manually remain in `.build/sky/`.

To repeat the earlier beam sweep experiment, run `node tests/adobe/lighthouse.cjs` to capture the original version in a browser. Then run `python -B tests/adobe/measure_lighthouse.py` to calculate the beam period, angle, and text positions. The second command also requires the original Adobe screenshots captured at 175% scaling and the timing logs in `.build/adobe32/`.

## Local movie regression tests

The [sample manifest](../../tests/fixtures/cases.json) lists filenames, hashes, frame rates, button coordinates, screenshot frame numbers, and gaps in the audio tracks for the first two movies below. Put the matching SWF and EXE in `examples/real/`. Run `cargo test --locked --features real-samples` to check the bytes extracted from the Projector, scene equivalence, and MP3 data.

For just the first two movies, run `node tests/browser/rendering.cjs --baseline-only` to compare scene data and rendered pixels frame by frame against historical exports. Both `rendering.cjs` and `avm2.cjs` read `--baseline` data from `tests/baselines/html/` by default. Set `BASELINE` to use another directory.

The three-movie browser regression requires all three HTML files in `examples/real/`. A normal run checks frame progression, stops, interaction, replay, and audio decoding. For a frame-by-frame comparison, set `BASELINE` to a separate directory containing older exports with the same three filenames. The historical baseline above does not include `脚皮.html`.

```powershell
node tests/browser/compatibility.cjs --real
node tests/browser/compatibility.cjs --scan "examples\real\脚皮.html" 80,290,175
```

| Movie filename stem | Menu frame | First main frame | Final stop frame |
| --- | ---: | ---: | ---: |
| 可恶洋葱 | 96 | 98 | 523 |
| 霸王餐 | 98 | 99 | 574 |
| 脚皮 | 80 | 82 | 1225 |

The `--scan` option steps through a trusted local export using a controlled clock. Each optional argument specifies a click as `frame,x,y` in stage coordinates. A stationary main timeline can mean the movie is waiting for a click or that only child timelines are playing. The check fails if the scan misses a scheduled click, the page throws an exception, or the runtime reports a fault. The scan covers only the specified path.

## Adobe comparison

The [comparison script](../../tests/compare-adobe.ps1) needs the first two input files and their previously verified HTML exports with matching base names in `examples/real/`. It also requires local copies of `tests/baselines/adobe/adobe32.zip` and `tests/baselines/adobe/adobe32-sync.json`. By default, the script reads existing Adobe captures. It never launches Flash Player or runs the input Projector.

```powershell
.\tests\compare-adobe.ps1
```

The [preparation program](../../tests/adobe/prepare.py) rebuilds the two local movies and both original examples in an isolated directory with `--lang zh`. It compares all four HTML files byte for byte with the approved exports and checks for embedded copies of the originals. Browser tests use both a controlled clock and real time to check the opening, releasing the pointer outside a button, main playback, stopping, and replay. The [opening tests](../../tests/adobe/opening.cjs) open the same page with Simplified Chinese, Traditional Chinese, English, and Japanese browser settings to verify the play button's accessible name and the blocked audio notice. Audio tests cover browsers that allow or block autoplay with sound. They also check that audio stops at the menu and event sounds play during gaps in streaming audio.

The [comparison program](../../tests/adobe/compare.py) aligns the captures by visual progress before calculating differences. The main acceptance criteria are as follows.

| Metric | Required result |
| --- | ---: |
| 95th percentile of the per-frame mean absolute image difference during main playback | ≤ 6 |
| Relative frame rate deviation | < 3% |
| Share of expected frames actually presented by the browser | ≥ 97% |
| 95th percentile of the absolute time difference between the canvas and audio timelines | ≤ 50 ms |

The timing metric excludes physical display and speaker latency. See `failures` in the comparison program for the complete set of checks.

Results go to `.build/adobe/result.json`. Open `.build/reports/Adobe-实测对照.html` offline to read the report. A nonzero exit code indicates missing inputs, a failed capture, a change in exported content, or an out-of-range metric. Review the report before deciding whether to update a baseline.

| Option | Purpose |
| --- | --- |
| `-Full` | First run `.\tests\prepare.ps1` and supply `tests/baselines/html/` or point `BASELINE` to the corresponding directory. This mode adds repeated replay, graphics, AS3, and historical baseline tests. |
| `-ReportOnly` | Reuse the last complete local capture to rerun comparisons and regenerate the report. Capture again if the previous run was interrupted, files have changed, or the capture directory has been cleared. |
| `-LiveCapture` | Verify the local player and read previously recorded data from `.build/adobe/live/`. This option does not automate the desktop. |

To update the Adobe reference data, run [verify-player.ps1](../../tests/adobe/verify-player.ps1) to check the specified player's SHA-256 hash, digital signature, and timestamp. Run `python -B tests/adobe/prepare.py` to prepare standalone SWF files. The local desktop capture adapter `tests/adobe/record.mjs` records the menu, cancellation, playback, and replay. Run `python -B tests/adobe/meter.py onion 90` to record peak player volume. Use `meal` for the second movie. Once both sets of data are available, run `.\tests\compare-adobe.ps1 -LiveCapture`. After review, use [archive.py](../../tests/adobe/archive.py) to create a candidate baseline. The script leaves the reviewed archive intact.

### Opening audio startup

The default comparison checks autoplay, waiting for a user gesture, and playback with the page's play button disabled. To check whether the main audio track starts twice after an audio interruption, first run `python -B tests/adobe/prepare.py` or complete a standard comparison. Then run `node tests/adobe/opening.cjs --startup`. Add `--meal` to test only *霸王餐* and `--timed` to vary how long the pointer stays down. Each mode runs 16 trials and writes the results to `.build/adobe/startup*.json`.

## Ruffle comparison

Place a local self-hosted build of Ruffle in `.build/ruffle/` or set `RUFFLE_PATH` to its directory. Both comparisons require Playwright, Edge, NumPy, and Pillow. The first group of commands compares 16 selected frames from the two local movies and their HTML exports. The second uses samples prepared by `tests/prepare.ps1` to compare the lighthouse at night and dawn and check the light's state. Screenshots go to `.build/images/`.

```powershell
node tests/browser/playback.cjs
node tests/ruffle/capture.cjs
python -B tests/ruffle/compare.py

node tests/browser/avm2.cjs --reference
python -B tests/ruffle/compare_as3.py
```
