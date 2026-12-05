# AI 剧本杀（jubensha-ai）

> 一个人也能开本：真人用手机打开邀请链接入座，空位由 AI 玩家补齐，AI 主持人（DM）带完整流程，三本原创剧本开箱即玩。

- 🎭 **与 AI 同桌**：每位 AI 玩家只读得到自己的剧本，会隐瞒、会说谎，也会被你私聊套话。
- 🧭 **完整流程**：选本 → 抽卡 → 第一幕 → 自我介绍 → 公聊/私聊 → 第一轮搜证 → 第二幕 → 第二轮搜证 → 终局讨论 → 投票指认 → 复盘。
- ☁️ **零运维**：Cloudflare Workers + Durable Objects 实时同步；AI 默认用阿里云百炼（通义千问），未配置密钥或出错时自动回退到 Workers AI，游戏不会冷场。

**在线试玩：** https://jubensha-ai.wy165611.workers.dev

## 玩法

1. 打开网站，选一本剧本，设置真人人数（1 ～ 剧本人数），可开“快速模式”试玩，创建房间。
2. 把邀请链接或 5 位房间号发给朋友，大家输入昵称入座；房主点“开始游戏”（空着的真人座位会由 AI 补上）。
3. 每位真人点卡背抽身份卡，剩余身份卡交给 AI 玩家。之后按 DM 提示阅读剧本、发言、搜证、私聊，最后投票，DM 揭晓真相。
4. 公聊里 `@DM`（或以“主持人”“？”开头）可以向主持人提问规则。刷新或断网后重新打开链接，会自动回到原座位。

## 内置剧本

| 剧本 | 人数 | 题材 | 一句话 |
|---|---|---|---|
| 沈府夜宴 | 5 | 古风宅斗 | 盐商沈万钧六十寿宴当夜被毒死在书房。 |
| 雾锁白鹭公馆 | 6 | 民国公馆 | 商会会长在舞会之夜“自缢”于反锁书房，实为他杀。 |
| 雪夜山庄 | 7 | 现代校园 | 摄影社毕业旅行，断电的雪夜社长倒在地下室楼梯下。 |

三本均为原创，每本都写明了推理链（`solution.reasoning`），且搜证结束时未被搜到的线索会由 DM 公开，保证可解。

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

- **AI 隐私**（`src/game.js` → `buildAIPrompt`）：每次 AI 发言都是一次独立调用，提示词只包含：公开背景与角色卡、**该角色自己**已解锁的剧本、自己的秘密/目标、自己搜到的线索与已公开线索、公聊记录、以及**与自己有关**的私聊。DM 提示词只含公开信息，不知道真相。`npm test` 会逐句检查每个 AI 提示词里没有其他角色的剧本、秘密、真相或他人的私有线索。
- **节奏控制**：AI 发言串行排队（一次只有一个 AI 在“输入中”），每条限 120 字；真人发言后最多 1～2 个 AI 回应（被点名者优先）；冷场一段时间才由最少发言的 AI 接话；每阶段每个 AI 发言有上限；DM 会点名长时间沉默的真人。
- **前端**：`src/static/`（无框架，打包进 Worker）。移动端优先，适配 iPhone 安全区；三种剧本各有主题配色；翻牌抽卡、卷轴剧本、线索卡、投票卡、复盘揭晓动画。字体 Noto Serif SC（fonts.loli.net 国内镜像，非阻塞加载，回退到系统宋体）。

## 剧本 JSON 格式（`src/scripts/*.json`）

新增剧本：放一个 JSON 文件到 `src/scripts/`，并在 `src/game.js` 顶部 import 进 `SCRIPTS`。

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

每轮每人搜证次数 = ⌈本轮线索数 / 人数⌉。

## 开发与部署

```bash
npm install
npm test                      # AI 提示词隐私检查 + 百炼/回退/密钥不泄露检查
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
