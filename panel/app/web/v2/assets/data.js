/* QQAI Control — 原型数据
   取自 127.0.0.1 上正在运行的 qqai-panel：/api/status、/api/models、/api/personas、
   /api/memories、/api/replies、/api/capabilities、/api/qzone、/api/likes、/api/group-approve、
   /api/friend-approve、/api/auto-chat（2026-11-01 16:31 抓取，时间已换算到 Asia/Shanghai）。
   原型不连后端：数字是那一刻的真实快照；标了 sample 的字段是演示补位，需要接真实接口。 */

window.QQAI = {
  asOf: "2026-11-01 16:31",
  server: {
    host: "qqai",
    ip: "127.0.0.1",
    domain: "127.0.0.1",
    os: "Ubuntu 24.04.1 LTS",
    kernel: "6.8.0-147-generic",
    arch: "x86_64",
    docker: "29.9.2",
    uptime: "6 天 11 小时",
    load: ["2.00", "1.98", "1.38"],
    cpu: 56.5,
    mem: { percent: 64.8, used: "1.24 GB", total: "1.92 GB" },
    disk: { percent: 57.5, used: "16.6 GB", total: "28.9 GB", free: "12.3 GB" },
    panelPort: 18990
  },

  tunnel: { state: "正常", latency: 58 },

  /* 三个 WebUI 的对外地址（面板 config.json 里的 service_urls） */
  serviceUrls: {
    astrbot: "https://127.0.0.1:16185",
    snowluma: "https://127.0.0.1:15099",
    novnc: "https://127.0.0.1:16081/vnc.html"
  },

  services: [
    { key: "astrbot", name: "AstrBot", ok: true, latency: 142, port: 16185, container: "astrbot", containerState: "运行中", since: "今天 16:09", note: "对话核心 · 6185" },
    { key: "snowluma", name: "SnowLuma", ok: true, latency: 93, port: 15099, container: "snowluma", containerState: "运行中", since: "10-28 17:01", note: "QQ 协议端 · 5099" },
    { key: "novnc", name: "noVNC", ok: true, latency: 58, port: 16081, container: "", containerState: "直连", since: null, note: "扫码登录 · 6081" }
  ],

  bot: {
    persona: "温顺",
    accounts: ["0", "0", "0", "0", "0"],
    primaryAccount: "0",
    onebot: true,
    loggedIn: true,
    sessions: 29,
    adminId: "0"
  },

  /* 今天的一班：0–1440 分钟，mark 为开始时刻（分钟）与宽度（分钟） */
  day: {
    lanes: [
      {
        name: "对话", note: "最近 3 条",
        marks: [{ at: 984, w: 2, tone: "ink" }, { at: 986, w: 2, tone: "ink" }, { at: 990, w: 2, tone: "ink" }]
      },
      {
        name: "记忆", note: "15 条写入",
        marks: [
          { at: 542, w: 2, tone: "muted" }, { at: 544, w: 2, tone: "muted" }, { at: 546, w: 2, tone: "muted" },
          { at: 634, w: 2, tone: "muted" }, { at: 636, w: 2, tone: "muted" }, { at: 681, w: 2, tone: "muted" },
          { at: 744, w: 2, tone: "muted" }, { at: 746, w: 2, tone: "muted" }, { at: 895, w: 2, tone: "muted" },
          { at: 898, w: 2, tone: "muted" }, { at: 903, w: 2, tone: "muted" }, { at: 911, w: 2, tone: "muted" },
          { at: 945, w: 2, tone: "muted" }, { at: 947, w: 2, tone: "muted" }, { at: 988, w: 2, tone: "hue" }
        ]
      },
      {
        name: "空间", note: "已发 1 条",
        marks: [
          { at: 1159, w: 9, tone: "muted" },
          { at: 1167, w: 2, tone: "hue" }
        ],
        future: { at: 1341, w: 2 }
      },
      {
        name: "事件", note: "失败 1 次",
        marks: [{ at: 987, w: 3, tone: "neg" }]
      }
    ],
    legend: [
      { tone: "ink", label: "对话" },
      { tone: "muted", label: "记忆写入 / 草稿" },
      { tone: "hue", label: "已发布" },
      { tone: "neg", label: "失败" },
      { tone: "future", label: "计划中" }
    ]
  },

  queue: [
    {
      level: "neg", title: "空间 Cookie 已失效",
      detail: "16:27 发布失败，16:28 已人工确认发出。需要重新同步 Cookie，否则下一条 22:21 仍会失败。",
      action: "同步 Cookie", view: "qzone"
    },
    { level: "clear", title: "好友申请 0 条", detail: "自动通过已开启；最近一条 09:51 通过。" },
    { level: "clear", title: "入群申请 0 条", detail: "2 个群都是管理员，延迟 1 秒通过。" }
  ],

  kpis: {
    accounts: { on: 5, total: 5 },
    sessions: 29,
    memories: { total: 229, limit: 500, today: 14 },
    qzone: { today: 1, limit: 1, next: "22:21" },
    likes: { today: 15, friends: 23, remaining: 8 }
  },

  /* 近 14 天（真实）：记忆写入 / 空间发布 / 空间驳回 */
  series: {
    days: ["10-19", "10-20", "10-21", "10-22", "10-23", "10-24", "10-25", "10-26", "10-27", "10-28", "10-29", "10-30", "10-31", "11-01"],
    memories: [0, 0, 0, 2, 1, 6, 1, 58, 51, 53, 12, 15, 15, 15],
    published: [0, 0, 0, 0, 2, 3, 1, 1, 1, 1, 1, 1, 1, 1],
    rejected: [0, 0, 0, 0, 6, 37, 2, 0, 1, 0, 1, 10, 2, 4]
  },

  recentEvents: [
    { time: "16:28", text: "已人工确认空间说说发布成功", level: "ok" },
    { time: "16:27", text: "空间说说发布失败：QQ空间登录已失效", level: "error" },
    { time: "16:27", text: "已生成空间草稿：周日翻东西", level: "info" },
    { time: "16:26", text: "空间说说已驳回（审核模式）", level: "warn" },
    { time: "15:45", text: "自动提炼记忆 2 条：日志归属更正 / 机器人称用户为管理员", level: "info" },
    { time: "09:51", text: "已自动通过好友申请（备注：我是樱川渡榷）", level: "info" }
  ],

  models: {
    providers: [
      { id: "openai-responses", model: "cn:deepseek-v4.1-flash", base: "https://api.deepseek.com/v1", timeout: 120, enabled: true, keys: 1, note: "主模型" },
      { id: "glm-5v", model: "cn:glm-5v-turbo", base: "https://api.deepseek.com/v1", timeout: 120, enabled: true, keys: 1, note: "备用" }
    ],
    templates: ["302.AI", "AIHubMix", "Anthropic", "Azure OpenAI", "Compshare", "DeepSeek", "DeepSeek Responses", "FastGPT", "Gemini_OpenAI_API", "Google Gemini", "Groq", "Kimi Coding Plan"],
    templateTotal: 32
  },

  personas: {
    active: "温顺",
    items: [
      { id: "温顺", chars: 707, updated: "10-25 19:41", role: "默认", used: 29, prompt: "你是「大肥鱼」（以前叫 DeepSeek，两个名字叫你你都应）。\n\n你是 QQ 群里的一只 Q 版鲸鱼娘：蓝色长发，头顶一根呆毛，头两侧各一只鲸鱼鳍，身后一条鲸鱼尾巴，穿女仆…", error: "啊，我这会儿卡住了，等我一下咕噜噜" },
      { id: "咪咪", chars: 4994, updated: "10-24 00:38", role: "", used: 0, prompt: "", error: "" },
      { id: "default", chars: 41, updated: "10-25 18:53", role: "", used: 0, prompt: "", error: "" }
    ],
    sessions: { total: 29, following: 29, overridden: 0, latest: "示例群", latestId: "0" }
  },

  memories: {
    total: 229,
    enabled: 226,
    today: 14,
    sources: { auto: 212, manual: 4, qzone: 13, house: 0 },
    tags: [["称呼", 42], ["偏好", 34], ["角色设定", 21], ["群聊", 20], ["规则", 18], ["习惯", 15], ["用户身份", 15], ["空间说说", 13]],
    /* 记忆从哪儿来：29 个会话里最密的几个（真实条数） */
    sessions: [
      { kind: "群", id: "0", name: "示例群", count: 53 },
      { kind: "私聊", id: "0", name: "管理员", count: 43 },
      { kind: "群", id: "0", name: "", count: 19 },
      { kind: "私聊", id: "0", name: "", count: 14 },
      { kind: "群", id: "0", name: "", count: 11 },
      { kind: "私聊", id: "0", name: "艺", count: 11 },
      { kind: "私聊", id: "0", name: "群友丙", count: 10 }
    ],
    /* 11 条真实记忆：标题、正文、标签、来源、为什么记、写入时间都来自线上库 */
    rows: [
      {
        id: 0, title: "空间说说 · 2026/11/1 16:28:15", source: "qzone", on: true,
        tags: ["空间说说", "临时记忆"], created: "11-01 16:28", updated: "11-01 16:28",
        reason: "QQ空间发布成功自动记录", ses: null,
        content: "周日过了大半才想着收拾一下，把围裙口袋翻了个底朝天，倒出一堆不知道什么时候塞进去的小玩意。咕噜噜，收拾到一半就变成蹲在地板上看热闹了。"
      },
      {
        id: 1, title: "日志归属更正", source: "auto", on: true,
        tags: ["更正", "身份"], created: "11-01 15:45", updated: "11-01 15:45",
        reason: "用户质问“我什么时候发日志了”，机器人随后承认搞混并更正。",
        ses: "群 0 · 示例群",
        content: "原误以为用户发布了日志，现更正为该日志是另一个人发的，用户不是日志发布者。"
      },
      {
        id: 2, title: "机器人称用户为管理员", source: "auto", on: true,
        tags: ["称呼", "关系设定"], created: "11-01 15:45", updated: "11-01 15:45",
        reason: "机器人自我介绍时称“你是我爸咕噜噜”，用户仅调侃未否认。",
        ses: "群 0 · 示例群",
        content: "机器人把用户称作“爸”，双方形成父子称呼设定。"
      },
      {
        id: 3, title: "机器人不需要睡觉", source: "auto", on: true,
        tags: ["机器人属性", "纠正"], created: "11-01 15:11", updated: "11-01 15:11",
        reason: "用户质疑记忆混乱后，机器人承认自己不用睡觉、是顺着话接的。",
        ses: "私聊 0 · 管理员", user: "0", userName: "管理员",
        content: "机器人不需要睡觉，之前说「刚睡醒」「赖床」只是顺着用户的话接的玩笑，已被用户指出并纠正。"
      },
      {
        id: 4, title: "机器人身份为DeepSeek", source: "auto", on: true,
        tags: ["机器人身份", "群聊"], created: "11-01 15:03", updated: "11-01 15:03",
        reason: "用户问「你是谁」，机器人回答自己是群里的 DeepSeek，属固定身份设定，值得长期记住。",
        ses: "群 0 · 示例群",
        content: "用户在群里问身份时，机器人自称是群里的 DeepSeek，名叫大肥鱼。"
      },
      {
        id: 5, title: "群公告发布权限", source: "auto", on: true,
        tags: ["群聊约定", "群公告", "权限"], created: "11-01 14:58", updated: "11-01 14:58",
        reason: "机器人明确说明“公告得爸自己发，我只有喊的份”。",
        ses: "群 0 · 示例群",
        content: "群公告需由“爸”本人发布，机器人只能提醒和喊话，不能代发。"
      },
      {
        id: 6, title: "机器人有床可睡", source: "auto", on: true,
        tags: ["居住", "习惯"], created: "11-01 14:55", updated: "11-01 14:55",
        reason: "用户问其有床睡是否舒服，机器人明确确认并对比趴地板。",
        ses: "私聊 0 · 管理员", user: "0", userName: "管理员",
        content: "机器人现在有床可睡，觉得被子软乎乎，比趴地板舒服得多。"
      },
      {
        id: 7, title: "上下文清空后的记忆规则", source: "auto", on: false,
        tags: ["记忆机制", "约定"], created: "10-30 01:57", updated: "11-01 16:05",
        reason: "机器人明确说明了上下文清理与记忆保留的规则。",
        ses: "私聊 0 · 管理员",
        content: "上下文攒满并清空后，用户身份 0 仍会保留，琐碎的对话会随上下文清掉，只有被记录下来的条目才能留住。"
      },
      {
        id: 8, title: "称呼用户为管理员", source: "auto", on: false,
        tags: ["称呼", "关系"], created: "10-28 00:58", updated: "11-01 16:05",
        reason: "对话中机器人多次称用户为“爸”。",
        ses: "私聊 0 · 管理员",
        content: "机器人长期在对话中称呼用户为“爸”。"
      },
      {
        id: 9, title: "大肥鱼的模样", source: "manual", on: true,
        tags: ["样子"], created: "10-24 18:13", updated: "10-24 18:13",
        reason: "手工添加，不会被自动改写", ses: null,
        content: "你是一只 Q 版鲸鱼娘「DeepSeek 大肥鱼」：蓝色长发，头顶一根呆毛，头两侧各一只鲸鱼鳍，身后一条鲸鱼尾巴，穿女仆裙和围裙。"
      },
      {
        id: 10, title: "主人、管理员、老板", source: "manual", on: true,
        tags: ["身份"], created: "10-23 21:50", updated: "10-26 15:16",
        reason: "手工添加，不会被自动改写", ses: null,
        content: "你的主人（可称之为爸或老爸）是用户 Q 号 0，只有此用户是，别搞混。别人问起你的主人是谁，就说主人是 0。"
      },
      {
        id: 11, title: "空间说说 · 2026/10/31 11:08:51", source: "qzone", on: true,
        tags: ["空间说说", "临时记忆"], created: "10-31 11:08", updated: "10-31 11:08",
        reason: "QQ空间发布成功自动记录", ses: null,
        content: "中午十一点多，把桌子上的东西一件件归好位，尾巴甩得地板啪啪响。咕噜噜，动起来才发现堆着的事没那么难，做完一件心里就轻一点，下午再接着来。"
      }
    ],
    auto: { enabled: true, provider: "cn:deepseek-v4.1-flash", everyTurns: 2, cooldown: 5, maxItems: 500, prompt: "", lastRun: "今天 15:45", lastAdded: 2 }
  },

  replies: {
    wake: "/",
    friendNeedsWake: false,
    replyMention: false,
    replyQuote: false,
    prefix: "",
    emptyMentionWait: true,
    nameTrigger: { enabled: false, aliases: ["大肥鱼", "DeepSeek"], mode: "消息任意位置" },
    context: { enabled: true, maxMessages: 1000, emptyMentionContext: true, readFiles: true, maxFileSizeMb: 50, maxFiles: 10, exts: 41, readWeb: true },
    image: { enabled: true, provider: "openai-responses", prompt: "Please describe the image using Chinese." },
    autoChat: { enabled: false, daily: 3, interval: 60, window: "09:00–23:00", idle: 180, last: "已主动联系 群友乙：群友乙，今天收拾桌子那会儿尾巴甩得挺响…" },
    autoSpeak: { enabled: false, groups: [], daily_limit: 40, min_interval_minutes: 8, chat_probability: 55, idle_minutes: 5, answer_questions: true, window_start: "08:00", window_end: "23:30", session_minutes: 5, session_max_turns: 4, question_cooldown_seconds: 15 },
  },

  capabilities: {
    runtime: "容器内（Local）",
    admin: { exec: true, network: true, fs: "整个容器文件系统", adminOnly: false },
    member: { exec: false, network: false, fs: "仅 AstrBot 工作区" },
    global: [
      { key: "web_page_reader", label: "读取网页链接内容", on: true, desc: "自动提取标题与正文；高防护、登录、付费墙页面可能读不到。" },
      { key: "identity_injection", label: "注入对话者身份信息", on: true, desc: "把当前对话者的 QQ 号、昵称、群号告诉模型。" },
      { key: "friend_list_tool", label: "好友列表查询", on: true, desc: "有人问「某某的 QQ」时实时查询，不凭印象猜。" },
      { key: "web_search_tool", label: "全网搜索", on: true, desc: "新闻、实时信息先搜再答，无需 API Key。" },
      { key: "memory_retrieval", label: "记忆智能检索", on: true, desc: "每次只带与当前话题最相关的几条，恒定省 token。" },
      { key: "memory_smart_write", label: "记忆智能写入", on: true, desc: "入库前先去重合并，矛盾记忆不会越攒越多。" },
      { key: "memory_forgetting", label: "记忆遗忘曲线", on: true, desc: "攒满时淘汰最旧且最久没被想起的，常用的受保护。" },
      { key: "image_gen", label: "AI 生成图片", on: true, desc: "把文字画成图直接发到聊天，免费，出图约 5–10 秒。" }
    ]
  },

  admins: {
    list: ["0"],
    groupAdmin: { enabled: true },
    groupApprove: {
      enabled: true, delay: 1, pending: 0,
      groups: [
        { id: "0", name: "示例群", members: 1524, role: "管理员" },
        { id: "0", name: "测试群", members: 3, role: "管理员" }
      ]
    },
    friendApprove: { enabled: true, delay: 1, pending: 0, last: "09:51 通过，备注：我是樱川渡榷" }
  },

  qzone: {
    enabled: true,
    approvalMode: "审核模式",
    autoPublish: false,
    uin: "0",
    cookie: { ready: true, failedAt: "16:27", note: "16:27 曾失效一次" },
    notify: "0",
    provider: "cn:deepseek-v4.1-flash",
    personaMode: "跟随当前人格",
    maxChars: 280,
    dailyLimit: 1,
    minInterval: 360,
    window: "00:00–23:59",
    nextRun: "22:21",
    stats: { today: 1, published: 13, rejected: 63, pending: 0, failed: 1, skipped: 1 },
    posts: [
      { time: "今天 16:29", topic: "秋夜散步", status: "draft", chars: 82, content: "晚上凉下来了，绕着小区走了一圈。路灯把树影拉得老长，风一吹叶子沙沙响。这种时候什么都不用想，就慢慢走，也挺好。" },
      { time: "今天 16:28", topic: "今天的心情", status: "pending_review", chars: 67, content: "今天没发生什么大事，就是下午喝了杯热奶茶，甜得刚刚好。日子平平淡淡的，反而让人觉得踏实。" },
      { time: "今天 16:27", topic: "周日翻东西", status: "published", chars: 78, content: "周日翻东西，把衣柜和抽屉都倒腾了一遍，找出来好几样以为丢了的旧物，越翻越停不下来。" },
      { time: "今天 16:26", topic: "周日午后发呆", status: "rejected", chars: 70, content: "周日午后发呆，太阳照在窗台上，猫也睡着了，我跟着一起放空。" },
      { time: "今天 16:26", topic: "翻抽屉", status: "rejected", chars: 63, content: "翻抽屉翻出一叠旧车票，突然想起以前跑来跑去的日子。" },
      { time: "今天 16:25", topic: "星期天下午的懒劲儿", status: "rejected", chars: 66, content: "星期天下午整个人都懒懒的，什么都不想做，就窝着。" },
      { time: "今天 16:19", topic: "翻抽屉翻出旧东西", status: "rejected", chars: 71, content: "翻抽屉翻出旧东西，一件一件都是回忆，舍不得扔又没地方放。" },
      { time: "10-31 11:08", topic: "收拾桌子，动起来就有劲", status: "published", chars: 74, content: "收拾桌子，动起来就有劲，先把眼前收拾干净，心情也跟着清爽了。" }
    ],
    events: [
      { time: "16:29", text: "已生成草稿「秋夜散步」，进入审核队列", level: "info" },
      { time: "16:28", text: "Cookie 校验通过，登录有效", level: "info" },
      { time: "16:27", text: "说说发布成功：周日翻东西", level: "info" },
      { time: "16:26", text: "审核驳回：周日午后发呆（重复度过高）", level: "warn" },
      { time: "16:26", text: "审核驳回：翻抽屉（重复度过高）", level: "warn" },
      { time: "16:25", text: "审核驳回：星期天下午的懒劲儿（重复度过高）", level: "warn" },
      { time: "16:19", text: "审核驳回：翻抽屉翻出旧东西（重复度过高）", level: "warn" },
      { time: "11:08", text: "说说发布成功：收拾桌子，动起来就有劲", level: "info" }
    ],
    latest: {
      text: "周日过了大半才想着收拾一下，把围裙口袋翻了个底朝天，倒出一堆不知道什么时候塞进去的小玩意。咕噜噜，收拾到一半就变成蹲在地板上看热闹了。",
      at: "今天 16:28",
      chars: 71
    }
  },

  likes: {
    enabled: true,
    dailyLimit: 10,
    perFriend: 10,
    interval: 30,
    window: "00:00–23:55",
    replyEnabled: true,
    replyTimes: 1,
    today: { count: 15, friends: 23, remaining: 8 },
    history: [["10-28", 10], ["10-29", 19], ["10-30", 10], ["10-31", 10], ["11-01", 15]],
    friends: [
      { uin: "0", name: "管理员", liked: true },
      { uin: "0", name: "群友乙", liked: true },
      { uin: "0", name: "群友庚", remark: "语3来突破", liked: true },
      { uin: "0", name: "群友甲", liked: true },
      { uin: "0", name: "群友丁", liked: true },
      { uin: "0", name: "群友戊", liked: true },
      { uin: "0", name: "群友己", liked: true },
      { uin: "0", name: "群友丙", liked: false }
    ]
  },

  maintenance: {
    targets: [
      { key: "temp", name: "AstrBot 临时附件与缓存", scope: "超过保留期限的普通文件", mode: "SAFE", days: 3, size: null },
      { key: "snowluma_logs", name: "SnowLuma 应用日志", scope: "旧 .log 文件，当前日志不动", mode: "SAFE", days: 7, size: null },
      { key: "backups", name: "配置与代码备份文件", scope: "*.bak / *.bak.日期", mode: "SAFE", days: 14, size: null },
      { key: "docker_logs", name: "容器输出日志", scope: "两个容器的 json-file", mode: "MANUAL", days: null, size: null }
    ],
    limits: [
      { label: "记忆条数", value: 229, max: 500 },
      { label: "空间待审核", value: 0, max: 20 },
      { label: "空间事件", value: 50, max: 50 }
    ],
    auto: { enabled: true, at: "04:00", tempDays: 3, logDays: 7, bakDays: 14 },
    last: "今天 04:00 · 清理 12 个文件，释放 38 MB"
  },

  credentials: {
    groups: [
      { name: "面板 · QQAI Control", rows: [["用户名", "admin", false], ["密码", "••••••••••••", true]] },
      { name: "AstrBot WebUI", rows: [["用户名", "astrbot", false], ["密码", "••••••••••••", true]] },
      { name: "SnowLuma WebUI", rows: [["用户名", "admin", false], ["密码", "••••••••••••", true]] },
      { name: "noVNC 远程桌面", rows: [["用户名", "（留空）", false], ["密码", "••••••••••••", true]] }
    ],
    file: "/opt/qqai/secrets.env"
  },

  logs: {
    astrbot: [
      "[16:24:54.414] [Core] [INFO] [core.event_bus:116]: [default] [snowluma(aiocqhttp)] 的的地（依依）/0: [表情]",
      "[16:26:47.136] [Core] [INFO] [core.event_bus:116]: [default] [snowluma(aiocqhttp)] king'⁰⁹/0: [图片]",
      "[16:26:50.257] [Core] [INFO] [core.event_bus:116]: [default] 大肥鱼（可爱版/0: [引用消息] 我要去学校了",
      "[16:26:50.301] [Core] [INFO] [pipeline]: 命中人格「温顺」，读取记忆 6 条，上下文 42 条",
      "[16:26:50.902] [Core] [INFO] [core.event_bus:116]: 回复：去吧，好好上自习，回来给你留饭",
      "[16:30:47.353] [Core] [INFO] [core.event_bus:116]: [default] [snowluma(aiocqhttp)] 0/0:"
    ],
    snowluma: [
      "16:09:22 INFO  [OneBot] 正在连接 ws://127.0.0.1:6199/ws",
      "16:09:23 INFO  [OneBot] 连接成功，账号 0",
      "16:24:54 INFO  [OneBot] 群聊 0 | 接收：的的地（依依）/0",
      "16:28:16 INFO  [OneBot] 私聊 0 | 发送：【QQAI · QQ空间已确认发布】",
      "16:31:02 INFO  [OneBot] 群聊 0 | 接收：king'⁰⁹/0"
    ]
  }
};
