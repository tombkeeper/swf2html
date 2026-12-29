# SWF2HTML

[简体中文](../README.md) · **English**

**Windows x64 · 0.5.0** · [User guide](USER_GUIDE.md) · [Build and test](BUILD_AND_TEST.md) · [MIT license](../../LICENSE)

Convert a Flash movie into a single HTML file that plays offline. The page contains the converted scene, media assets, and playback code. It runs without a Flash plug-in and does not embed the original SWF.

| Task | Tool | Input | Output |
| --- | --- | --- | --- |
| Play a movie in a browser | `swf2html.exe` | SWF or Windows Flash Projector | Standalone HTML file |
| Extract the movie from a Projector | `exe2swf.exe` | Windows Flash Projector | SWF with its original compression |

Both tools read the input file without running the EXE. To create a web page from a Projector, pass it directly to `swf2html.exe`.

## Quick start

If you already have the executables, drag a file onto the appropriate program icon. By default, the tool saves the result beside the input file with the same base name, creation time, and last modified time.

Both tools follow the Windows display language. They use Simplified Chinese for any Chinese display language and English otherwise. Use `--lang en` or `--lang zh` to override the command-line language.

By default, the converter embeds a minified player and a losslessly compressed Gzip scene. Playback requires a browser with `DecompressionStream`. Use `-C` or `--no-compress` to export the previous uncompressed format.

The same HTML file shows playback prompts in Simplified Chinese when the browser's preferred language is Chinese and in English otherwise. The movie's own text stays in its original language.

To build from source, follow the [build instructions](BUILD_AND_TEST.md) to set up Rust, Node.js with npm, and a native linker. Run these commands in PowerShell from the project root.

```powershell
.\build.ps1
.\bin\swf2html.exe --lang en -d out "examples\双轨实验室.swf"
```

Open `out\双轨实验室.html` in a browser. You can also open the two HTML files included in `examples/` directly from disk. Both examples are silent.

| Example | What to try |
| --- | --- |
| [Dual Orbit Lab](../../examples/双轨实验室.html) | Click a label to edit the Chinese text. Pause one orbit and watch the other orbit and the nested animations. |
| [Moon Cape Lighthouse](../../examples/月岬灯塔.html) | Click the light switch or press Space and watch the counter. Click **切换天色** (Change sky) twice to return to the moonlit sky. |

## Compatibility

SWF2HTML supports vector graphics, masks, morph shapes, bitmaps, fonts, text, nested timelines, MP3 audio, and a subset of ActionScript 1, 2, and 3. Complex scripts, some visual effects, and interactions that rely on external services may behave differently or fail. After conversion, check the opening sequence, buttons, sound, and replay.

### Browser support for Gzip decompression

The table lists the first stable desktop version of each browser to support `DecompressionStream("gzip")` and its release date. The figures come from MDN’s [API compatibility data](https://github.com/mdn/browser-compat-data/blob/main/api/DecompressionStream.json) and [browser release records](https://github.com/mdn/browser-compat-data/tree/main/browsers).

| Browser | Minimum version | Release date |
| --- | --- | --- |
| Chrome | 80 | 2020-02-04 |
| Microsoft Edge | 80 | 2020-02-07 |
| Safari | 16.4 | 2023-03-27 |
| Firefox | 113 | 2023-05-09 |

## Documentation

- The [user guide](USER_GUIDE.md) covers command-line options, batch processing, overwrite protection, and playback issues.
- [Technical design](DESIGN.md) explains file parsing, scene compilation, script execution, and audio synchronization.
- [Build and test](BUILD_AND_TEST.md) covers the development environment, default tests, and optional browser and Adobe comparisons.
- See the [changelog](CHANGELOG.md) for changes by version and [third-party notices](THIRD_PARTY_NOTICES.md) for dependencies and licenses.
