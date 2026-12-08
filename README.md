<p align="center"><img src="docs/images/banner.jpg" alt="Upload Assistant" width="760"></p>

<h1 align="center">Upload Assistant</h1>

<p align="center">网易云音乐“补充缺失专辑”的上传助手，Tampermonkey 用户脚本</p>

<p align="center">
  <a href="https://github.com/UnavailableEternity/ncm-upload-assistant/releases/latest/download/Upload-Assistant.user.js"><b>安装最新版</b></a> ·
  <a href="CHANGELOG.md">更新记录</a> ·
  <a href="PRIVACY.md">隐私说明</a> ·
  <a href="https://github.com/UnavailableEternity/ncm-upload-assistant/issues">反馈问题</a>
</p>

---

在网易云上传一张专辑，要一首首填曲名，再去找发行信息、搜艺人 ID。Upload Assistant 直接在网易云自己的上传页上帮你做这些事：读音频标签填表，同时查几个资料库，按作品核对艺人，最后逐项检查一遍。**“提交审核”始终由你自己点。**

<p align="center">
  <img src="docs/images/panel-lookup-refresh.png" alt="资料查询" width="360">
  &nbsp;
  <img src="docs/images/panel-artists-refresh.png" alt="艺人核对" width="360">
</p>

## 功能

- 读音频标签填表。支持 MP3、FLAC、WAV、APE 和 M4A，专辑名、曲名、曲序、发行时间和艺人都从标签里读，没有标签就按文件名推断。类型、语种和曲风可以设默认值。
- 同时查 Discogs、MusicBrainz（含 Cover Art Archive 封面）、Bandcamp、Apple Music、Deezer 和 VocaDB / TouhouDB / UtaiteDB。同一张专辑在几个来源里的结果合成一张卡，各来源不一致的地方会标出来。高可信时自动填入空白项，填完可以撤销。某个来源出错时，可以只重查它。
- 查询时顺便搜网易云站内，看是不是已经有同名专辑，免得重复上传。
- 拿艺人在各资料库的作品和曲目去对网易云的歌手页，给出高、中、低三档可信度。只有高可信才自动绑定，拿不准的会列出候选和证据让你选。网易云上没有的艺人可以直接新建。
- 常用艺人按分组存进艺人库，可以导入导出 JSON。艺人库会记下艺人的 Discogs / MusicBrainz 编号，下次按编号直接认；只按名字对上的会在核对时再比作品，作品对不上就停下来让你选。
- 从各资料来源里挑最大的封面，尺寸不够时会提示。
- 提交前逐项检查必填项、封面尺寸、曲名里有没有扩展名、每首的艺人等，点一项就跳到页面上对应的位置。
- 网易云顶栏多了“＋ 上传专辑”，选一个文件夹就能开上传页。`Ctrl+K` 可以按艺人打开，艺人页上也有“直接上传专辑”。
- 在专辑页点“替换无损音源”，选好无损文件后，脚本按曲序、曲名和时长自动对应，逐首在“补充或修改歌曲资料”里选好“音频错误 → 音质太低”并上传。你核对完，点一次“提交审核（N 首）”。
- 艺人候选里都不对时，可以把这一条的公开信息（艺人名、专辑名、资料来源链接和候选）发到 Issues，或者复制下来发给作者。脚本不会自己发送任何东西。

## 安装

1. 安装 [Tampermonkey](https://www.tampermonkey.net/)，Chrome、Edge 和 Firefox 都可以。
2. 用 Chrome 或 Edge 的话，新版 Tampermonkey 还要在浏览器的扩展详情页打开“允许用户脚本”，脚本才会运行（见 Tampermonkey 官网 FAQ）。
3. 点 **[安装最新版](https://github.com/UnavailableEternity/ncm-upload-assistant/releases/latest/download/Upload-Assistant.user.js)**，在 Tampermonkey 弹出的页面里点“安装”。
4. 打开[网易云音乐网页版](https://music.163.com/)并登录。

脚本带有更新地址，Tampermonkey 会定期到 GitHub 检查新版本。有新版本时，面板顶部也会多一行提醒，点“更新”就能装，这个提醒可以在设置里关掉。想马上更新，在 Tampermonkey 管理面板里点“检查更新”。

## 使用

1. 点网易云顶栏的“＋ 上传专辑”，选一张专辑的文件夹。也可以在艺人页点“直接上传专辑”。
2. 网易云上传文件的同时，面板会读标签、查资料。在“资料”里确认版本，填入需要的字段。
3. 在“艺人”里点“开始核对”，看一下中、低可信的艺人，选好后应用到曲目。
4. “检查”全部通过后，自己点网易云页面上的“提交审核”。

Discogs 从 2026 年 12 月 1 日起要求登录才能用接口。到 Discogs 的“设置 → Developers”生成一个个人 token，填进面板的“设置”。token 只存在你自己的浏览器里。不填也能用，只是不查 Discogs。

批量替换无损在专辑页右侧“用户wiki”里的“替换无损音源”，按钮上会显示还有几首没有无损。选择文件或整个文件夹（FLAC、WAV、APE 或 M4A/ALAC，MP3 这类有损文件会被跳过），核对每首对应的文件，再点“上传”。等全部显示“已上传，待提交”，点“提交审核（N 首）”。第一次用，建议先只勾一首试试。

## 反馈

艺人匹配不对，就在艺人卡片里点“候选里都不对？反馈给作者”，看过内容后点“去 GitHub 提交”或“复制”。

其他问题请到 [Issues](https://github.com/UnavailableEternity/ncm-upload-assistant/issues) 用“问题反馈”模板提交。写上脚本版本，再附上浏览器控制台里以 `[NCM-ID3]` 开头的报错，会好查很多。

## 隐私和声明

脚本不向作者发送任何数据，也不做统计。查资料时，专辑名和艺人名会发给上面列出的资料库。检查更新时只向 GitHub 读一次最新版本号，什么也不带。设置、token、艺人库和缓存都只存在你的浏览器里，详见 [PRIVACY.md](PRIVACY.md)。

这是个人开发的非官方工具，与网易云音乐、Discogs、MusicBrainz、Bandcamp、Apple、Deezer 和 VocaDB 都没有关联，也没有得到它们的认可或赞助。使用时请遵守网易云音乐用户wiki的规则和各资料来源的使用条款。上传的内容和提交的修改由你自己负责。

## 开发

```bash
node tools/test-release.mjs                                   # 离线测试
UA_GITHUB_REPO=UnavailableEternity/ncm-upload-assistant node tools/build-release.mjs   # 生成 outputs/ 和 outputs/github/
```

源码在 `src/Upload-Assistant.application.js`，构建脚本把它和 jsmediatags 打包成一个用户脚本。发布用的是 `outputs/github/` 下的两个文件：`Upload-Assistant.user.js` 供安装和更新下载，`Upload-Assistant.meta.js` 只有头部，供 Tampermonkey 检查版本。

本地调试可以装 `outputs/Upload-Assistant-Dev-Loader.user.js`。它每次刷新都从 `http://127.0.0.1:8765/` 读取 `outputs/Upload-Assistant-dev.page.js`，用任意静态服务器在 8765 端口提供 `outputs/` 就行。

## 许可

[MIT](LICENSE) © Eternity。打包进来的 [jsmediatags](https://github.com/aadsm/jsmediatags) 使用 BSD-3-Clause 许可，许可文本在 `tools/jsmediatags-3.9.7-LICENSE.md`，生成的脚本开头也附了一份。
