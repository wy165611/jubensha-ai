# AI 剧本杀（jubensha-ai）

> 一个人也能开本：真人用手机打开邀请链接入座，空位由 AI 玩家补齐，AI 主持人（DM）带完整流程。内置 11 本：3 本原创 + 8 本开源剧本（含 150–180 分钟的长本《寿宴》和合作本《第七次校样》），3–8 人。

- 🎭 **与 AI 同桌**：每位 AI 玩家只读得到自己的剧本，会隐瞒、会说谎，也会被你私聊套话。
- 🧭 **完整流程**：选本 → 抽卡 → 每本自己的阶段（阅读、自我介绍、搜证、讨论、指认……时长各本不同）→ 复盘。
- ☁️ **零运维**：Cloudflare Workers + Durable Objects 实时同步；AI 默认用阿里云百炼（通义千问），未配置密钥或出错时自动回退到 Workers AI，游戏不会冷场。

**在线试玩：** https://jubensha-ai.wy165611.workers.dev

## 玩法

1. 打开网站，选一本剧本，设置真人人数（1 ～ 剧本人数），可开“快速模式”试玩，创建房间。
2. 把邀请链接或 5 位房间号发给朋友，大家输入昵称入座；房主点“开始游戏”（空着的真人座位会由 AI 补上）。
3. 每位真人点卡背抽身份卡，剩余身份卡交给 AI 玩家。之后按 DM 提示阅读剧本、发言、搜证、私聊，最后投票，DM 揭晓真相。
4. 公聊里 `@DM`（或以“主持人”“？”开头）可以向主持人提问规则。刷新或断网后重新打开链接，会自动回到原座位。

## 内置剧本

| 剧本 | 人数 | 类型 | 预计时长 | 出处 |
|---|---|---|---|---|
| 沈府夜宴 | 5 | 古风宅斗 | 约90分钟 | 本项目原创 |
| 雾锁白鹭公馆 | 6 | 民国公馆 | 约90分钟 | 本项目原创 |
| 雪夜山庄 | 7 | 现代校园 | 约90分钟 | 本项目原创 |
| 寿宴 | 6 | 本格推理 · 全员真话 | 150–180分钟 | ZisIsNotZis/murderMysteryGame（AGPL-3.0） |
| 第七次校样 | 6 | 合作还原 · 物证与情感 | 90–120分钟 | ZisIsNotZis/murderMysteryGame（AGPL-3.0） |
| 雨夜的最后一声钟 | 3 | 民国 · 入门 | 约25分钟 | Rookiecoder-jsjs/Murder-Mystery-Game（AGPL-3.0-only） |
| 玻璃花房的空白铭牌 | 4 | 原创本格推理 · 入门 | 约30分钟 | 同上 |
| 白鹭旅馆的无字药瓶 | 5 | 民国 · 标准 | 约40分钟 | 同上 |
| 潮汐之前的晚宴 | 6 | 原创本格推理 · 进阶 | 约45分钟 | 同上 |
| 雾港双重提货单 | 7 | 民国 · 进阶 | 约55分钟 | 同上 |
| 终场之前的返场 | 8 | 原创本格推理 · 挑战 | 约65分钟 | 同上 |

导入的 8 本正文原文照搬（角色本、线索、主持词、真相），只做格式转换；作者、原仓库与许可见 [CREDITS.md](CREDITS.md)，大厅每张剧本卡也标了出处。原创三本写明了推理链，搜证结束时未被搜到的线索由 DM 公开，保证可解；《寿宴》按原作规则，抽到的线索当众宣读、每轮留存的卡不公开。

## 架构

- **Cloudflare Worker**（`src/index.js`）：提供页面、`/api/scripts`、`/api/rooms`，并把 `/ws/:code` 转给房间。
- **Durable Object `Room`**（`src/room.js`）：一个房间一个 DO，WebSocket 实时同步；状态存 DO 存储，支持断线重连（`localStorage` 里的玩家 token）。
- **AI**（`src/llm.js`）：默认走**阿里云百炼**（DashScope）OpenAI 兼容 Chat Completions 接口：AI 玩家用 `qwen3.8-flash`，主持人（DM）回答用 `qwen3.7-plus`，均以 `enable_thinking: false` 关闭思考模式，求快、中文自然。每次调用有超时（玩家 15 秒 / DM 20 秒）并重试一次；若服务器没配置 `DASHSCOPE_API_KEY`，或百炼报错/超时，自动回退到 Workers AI 绑定（`@cf/qwen/qwen3.8-27b` → `@cf/zai-org/glm-4.7-flash`）。复盘内容是剧本里写好的文字，不调用模型。
- **大厅里的模型选择**：房主可在“AI 模型”里选择 阿里云百炼（默认）/ 魔搭 ModelScope / Workers AI，并可粘贴自己的百炼 API Key、模型 ID 和地域（北京/新加坡），只对本房间生效、覆盖服务器密钥。密钥只存在该房间的 Durable Object 里，不会下发给任何客户端，也不会写进日志。`/api/health` 的 `ai` 字段显示当前服务器生效的提供方和模型（不含任何密钥）。

### 配置阿里云百炼

密钥只放在 Worker Secret 里，**不要写进代码或 `wrangler.toml`**：

```bash
npx wrangler secret put DASHSCOPE_API_KEY     # 粘贴百炼 API Key（sk-…）
```

或在 Cloudflare 控制台：Workers & Pages → `jubensha-ai` → Settings → Variables and Secrets → Add → 类型选 Secret，名称 `DASHSCOPE_API_KEY`。设置后立即生效，无需重新部署；打开 `/api/health`，`ai.provider` 变为 `bailian` 即表示已启用。

可选环境变量（控制台里按 Text 类型添加；`wrangler.toml` 设了 `keep_vars = true`，部署不会清掉它们）：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `DASHSCOPE_BASE_URL` | `https://dashscope.aliyuncs.com/compatible-mode/v1` | 北京地域。API Key 与地域绑定：新加坡用 `https://dashscope-intl.aliyuncs.com/compatible-mode/v1`；也可用业务空间专属域名 `https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1` |
| `BAILIAN_PLAYER_MODEL` | `qwen3.8-flash` | AI 玩家模型 |
| `BAILIAN_DM_MODEL` | `qwen3.7-plus` | 主持人模型 |
| `BAILIAN_TTS_MODEL` | `qwen3-tts-flash` | 语音合成模型 |

### 语音（TTS）

AI 玩家和主持人的发言会被读出来（`src/tts.js`）。文字照常立即出现，语音随后按顺序排队播放，不重叠；正在朗读的那条消息会高亮、喇叭图标跳动。队列只在浏览器端，服务器的计时和 AI 发言不受影响，朗读时照样可以打字。

- **百炼（配置了 `DASHSCOPE_API_KEY` 时）**：`POST /api/tts {code, id}` 只接受该房间里真实出现过的 AI 玩家/主持人公开消息（真人发言、私下提示、系统消息一律拒绝），音色由服务器决定，所以它不是开放的 TTS 代理。服务器先去掉 Markdown，按句切成 ≤500 字的段（接口上限 600 字），每条消息最多读 2400 字，每个房间新合成上限 6 万字。结果按 `model+voice+text` 的 SHA-256 存进 Cache API，重播和其他房间的相同文字不再计费。模型是 `qwen3-tts-flash`（非实时 HTTP 接口，北京地域；`DASHSCOPE_BASE_URL` 指向新加坡时自动改用国际站）。
- **浏览器语音（没有密钥或百炼调用失败时）**：用 Web Speech API（`speechSynthesis`，zh-CN），每个角色有不同的音高和语速，按性别挑可用的中文音色。免费，但音质取决于系统（Edge 和 Safari 的中文音色较好）。
- **音色分配**：每本剧本按角色的性别、年龄确定性地分配一个普通话系统音色（同一本剧本在任何房间都一样），同桌不重复；主持人固定用 Neil（阿闻，新闻主播式的平稳声线）。剧本没写性别时，只根据公开身份里的字眼推断（如“侄女”），推不出时性别会随机分配。
- **前端**：顶栏 🔊 开关（默认开，记在 localStorage），⏭ 跳过当前一条（双击：清空队列），每条 AI/主持人消息旁的 🔈 可重播。浏览器的自动播放限制：第一次点击页面后才开始出声。
- `/api/health` 的 `tts.provider` 是 `bailian` 或 `browser`。
- 费用：qwen3-tts-flash 0.8 元/万字符，新用户 1 万字符 90 天免费（阿里云百炼定价页）。

- **AI 隐私**（`src/game.js` → `buildAIPrompt`）：每次 AI 发言都是一次独立调用，提示词只包含：公开背景与角色卡、**该角色自己**已解锁的剧本（长本整本放入）、自己的秘密/目标、自己搜到的线索与已公开线索、公聊记录、以及**与自己有关**的私聊。DM 提示词只含公开信息和 NPC 口径，不知道真相。真相、凶手、复盘材料只在服务端，复盘阶段才下发。`npm test` 逐句检查每个 AI 提示词、每个座位在每个阶段收到的客户端状态里，都没有其他角色的剧本、真相或他人的私有线索。
- **长提示词回退**：百炼长上下文模型直接吃整本角色本；提示词超过 14000 字而回退到 Workers AI 时，改发精简版（角色本按小节节选、旧线索截短），不会因上下文超限报错。
- **节奏控制**：AI 发言串行排队（一次只有一个 AI 在“输入中”），每条限 120 字；真人发言后最多 1～2 个 AI 回应（被点名者优先）；冷场一段时间才由最少发言的 AI 接话；每阶段每个 AI 发言有上限；DM 会点名长时间沉默的真人。
- **前端**：`src/static/`（无框架，打包进 Worker）。移动端优先，适配 iPhone 安全区；三种剧本各有主题配色；翻牌抽卡、卷轴剧本、线索卡、投票卡、复盘揭晓动画。字体 Noto Serif SC（fonts.loli.net 国内镜像，非阻塞加载，回退到系统宋体）。

## 剧本 JSON 格式（`src/scripts/*.json`）

新增剧本：放一个 JSON 文件到 `src/scripts/`，并在 `src/game.js` 顶部 import 进 `RAW` 列表。两种格式都支持，加载时由 `normalizeScript` 统一。

### schema 2（导入的长本用这个）

```jsonc
{
  "schema": 2, "id": "shouyan", "title": "寿宴", "players": 6,            // 3–8
  "theme": "民国家宅", "genre": "本格推理 · 全员真话", "duration": "150–180分钟", "durationMinutes": [150, 180],
  "mode": "whodunit",                    // 或 "coop"（合作本：没有玩家是凶手，结案不判输赢）
  "source": { "title": "…", "author": "…", "repo": "owner/repo", "url": "…", "license": "AGPL-3.0", "commit": "…" },
  "premise": "…", "intro": "公开背景（Markdown）", "victim": { "name": "…", "desc": "…" },
  "docs": [ { "title": "共享工作桌", "md": "…" } ],          // 公开材料，剧本页可展开
  "flow": [                                                  // 本剧本自己的阶段，按顺序推进
    { "id": "read", "label": "开场与阅读", "kind": "read", "minutes": 30, "fastSeconds": 60, "unlock": 1, "dm": ["主持词…"] },
    { "id": "intro", "label": "自我介绍", "kind": "intro", "minutes": 20, "turnSeconds": 180, "dm": ["…"] },
    { "id": "search2", "label": "第二轮搜证", "kind": "search", "minutes": 20, "round": 2, "searches": 2, "targeted": true, "dm": ["…"] },
    { "id": "vote", "label": "指认", "kind": "vote", "minutes": 15, "privateDm": { "shuning": "只发给该角色的主持人私话" } }
  ],                                                         // kind: read | intro | discuss | search | vote
  "search": { "autoPublic": true, "releaseLeftover": false },// 抽到即公开；轮末未抽到的是否由 DM 公开
  "locations": [ { "id": "dongxiang", "name": "东厢" } ],
  "rounds": [ { "round": 1, "clues": [ { "id": "sy01", "location": "dongxiang", "title": "廊下小几", "text": "卡面原文",
      "note": "主持人台账注记（只在服务端）", "requires": null, "about": [], "incriminates": [] } ] } ],
  "publicClues": [ { "id": "p01", "location": "evidence", "title": "P01 人与屋", "text": "Markdown", "md": true, "images": [ { "alt": "…", "file": "b17.svg", "svg": "<svg…>" } ] } ],
  "characters": [ { "id": "zonghan", "name": "沈宗翰", "gender": "男", "age": 33, "card": "公开身份", "isMurderer": true,
      "book": [ { "title": "角色本", "md": "整本角色本 Markdown", "unlock": 1 } ], "objectives": [], "revealSecret": "复盘时展示" } ],
  "dmBrief": "AI 主持人可用的公开材料 / NPC 口径（不得含真相）",
  "aiRules": [ "本剧本对 AI 玩家的额外规则" ],
  "vote": { "title": "三问写票", "candidateLabel": "谁是凶手？", "candidates": null,   // null = 全体角色；合作本可列 NPC
            "questions": [ { "id": "when", "q": "死亡在何时？", "type": "text" }, { "id": "x", "q": "…", "type": "choice", "options": ["…"] } ] },
  "murderer": "zonghan", "murdererCard": null,               // 凶手是 NPC 时给出公开卡面
  "truth": "…", "solution": { "reasoning": "…" }, "review": [ "…" ],
  "answers": { "when": "参考答案（复盘时显示）" },
  "revealDocs": [ { "title": "主持人手册（全文）", "md": "…" } ],   // 复盘后才按需下发
  "spoilerMarkers": [ "测试用：任何非复盘内容都不许出现的句子" ]
}
```

导入脚本 `tools/import-open-scripts.py <ZisIsNotZis 仓库> <Rookiecoder 仓库>` 重新生成 8 个 JSON；`tools/check-import.py` 逐行核对没有漏掉原文。

### schema 1（原创三本）

```jsonc
{
  "id": "shenfu",                  // 唯一 id
  "title": "沈府夜宴",
  "players": 5,                    // 角色数 = 座位数
  "theme": "古风宅斗",              // 题材标签（仅展示）；前端配色按剧本 id 选择：shenfu/wusuo/xueye 各有主题，其他 id 用默认
  "premise": "一句话简介",
  "duration": "约90分钟",
  "intro": "公开背景（所有人可见）",
  "victim": { "name": "…", "desc": "…" },
  "dm": {                          // DM 各阶段台词
    "opening": "…", "intro": "…", "discuss1": "…", "search1": "…",
    "act2": "…", "search2": "…", "discuss2": "…", "vote": "…"
  },
  "acts": [ { "title": "第一幕：…", "dm": "DM 旁白" }, { "title": "第二幕：…", "dm": "…" } ],
  "locations": [ { "id": "study", "name": "书房" } ],
  "characters": [
    {
      "id": "zhoushen", "name": "周慎", "gender": "男", "age": 40,
      "card": "身份卡上的公开简介",
      "isMurderer": true,
      "acts": [ { "title": "第一幕", "text": "仅本角色可见" }, { "title": "第二幕", "text": "…" } ],
      "timeline": "案发当夜时间线（第二幕起对本人可见）",
      "secret": "本角色的秘密",
      "hide": "需要隐瞒的内容（AI 会照此说谎/回避）",
      "objectives": ["目标1", "目标2"]
    }
  ],
  "rounds": [                      // 搜证轮次，round 1 对应第一轮搜证，round 2 对应第二轮
    { "round": 1, "clues": [
      { "id": "s1", "location": "study", "title": "仵作初验", "text": "线索正文",
        "about": ["zhoushen"],          // 线索涉及的角色（AI 被涉及时更可能回应）
        "incriminates": ["zhoushen"] }  // 对谁不利（AI 搜到对自己不利的线索不会主动公开）
    ] }
  ],
  "murderer": "zhoushen",
  "truth": "一段话真相",
  "solution": { "keyClues": ["s1", "s3"], "reasoning": "推理链" },
  "review": ["复盘段落1", "复盘段落2"]
}
```

schema 1 的流程固定为：第一幕 → 自我介绍 → 公聊 → 第一轮搜证 → 第二幕 → 第二轮搜证 → 终局讨论 → 投票指认。每轮每人搜证次数 = ⌈本轮线索数 / 人数⌉（schema 2 可用 `searches` 指定）。

## 开发与部署

```bash
npm install
npm test                      # 防剧透（AI/主持人提示词、客户端状态逐句比对）+ 11 本全流程模拟 + 百炼/回退/密钥不泄露
npx wrangler dev              # 本地（Workers AI 绑定需登录 Cloudflare）
npx wrangler deploy           # 部署
# 可选：测试用调试密钥（开启 /api/aitest 与 /api/rooms/:code/debug）
# /api/aitest?key=…&provider=bailian[&role=dm] 返回实际作答的提供方和模型
npx wrangler secret put DEBUG_KEY
node test/e2e.mjs https://你的域名 shenfu 2 [DEBUG_KEY]   # 2 个真人客户端走完整流程
```

静态文件以文本模块打包进 Worker（`wrangler.toml` 的 `[[rules]]`），没有使用 Workers Assets。

## 已知限制

- Workers AI 免费额度每天 10,000 Neurons，一局约消耗几百次 AI 调用以内；这只影响回退路径；配置百炼密钥后主要走百炼（按量计费，见百炼控制台）。
- AI 发言延迟约 2～8 秒；AI 是串行发言，人多时回应会排队。
- 游戏开始后不能再加入新的真人（重连原座位可以）。
- AI 偶尔会说出剧本里没有的细节或推理失误，这是大模型的特性。
- 导入的 Rookiecoder 六案原作就是 25–65 分钟的短本；长篇体验以《寿宴》《第七次校样》为主。

## 许可

本仓库以 [GNU AGPL-3.0](LICENSE)（`AGPL-3.0-only`）发布。导入剧本的版权归原作者，出处与许可见 [CREDITS.md](CREDITS.md)。按 AGPL 第 13 条，线上部署的首页给出了源码链接；如果你部署修改版，也需要向用户提供对应源码。开发记录见 [NOTES.md](NOTES.md)。
