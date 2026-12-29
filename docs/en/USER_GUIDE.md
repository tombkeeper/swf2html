# User guide

[简体中文](../使用手册.md) · **English**

[Project home](README.md) · [Build and test](BUILD_AND_TEST.md)

## Interface language

Both tools check the current user's Windows display language at startup. Simplified and Traditional Chinese both select the Simplified Chinese interface. All other or unrecognized display languages select English. Drag and drop follows the same rule.

Use `--lang en` for English or `--lang zh` for Chinese to override the system setting. The forms `--lang=en` and `--lang=zh` also work. Specify the option once before `--`. It applies to the entire batch for this invocation.

```powershell
.\bin\swf2html.exe --lang en --help
.\bin\exe2swf.exe --lang en --help
.\bin\swf2html.exe --lang en "animation.swf"
```

`--lang` controls only command-line help, status messages, warnings, and errors. Both settings produce the same HTML for the same input. The extracted SWF bytes are also identical.

**Playback prompts follow the browser's preferred language.** If the browser's first choice is Chinese, including Traditional Chinese, the page uses Simplified Chinese. All other preferences select English. This applies to the play button's accessible name, notices about blocked audio, and player diagnostics in the browser console. The movie's own text and script output stay unchanged. Reload the page after changing the browser's preferred language. To use this feature with a page from an older version, convert the original file again.

## Convert or extract a movie

Run the commands below in PowerShell from the project root. Replace the example filenames with your own paths and put double quotes around paths that contain spaces. You can also drag one or more files onto the program icon in File Explorer. For everyday use, you only need the executable for the task.

```powershell
.\bin\swf2html.exe --lang en "animation.swf"
.\bin\swf2html.exe --lang en -o "web\demo page.html" "demo.exe"
.\bin\exe2swf.exe --lang en -o "originals\demo.swf" "demo.exe"
```

The first command saves `animation.html` next to the input file. The second converts a Projector directly to HTML. The third extracts the embedded SWF, preserving its original FWS, CWS, or ZWS format.

Both tools support Windows Flash Projectors with a standard footer. The standalone Flash Player itself contains no movie. Ordinary executables, files with missing footers, and custom third-party wrappers cannot be extracted this way. In `swf2html`, the input file size and the declared uncompressed SWF size must each be at most 128 MiB.

A warning about skipped trailing data means the tool verified where the embedded FWS ends. The extracted SWF contains the original movie bytes up to that boundary. The tool leaves out any data appended after the movie.

## Command-line options

```text
swf2html [options] <input>...
exe2swf  [options] <input>...
```

| Option | Effect |
| --- | --- |
| `-o`, `--output <file>` | Specify the full output path, including the filename and extension. Accepts a single input. |
| `-d`, `--output-dir <directory>` | Save all results in one directory. Keep each input's base name and change the extension. |
| `-T`, `--no-preserve-times` | Let the operating system manage output timestamps instead of copying them from the source. |
| `-P`, `--no-play-button` | For `swf2html` only. Omit the page's play button and start the animation immediately. |
| `-C`, `--no-compress` | For `swf2html` only. Use the unminified player and plain scene JSON. |
| `-n`, `--dry-run` | Read the inputs, check whether conversion or extraction can proceed, and show the destination paths. Leave files, directories, and timestamps unchanged. |
| `--lang <language>` | Set the command-line language to `zh` for Chinese or `en` for English. The default follows the system display language. |
| `-q`, `--quiet` | Show only errors. Suppress warnings, success messages, and the summary. |
| `-h`, `--help`, `/?` | Show help and examples. |
| `-V`, `--version` | Show the version. |
| `--` | Treat all remaining arguments as input paths. Use this for filenames that start with `-`. |

The `-o` and `-d` options are mutually exclusive. You can also write them as `--output=file` and `--output-dir=directory`. The tools create missing output directories when writing files. Even after a successful dry run, writing can fail if you run out of disk space or lack write access.

## HTML compression

By default, each page embeds a player minified at build time and scene JSON compressed losslessly with Gzip. The encoded MP3 and image bytes stay intact. The result is still a single file that plays offline.

Playback requires a browser that supports `DecompressionStream("gzip")`. If the browser reports that it cannot decompress the scene or you want to inspect the JSON directly, save an uncompressed copy. You can combine the option with `-P`, `-T`, and other switches.

```powershell
.\bin\swf2html.exe --no-compress -o "animation-plain.html" "animation.swf"
.\bin\swf2html.exe -C -P -d "plain" "intro.swf" "credits.exe"
```

## Batch processing

Pass each file as a separate argument. Start with `-n` to preview the destinations, then remove it once you have checked the paths. Options apply to every input in the command.

```powershell
.\bin\swf2html.exe --lang en -n -d "web" "intro.swf" "credits.exe"
.\bin\swf2html.exe --lang en -d "web" "intro.swf" "credits.exe"
.\bin\exe2swf.exe --lang en -T -d "originals" "first.exe" "second.exe"
```

The tools do not expand wildcards such as `*.swf`. To convert all SWF files in a directory, use PowerShell to collect their paths and pass the array to the program.

```powershell
$files = @(Get-ChildItem -LiteralPath ".\assets" -File -Filter "*.swf" | Select-Object -ExpandProperty FullName)
if ($files.Count) {
    .\bin\swf2html.exe --lang en -d "web" @files
}
```

## Existing files and timestamps

| Situation | What happens |
| --- | --- |
| The destination HTML file exists | The tool only overwrites pages that carry its generator marker. It will overwrite manual edits if the marker is still present. |
| The destination SWF exists | If the bytes match, the tool skips writing the file but still copies timestamps by default. If the bytes differ, the tool reports an error and keeps the existing file. |
| Multiple inputs have the same destination | The tool cancels the entire batch before processing. For example, `demo.exe` and `demo.swf` in one directory would both produce `demo.html`. Use separate commands with `-o` to choose different names. |

On Windows, both tools copy the source file's creation time and last modified time to the output by default. With `-T`, Windows sets the timestamps on new files and updates the last modified time when an existing HTML file changes. An existing SWF with identical content keeps its original bytes and timestamps when you use `-T`.

```powershell
Get-Item -LiteralPath "demo.exe","originals\demo.swf" |
    Select-Object Name,CreationTimeUtc,LastWriteTimeUtc
```

## Playback and troubleshooting

- **The opening stops on the first frame.** When the browser blocks autoplay with sound, an opening with audio waits for user input. Click the play icon or the stage, or press Enter or Space, to start the animation and audio together.
- **I want the animation to start as soon as the page opens.** Run `.\bin\swf2html.exe --lang en -P "animation.swf"`. The movie's own buttons still work. If the browser blocks sound, a click lets streaming audio join at the current playback position. Earlier sounds will not play again.
- **The picture, audio, or controls behave differently.** Remove `-q` to see conversion warnings, then check the browser console. Timeline 0 is the main timeline. Frame numbers start at 1. A red fill usually indicates a missing or damaged bitmap. Audio support currently covers MP3. Missing assets, external links, and some scripts can limit playback. Developers can [scan a playback path](BUILD_AND_TEST.md#local-movie-regression-tests) to investigate.

## Exit codes

In PowerShell, read `$LASTEXITCODE` after the command finishes. The tools write normal messages to standard output and warnings and errors to standard error.

| Code | Meaning |
| --- | --- |
| `0` | All files succeeded, or the tool displayed help or version information. Compatibility warnings may still appear. |
| `1` | At least one file failed during processing or a dry run. The tool continues with the remaining files. |
| `2` | Missing input, invalid options, or conflicting output paths. The tool did not process the batch. |
