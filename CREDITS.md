# CREDITS · 剧本出处与许可

本仓库自 2026-12-05 起以 **GNU AGPL-3.0**（`AGPL-3.0-only`，见 [LICENSE](LICENSE)）发布。下列剧本从其他开源仓库导入，正文（角色本、线索、主持词、真相）**原文照搬，只做格式转换**；版权归原作者，按其仓库许可证（均为 AGPL-3.0）再分发。转换脚本：[`tools/import-open-scripts.py`](tools/import-open-scripts.py)，逐行比对脚本：[`tools/check-import.py`](tools/check-import.py)。

依照 AGPL 第 13 条，线上部署（https://jubensha-ai.wy165611.workers.dev）首页给出本仓库源码链接；修改后的部署也必须提供对应源码。

## ZisIsNotZis/murderMysteryGame

- 仓库：https://github.com/ZisIsNotZis/murderMysteryGame
- 作者：ZisIsNotZis（© 2026 ZisIsNotZis）
- 许可证：GNU AGPL-3.0（原仓库 `LICENSE`；README 写明“Text and code in this repository are released under AGPL-3.0”）
- 导入时的提交：`76e5a1263b31357ff8c1c06b97e56ce404a435c9`

| 本站 id | 剧本 | 原路径 | 导入内容 |
|---|---|---|---|
| `shouyan` | 《寿宴》 | [`archive/shouyan-v1/`](https://github.com/ZisIsNotZis/murderMysteryGame/tree/main/archive/shouyan-v1) | `script/book-*.md` 六本角色本、`script/clue-cards.md` 32 张线索卡、`script/host-manual.md` 主持人手册、`spec.md`（含真相） |
| `proofseven` | 《第七次校样》 | [`proof-seven/`](https://github.com/ZisIsNotZis/murderMysteryGame/tree/main/proof-seven) | `characters/*.md` 六本角色本、`evidence.md`、`workbook.md`、`stations.md`、`recollection.md`、`endings.md`、`host-manual.md`、`player-guide.md`、`scene-board.md`、`opening.md`、`story-overview.md`、`design.md`、`prototype.md`、`README.md`；证据与散页里的 SVG 描摹图（`assets/*.svg`，原仓库作者绘制，随仓库 AGPL-3.0 发布） |

未导入：《寿宴》的 `.scratch/` 创作过程稿、`playthrough.md`、`idea.md`、`ying-yan.md`、`assets/logo.svg`；《第七次校样》的 `print/*.html` 打印排版（内容与上面的 Markdown 源稿相同）和 `reviews/` 审阅记录。

## Rookiecoder-jsjs/Murder-Mystery-Game

- 仓库：https://github.com/Rookiecoder-jsjs/Murder-Mystery-Game
- 作者：Rookiecoder-jsjs（包内署名“本项目原创剧本组”）
- 许可证：GNU AGPL-3.0-only（原仓库 `LICENSE` 与 `docs/licensing.md`；各内容包 `metadata.license` 写明“按仓库 LICENSE 授权”）
- 导入时的提交：`19b8000979bccdce5bfd0423596b4f6db8aefed5`
- 来源：`backend/app/content/stories/manifest.json` 列出的六个内置精选包（仓库 `AGENT.md` 说明该目录是“manifest 列出的原创内置数据包”）；**没有**使用 `backend/stories/` 下的生成稿/测试存档。

| 本站 id | 剧本 | 人数 | 原文件 |
|---|---|---|---|
| `rk-yuye` | 雨夜的最后一声钟 | 3 | `ad60c7e0-1f56-4fc3-bcaa-705910d03301.json` |
| `rk-bailu` | 白鹭旅馆的无字药瓶 | 5 | `ad60c7e0-1f56-4fc3-bcaa-705910d03302.json` |
| `rk-wugang` | 雾港双重提货单 | 7 | `ad60c7e0-1f56-4fc3-bcaa-705910d03303.json` |
| `rk-huafang` | 玻璃花房的空白铭牌 | 4 | `ad60c7e0-1f56-4fc3-bcaa-705910d03304.json` |
| `rk-chaoxi` | 潮汐之前的晚宴 | 6 | `ad60c7e0-1f56-4fc3-bcaa-705910d03305.json` |
| `rk-fanchang` | 终场之前的返场 | 8 | `ad60c7e0-1f56-4fc3-bcaa-705910d03306.json` |

未导入：各包的封面与角色画像（`backend/app/content/images/`，AI 生成图）。原仓库对配图的许可表述是“参照内容包元数据、未另行标注的随仓库许可发布”，为稳妥起见本站不使用这些图片。

## 本项目原创

`shenfu`（沈府夜宴）、`wusuo`（雾锁白鹭公馆）、`xueye`（雪夜山庄）为本仓库原创，随本仓库 AGPL-3.0 发布。
