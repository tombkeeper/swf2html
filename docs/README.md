# SWF2HTML

**简体中文** · [English](en/README.md)

**Windows x64 · 0.5.0**　[使用手册](使用手册.md) · [构建与测试](构建与测试.md) · [MIT 许可证](../LICENSE)

将 Flash 动画转换为可离线打开的单个 HTML 文件。页面内含转换后的场景、资源和播放代码，无需安装 Flash 插件，也不携带原始 SWF。

| 想做什么 | 使用哪个工具 | 输入 | 输出 |
| --- | --- | --- | --- |
| 在浏览器中播放动画 | `swf2html.exe` | SWF 或 Windows Flash Projector | 独立的 HTML |
| 取出 Projector 中的原件 | `exe2swf.exe` | Windows Flash Projector | 保持原压缩格式的 SWF |

两个工具只读取输入文件，不启动 EXE。要生成网页，可直接转换 Projector。

## 快速开始

已有程序时，将文件拖到对应的程序图标上即可。默认在原文件旁生成同名结果，并沿用原文件的创建时间和修改时间。

两个工具默认跟随 Windows 显示语言。简体或繁体中文系统使用简体中文，其他系统使用英文。可用 `--lang zh` 或 `--lang en` 指定命令行语言。

默认导出会精简播放引擎并用 Gzip 无损压缩场景。浏览器须支持 `DecompressionStream`。如需原有的未压缩格式，转换时加 `-C` 或 `--no-compress`。

同一份 HTML 在打开时按浏览器首选语言显示播放提示。中文浏览器显示简体中文，其他浏览器显示英文。原作内容保持不变。

从源码开始时，先按[构建说明](构建与测试.md)准备 Rust、带 npm 的 Node.js 和本机链接工具。在项目根目录用 PowerShell 运行以下命令。

```powershell
.\build.ps1
.\bin\swf2html.exe -d out "examples\双轨实验室.swf"
```

用浏览器打开 `out\双轨实验室.html`。也可以直接打开下列已生成的页面。两个示例都没有音轨。

| 示例 | 可以试试 |
| --- | --- |
| [双轨实验室](../examples/双轨实验室.html) | 编辑中文，暂停一组动画，观察另一组和嵌套动画 |
| [月岬灯塔](../examples/月岬灯塔.html) | 点击灯光或按空格，观察计数。连续两次切换天色，确认月夜恢复 |

## 兼容范围

支持矢量图形、遮罩、变形、位图、字体、文本、嵌套时间轴、MP3 音频，以及部分 ActionScript 1、2、3 行为。复杂脚本、部分图形效果和依赖外部服务的交互可能无法还原。转换后请检查片头、按钮、声音和重播。

### 浏览器对 Gzip 解压的支持

下表列出各桌面浏览器首次支持 `DecompressionStream("gzip")` 的稳定版本及其发布日期。数据来自 MDN 的[接口兼容性记录](https://github.com/mdn/browser-compat-data/blob/main/api/DecompressionStream.json)和[浏览器发布记录](https://github.com/mdn/browser-compat-data/tree/main/browsers)。

| 浏览器 | 最低支持版本 | 发布日期 |
| --- | --- | --- |
| Chrome | 80 | 2020-02-04 |
| Microsoft Edge | 80 | 2020-02-07 |
| Safari | 16.4 | 2023-03-27 |
| Firefox | 113 | 2023-05-09 |

## 文档

- [使用手册](使用手册.md)涵盖命令行参数、批量处理、文件保护和播放问题。
- [技术设计](技术设计.md)说明文件解析、场景编译、脚本执行和音画同步。
- [构建与测试](构建与测试.md)介绍开发环境、默认测试和可选的浏览器及 Adobe 对照测试。
- [更新记录](CHANGELOG.md)列出版本变化。[第三方依赖声明](THIRD_PARTY_NOTICES.md)列出依赖及许可证。
