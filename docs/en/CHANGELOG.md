# Changelog

[简体中文](../CHANGELOG.md) · **English**

[Project home](README.md) · [User guide](USER_GUIDE.md) · [Build and test](BUILD_AND_TEST.md)

## 0.5.0

- `swf2html` now embeds a player minified at build time and compresses scene JSON losslessly with Gzip by default. `-C` or `--no-compress` disables both optimizations and preserves the previous HTML format. The first build installs Terser via npm. Running the converter requires neither tool.
- Both tools now use Simplified Chinese for Chinese Windows display languages and English otherwise. `--lang zh` and `--lang en` override the command-line language only.
- Standalone HTML pages now include both languages. When a page opens, the browser's preferred language determines the playback prompts, accessible button label, and console diagnostics. Chinese selects Simplified Chinese. All other languages select English.
- Fixed a problem that prevented some Windows Projectors with extra data after the embedded FWS from opening. Both `exe2swf` and `swf2html` now check the frame count and end tag before skipping trailing bytes.
- Organized the [test directories](BUILD_AND_TEST.md#test-directories) by purpose. Browser and reference player tests share sample settings. Historical baselines now live in `tests/baselines/`. Run Adobe comparisons with `tests/compare-adobe.ps1`.
- Consolidated the user guide, technical design, and testing documentation. Local comparison reports now go to `.build/reports/`.
- Renamed the validated version of the lighthouse example to [Moon Cape Lighthouse](../../examples/月岬灯塔.html). Only the generator remains for the original version. The [backward jump test](BUILD_AND_TEST.md#lighthouse-backward-jumps-and-screenshots) recreates the original SWF and HTML as needed and removes them afterward.
- Added checks for asset references, jump targets, and recursive nesting before playback. Conversion can continue with warnings after certain media and script errors.
- Isolated errors in graphics, sound effects, and nested animations. The player keeps the previous frame if a whole frame fails to render. After repeated failures it pauses playback and stops audio. New tests cover [malformed inputs](BUILD_AND_TEST.md#browser-regression-tests) and [playback scans and frame-by-frame comparisons](BUILD_AND_TEST.md#local-movie-regression-tests).
- Fixed a freeze that left audio playing when a bitmap fill referenced an undefined bitmap. As in Adobe Flash Player 32, the player now draws the missing fill in solid red and continues rendering other layers and subsequent frames.
- Added `-P` / `--no-play-button` to `swf2html`. This option omits the page's play button and starts the animation immediately. Default playback behavior is unchanged.
- Fixed an issue where the opening animation ran ahead of the audio when the browser suspended audio playback. When autoplay is blocked, a single round play icon appears. Clicking it starts the animation and sound together from the first frame.
- Switched the default tests to SWF files and mock Projectors generated at test time. Enable the `real-samples` feature to run acceptance tests with local movies.
- Added automated Windows checks for the build, command-line tools, and conversion of the original examples. The build script supports tools on the system path and explicitly configured tool paths.
- Organized the public documentation, third-party notices, and MIT license. The source distribution excludes third-party movies, screenshots, historical baselines, and local tools.

## 0.4.0 development version

- `swf2html` converts an SWF file or a Windows Flash Projector into a standalone HTML file. It supports vector graphics, bitmaps, text, nested timelines, a subset of AVM1 and AVM2 scripts, and MP3 tracks.
- Improved timeline synchronization during loading sequences, audio playback, and replay.
- `exe2swf` uses the Projector footer to extract the original SWF, preserving the FWS, CWS, or ZWS format.
- Both tools support custom output paths, batch processing, dry runs, and quiet mode. By default, they copy the creation time and last modified time from the input. Use `-T` to disable timestamp copying.
