# Technical design

[简体中文](../技术设计.md) · **English**

[Project home](README.md) · [User guide](USER_GUIDE.md) · [Build and test](BUILD_AND_TEST.md)

## Conversion pipeline

The two Rust programs share [command-line handling](../../src/cli.rs) and [input parsing](../../src/input.rs). The extractor copies a range of bytes. The converter parses the SWF and compiles its scripts before it builds the page. The browser only needs the resulting scene and media assets to play the movie.

```text
Standalone SWF ───┐
                  ├─ SWF bytes ─ Decompress and parse ─ Compile scene ─ Single HTML file
Windows Projector ┘      │                                                     │
                         └─ exe2swf copies the original bytes          Canvas 2D + Web Audio
```

### Display language

At startup both tools call [`GetUserDefaultUILanguage`](https://learn.microsoft.com/en-us/windows/win32/api/winnls/nf-winnls-getuserdefaultuilanguage) to read the current Windows user's display language. The low 10 bits of the [language identifier](https://learn.microsoft.com/en-us/windows/win32/intl/language-identifiers) give the primary language. Chinese (`0x04`) selects the Simplified Chinese interface. All other values select English. On non-Windows builds the tools use the first nonempty value of `LC_ALL`, `LC_MESSAGES`, and `LANG`, in that order. Only the language subtag `zh` selects Chinese.

The tools look for `--lang` before the `--` separator and apply that override before parsing the remaining options. Command-line help, argument errors, and conversion diagnostics use the selected language. The tools insert filenames and movie data into messages without translating them.

The [HTML player](../../runtime/player.ts) reads `navigator.language` at page load and falls back to the first entry in `navigator.languages` if needed. A primary language subtag of `zh` selects Simplified Chinese. All other values select English. The player sets the document's `lang` attribute and the play button's accessible name accordingly. The scene stores Chinese and English conversion warnings in `warnings` and `warningsEn`. The browser logs only the selected version.

### Input boundaries

The header identifies a standalone SWF as FWS, CWS, or ZWS. For FWS, the declared length must equal the file size. CWS uses zlib compression and ZWS uses LZMA. Both compressed formats declare the uncompressed length in the header.

For a Windows Projector, the parser checks the `MZ` signature, the location and signature of the PE header, and the footer marker `56 34 12 FA`. The last four bytes give the payload length `n` as a little-endian 32-bit integer. For a file of length `L`, the payload occupies `[L - 8 - n, L - 8)`. The SWF starts at the first byte of this range. SWF signatures that happen to appear in the player code have no effect on the calculation.

Some Projectors include data after the SWF in `n`. If the embedded FWS declares a smaller length than `n`, the parser walks the top-level tags, reading short or long tag headers and skipping the tag bodies. It accepts the declared boundary only if the declared frame count is positive, the number of top-level `ShowFrame` tags matches it, and a zero-length `End` tag ends exactly at that boundary. The parser then reports how many trailing bytes it skipped. It rejects an out-of-bounds length or a boundary it cannot verify. For CWS and ZWS it extracts the entire payload because the declared length describes the uncompressed data.

- [exe2swf](../../src/bin/exe2swf.rs) streams the verified byte range to disk without rewriting the header, decompressing the movie, or re-encoding it. Successful extraction does not guarantee that every asset or script will play.
- [swf2html](../../src/main.rs) limits both the full input and the declared uncompressed SWF length to 128 MiB each. It uses the `swf` crate to decompress the movie and parse its tags. The same movie should compile to the same scene whether it comes from a standalone SWF or a Projector.

### Single-file output

The [scene compiler](../../src/scene.rs) turns tags into stage properties, an asset table, the main timeline, child timelines, actions, and diagnostics. The [build script](../../build.rs) uses Node.js to strip TypeScript types and generate a base player and a player with AVM2 support. In both players, the script pairs each Chinese message with its translation from the [English translation table](../../runtime/en.json). A missing translation fails the build. The [HTML template](../../runtime/shell.html) embeds only the version needed for the scene and includes a play button according to the command-line options.

The [player build script](../../scripts/build-player.cjs) generates a plain and a minified version of each player. Terser runs only at build time and preserves scene field names and DOM properties. The converter selects one version per page.

The converter serializes the scene as JSON, escapes `<` to keep the data inside the script element, and escapes the filename for its HTML context. Both export modes use identical JSON bytes.

- By default, `flate2` compresses the JSON with Gzip. The converter writes the Base64 result to the `#movie` element with type `application/gzip`. The [loader](../../runtime/unpack.ts) uses the browser's `DecompressionStream("gzip")` and reads the scene before initializing audio and the playback clock. Missing decompression support and invalid data trigger localized messages.
- With `-C` or `--no-compress`, the converter preserves the previous page format. The unminified player [reads the JSON synchronously](../../runtime/scene.ts) from an `application/json` element.

The page contains no SWF, Projector, original ABC bytecode, or fragments that can be concatenated to reconstruct the SWF. Media assets may retain their original encoding. Playback requires no SWF parser, Flash plug-in, or Ruffle installation.

## Graphics and timelines

| Component | Conversion and playback |
| --- | --- |
| [Vector graphics](../../src/vector.rs) | Join contours according to fill direction. Preserve curves, strokes, gradients, and fill matrices. Interpolate between the start and end shapes using each instance's morph ratio. |
| [Bitmaps](../../src/bitmap.rs) | Handle shared JPEG tables, separate alpha channels, lossless bitmaps, PNG, and the first frame of a GIF. At playback, apply clipping, tiling, and color transforms using the fill matrix. |
| [Text](../../src/text.rs) | Draw static text from glyph outlines at their original positions. Preserve dynamic text fields, variable bindings, and editing state. Use browser input controls for editing. |
| [Display list](../../runtime/player.ts) | Apply placements, updates, and removals by depth to build the display list for each frame. Combine parent and child matrices and color transforms when drawing. Restore the canvas state at the end of each mask's depth range. |
| [Nested animation](../../runtime/timeline.ts) | Give each instance its own playhead, variables, functions, and child instances. Child timelines and frame events can keep running while the parent timeline is stopped. |

Each frame contains display list changes, sound triggers, and actions. Internal frame indices start at 0. The user interface, diagnostics, and acceptance tests number frames from 1. A jump uses the destination frame's display list directly. It does not run actions or play sounds from the skipped frames.

An instance's identity depends on its depth, symbol ID, and when it was placed. Updating a placement preserves state. Removing the object and placing it again creates a new instance. This distinction affects reverse playback and backward jumps.

In the original *Moon Cape Lighthouse* example, both backgrounds occupied the same depth. After a backward jump, Adobe Flash Player 32 kept the dawn background while the HTML player restored the moonlit sky from the destination frame. The distributed example places the night sky at depth 1 and dawn at depth 2. Both players then restore the night sky. Tests cover both layouts.

## Actions and interaction

- **AS1 and AS2.** The [AVM1 compiler](../../src/actions.rs) translates playback controls, variables, conditional branches, and functions into instructions. The [interpreter](../../runtime/actions.ts) limits call depth, stack size, and execution steps. Buttons have separate hit areas and handle presses, pointer movement out of the button, and releases independently.
- **Loading sequences.** `WaitForFrame` retains its target frame and the number of instructions to skip. Offline pages usually have all frames available immediately. The runtime recognizes a loading loop when the first frame waits, the intermediate frames contain no other actions, and the last frame explicitly jumps back to the first frame and plays. It runs that loop once before evaluating which frames are available locally. Recognition depends on the action sequence.
- **AS3.** The [AVM2 compiler](../../src/avm2.rs) parses `DoABC`, `DoABC2`, and `SymbolClass`. It extracts constants, classes, methods, and symbol bindings and converts branch offsets to instruction indices. The [runtime](../../runtime/avm2.ts) supports document classes, some inheritance, frame scripts, events, dynamic drawing, and display object operations. It interprets input scripts through the supported instructions and APIs without executing them as JavaScript source.

Support varies across language features and Flash APIs. The full object model, exception handling, dynamic loading, complex filters, video, and some blend modes remain limited. Device font substitution may affect layout. For external navigation, the player displays the destination without opening it automatically.

## Audio and synchronization

The [audio compiler](../../src/sound.rs) supports MP3. It strips the SWF control fields and stores the MP3 bytes in the scene as Base64. The browser decodes the audio. The converter preserves the original sample rate and compressed data.

- **Event sounds** retain the sample rate, start offset, playback range, loop settings, and volume envelope. They can play independently during gaps in a streaming track.
- **Streaming sounds** use MP3 blocks from the same timeline. The player decodes the blocks together to preserve dependencies between them. Consecutive frames form playback intervals. Cumulative sample counts and `SeekSamples` determine each frame's audio position. A jump, stop, or exit from an interval cancels the old audio source. Playback can then resume from the new position.
- **Timing** uses `AudioContext.currentTime` when Web Audio is available and `performance.now()` otherwise. Switching clocks preserves the time remaining in the current frame. If an animation callback arrives late, playback advances by the elapsed time and audio starts at the corresponding offset.
- **Opening sequences** wait for user input by default when the browser blocks autoplay with sound. Playback then starts from the beginning. The `-P` option allows the animation to start immediately. For a linear opening with a known stop point, the player can schedule the stop in advance so audio ends at the menu.

## Error handling

Conversion stops if decompression fails or if the header, stage parameters, critical tag structure, or frame counts are invalid. When a failure affects only part of the scene, the converter records a warning and tries to keep other objects working.

| Failure | Response |
| --- | --- |
| Missing or damaged bitmap | Fill the original outline in red and continue applying color transforms. |
| Invalid glyph, degenerate gradient, or missing display object | Preserve the positions of other glyphs, fall back to the first gradient color when possible, and skip missing objects. If mask construction fails, use an empty mask. |
| Faulty sound or action | Isolate the damaged sound effect, streaming track, or AVM1 action block. Actions that already ran keep their effects. |
| Out-of-range jump, unknown tag, or circular reference | Clamp numeric targets to valid frames and ignore unknown tags. Check active ancestors during traversal and limit nesting depth and instance count. Pause a timeline after 256 consecutive jumps. |
| Rendering or timeline update failure | Draw to a temporary canvas and present only complete frames. Keep the previous frame after an isolated whole-frame failure. Pause playback and stop audio after three consecutive whole-frame rendering failures or three consecutive timeline update failures. |

The converter removes duplicate warnings, keeps up to 64 distinct messages, and adds a notice if it omits more. The runtime console records up to 32 distinct failures and the main timeline frame where each first occurred. After conversion, verify the actual playback paths, especially branches that depend on buttons, backward jumps, or replay.
