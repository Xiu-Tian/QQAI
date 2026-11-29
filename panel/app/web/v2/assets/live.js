/* QQAI Control — 实时数据层
   把面板自己的 /api/* 读成 assets/data.js 里那套结构（window.QQAI），视图模板不用改。
   任何一路接口失败都不影响其他块：失败的块保留上一份数据，右上角会标「数据 旧」。 */
(function () {
  const TZ = "Asia/Shanghai";
  const get = async (url) => {
    const r = await fetch(url, { cache: "no-store" });
    if (!r.ok) throw new Error(url + " → HTTP " + r.status);
    return r.json();
  };
  const settled = (p) => p.then((v) => ({ ok: true, v })).catch((e) => ({ ok: false, e }));

  /* 时间：有 Z 或时区的按 UTC 转上海；没有的当本地时间直接用 */
  function toLocal(s) {
    if (!s) return null;
    const iso = String(s);
    if (/[Zz]$/.test(iso) || /[+-]\d{2}:\d{2}$/.test(iso)) {
      const d = new Date(iso);
      if (isNaN(d)) return null;
      return d;
    }
    const d = new Date(iso.includes("T") ? iso : iso.replace(" ", "T"));
    return isNaN(d) ? null : d;
  }
  const pad = (n) => String(n).padStart(2, "0");
  function clock(s) {
    const d = toLocal(s);
    if (!d) return "—";
    const parts = new Intl.DateTimeFormat("zh-CN", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
    return parts;
  }
  function stamp(s, { withDay = true } = {}) {
    const d = toLocal(s);
    if (!d) return "—";
    const f = new Intl.DateTimeFormat("zh-CN", {
      timeZone: TZ, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false
    }).formatToParts(d).reduce((a, p) => (a[p.type] = p.value, a), {});
    return withDay ? `${f.month}-${f.day} ${f.hour}:${f.minute}` : `${f.hour}:${f.minute}`;
  }
  const dayKey = (s) => {
    const d = toLocal(s);
    if (!d) return "";
    const f = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
    return f; // YYYY-MM-DD
  };
  const minutesOfDay = (s) => {
    const c = clock(s);
    if (!/^\d{2}:\d{2}$/.test(c)) return null;
    const [h, m] = c.split(":").map(Number);
    return h * 60 + m;
  };
  const gb = (b) => (b / 1024 ** 3).toFixed(1) + " GB";
  const nf = (n) => new Intl.NumberFormat("zh-CN").format(n);

  function humanUptime(sec) {
    const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600);
    return d > 0 ? `${d} 天 ${h} 小时` : `${h} 小时`;
  }

  /* 近 14 天：按天分桶 */
  function series(days, pick) {
    const out = { days: [], values: [] };
    const now = new Date();
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(now.getTime() - i * 86400000);
      const key = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
      out.days.push(key.slice(5));
      out.values.push(pick(key));
    }
    return out;
  }

  window.QQAILIVE = {
    lastError: "",
    async load() {
      const D = window.QQAI;
      /* 首次加载要十几秒，这期间页面显示的是 data.js 的演示数字。
         先挂「读取中」，避免把 212 条假记忆当成真的。 */
      try {
        let b0 = document.getElementById("qqai-offline-banner");
        if (!b0) {
          b0 = document.createElement("div");
          b0.id = "qqai-offline-banner";
          b0.dataset.mode = "loading";
          b0.textContent = "正在读取数据，下面是演示内容，数字先别当真…";
          b0.style.cssText = "position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:9999;background:#33415a;color:#dbe7ff;padding:8px 16px;border-radius:8px;font:13px/1.5 system-ui;box-shadow:0 4px 16px rgba(0,0,0,.35)";
          document.body.appendChild(b0);
        }
      } catch (e) {}
      const URLS = {
        status: "/api/status",
        models: "/api/models",
        personas: "/api/personas",
        memories: "/api/memories",
        replies: "/api/replies",
        autoChat: "/api/auto-chat",
        caps: "/api/capabilities",
        admins: "/api/admins",
        groupAdmin: "/api/group-admin",
        groups: "/api/group-approve",
        friends: "/api/friend-approve",
        qzone: "/api/qzone",
        likes: "/api/likes",
        maint: "/api/maintenance",
        limits: "/api/maintenance/data-limits",
        creds: "/api/credentials"
      };
      const jobs = {};
      Object.entries(URLS).forEach(([k, u]) => { jobs[k] = settled(get(u)); });
      const keys = Object.keys(jobs);
      const res = {};
      const done = await Promise.all(keys.map((k) => jobs[k]));
      keys.forEach((k, i) => { res[k] = done[i]; });
      // 一次齐发容易把面板挤掉几条：失败的挨个再要一次
      const retryKeys = keys.filter((k) => !res[k].ok);
      for (const k of retryKeys) {
        await new Promise((r) => setTimeout(r, 250));
        res[k] = await settled(get(URLS[k]));
      }
      const failed = keys.filter((k) => !res[k].ok);
      this.lastError = failed.length ? "接口失败：" + failed.join(" / ") : "";
      /* 20261125: 全挂时页面会静悄悄退回 data.js 的演示数据（212 条记忆那种假数字），
         看着像真的。这里至少挂一条横幅说明。 */
      try {
        const allDown = failed.length === keys.length;
        let banner = document.getElementById("qqai-offline-banner");
        if (allDown) {
          if (!banner) {
            banner = document.createElement("div");
            banner.id = "qqai-offline-banner";
            document.body.appendChild(banner);
          }
          banner.textContent = "后端接口没连上，现在显示的是演示数据，数字不能当真。刷新页面试试。";
          banner.style.cssText = "position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:9999;background:#7a2c2c;color:#fff;padding:8px 16px;border-radius:8px;font:13px/1.5 system-ui;box-shadow:0 4px 16px rgba(0,0,0,.35)";
        } else if (banner) {
          banner.remove();
        }
      } catch (e) {}

      const R = (k) => (res[k].ok ? res[k].v : null);
      D.asOf = new Intl.DateTimeFormat("zh-CN", {
        timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false
      }).format(new Date()).replace(/\//g, "-");

      /* ---- 服务器 / 服务 ---- */
      const st = R("status");
      if (st) {
        const r = st.remote || {};
        const mem = r.memory || {}, disk = r.disk || {};
        D.server = {
          ...D.server,
          host: r.hostname || D.server.host,
          os: r.os || D.server.os,
          kernel: r.kernel || D.server.kernel,
          arch: r.arch || D.server.arch,
          docker: r.docker_version || D.server.docker,
          uptime: humanUptime(r.uptime_seconds || 0),
          load: (r.load || []).slice(0, 3),
          cpu: r.cpu_percent != null ? Math.round(r.cpu_percent * 10) / 10 : D.server.cpu,
          mem: { percent: mem.percent != null ? Math.round(mem.percent * 10) / 10 : D.server.mem.percent, used: gb(mem.used || 0), total: gb(mem.total || 0) },
          disk: { percent: disk.percent != null ? Math.round(disk.percent * 10) / 10 : D.server.disk.percent, used: gb(disk.used || 0), total: gb(disk.total || 0), free: gb(disk.free || 0) }
        };
        const local = st.local || {};
        const cont = r.containers || {};
        const mk = (key, name, port, remote, note) => {
          const l = local[key] || {};
          const c = cont[key] || {};
          return {
            key, name, ok: !!l.reachable, latency: l.latency_ms != null ? l.latency_ms : 0,
            port, container: c.name || key, containerState: c.running ? "运行中" : (c.status || "未知"),
            since: c.started_at ? (dayKey(c.started_at) === dayKey(new Date().toISOString()) ? "今天 " + clock(c.started_at) : stamp(c.started_at)) : "—", note
          };
        };
        D.services = [
          mk("astrbot", "AstrBot", 16185, 6185, "对话核心 · 6185"),
          mk("snowluma", "SnowLuma", 15099, 5099, "QQ 协议端 · 5099"),
          mk("novnc", "noVNC", 16081, 6081, "扫码登录 · 6081")
        ];
        D.services[2].container = ""; D.services[2].containerState = "直连"; D.services[2].since = null;
        D.tunnel = { state: local.astrbot && local.astrbot.reachable ? "正常" : "异常", latency: local.novnc ? local.novnc.latency_ms : 0 };
        const b = r.bot || {};
        D.bot = {
          ...D.bot,
          accounts: b.qq_accounts || [],
          primaryAccount: (b.qq_accounts || [])[0] || "—",
          onebot: !!b.onebot_connected,
          loggedIn: !!b.qq_logged_in
        };
      }

      /* ---- 人格 ---- */
      const pe = R("personas");
      if (pe) {
        const rt = pe.runtime || {};
        D.personas.active = rt.default_persona_id || D.personas.active;
        D.personas.items = (pe.personas || []).map((p) => ({
          id: p.persona_id,
          chars: (p.system_prompt || "").length,
          updated: stamp(p.updated_at || p.created_at),
          role: p.persona_id === D.personas.active ? "默认" : "",
          used: p.persona_id === D.personas.active ? (rt.following_default_count || 0) : 0,
          prompt: p.system_prompt || "",
          error: p.custom_error_message || "",
          beginDialogs: JSON.stringify(p.begin_dialogs || []),
          sort: Number(p.sort_order ?? p.sort ?? 0) || 0
        }));
        D.personas.sessions = {
          total: rt.session_count || 0,
          following: rt.following_default_count || 0,
          overridden: rt.overridden_count || 0,
          latest: (rt.latest_session && rt.latest_session.display_name) || "—",
          latestId: (rt.latest_session && String(rt.latest_session.umo).split(":").pop()) || ""
        };
        D.bot.persona = D.personas.active;
        D.bot.sessions = D.personas.sessions.total;
      }

      /* ---- 记忆 ---- */
      const me = R("memories");
      if (me) {
        const list = me.memories || [];
        const src = (s) => list.filter((m) => m.source === s).length;
        const tagCount = {};
        list.forEach((m) => (m.tags || []).forEach((t) => (tagCount[t] = (tagCount[t] || 0) + 1)));
        const todayKey = dayKey(new Date().toISOString());
        const today = list.filter((m) => dayKey(m.created_at) === todayKey);
        const ses = {};
        list.forEach((m) => {
          const s = m.source_session || "";
          if (!s.startsWith("snowluma:")) return;
          const [, kind, id] = s.split(":");
          const key = `${kind === "GroupMessage" ? "群" : "私聊"} ${id}`;
          ses[key] = (ses[key] || 0) + 1;
        });
        D.memories = {
          ...D.memories,
          total: list.length,
          enabled: list.filter((m) => m.enabled).length,
          today: today.filter((m) => m.source !== "qzone").length,
          sources: { auto: src("auto"), manual: src("manual"), qzone: src("qzone"), house: src("house") },
          tags: Object.entries(tagCount).sort((a, b) => b[1] - a[1]).slice(0, 8),
          sessions: Object.entries(ses).sort((a, b) => b[1] - a[1]).slice(0, 7).map(([label, count]) => {
            const [kind, id] = label.split(" ");
            const known = {};
            return { kind, id, name: known[id] || "", count };
          }),
          raw: list,
          rows: list.map((m, i) => ({
            id: i,
            uid: m.id,
            title: m.title,
            source: m.source,
            on: !!m.enabled,
            tags: m.tags || [],
            created: stamp(m.created_at),
            updated: stamp(m.updated_at),
            reason: m.reason || "",
            ses: m.source_session ? m.source_session.replace(/^snowluma:/, "").replace("GroupMessage:", "群 ").replace("FriendMessage:", "私聊 ") : null,
            user: m.source_user || "",
            userName: m.source_user_name || "",
            content: m.content || ""
          })),
          auto: {
            enabled: !!(me.settings && me.settings.auto && me.settings.auto.enabled),
            provider: (me.settings && me.settings.auto && me.settings.auto.provider_id) || "跟随当前模型",
            everyTurns: (me.settings && me.settings.auto && me.settings.auto.every_turns) || 2,
            cooldown: (me.settings && me.settings.auto && me.settings.auto.cooldown_minutes) || 5,
            maxItems: (me.settings && me.settings.limits && me.settings.limits.max_items) || 500,
            prompt: (me.settings && me.settings.auto && me.settings.auto.prompt) || "",
            lastRun: me.auto_status ? `${stamp(me.auto_status.at, { withDay: false })}` : "—",
            lastAdded: (me.auto_status && me.auto_status.added) || 0
          }
        };
      }

      /* ---- 空间 ---- */
      const qz = R("qzone");
      if (qz) {
        const s = qz.settings || {}, stq = qz.stats || {}, posts = qz.posts || [];
        const published = posts.filter((p) => p.status === "published");
        const last = published[0] || posts[0] || null;
        D.qzone = {
          ...D.qzone,
          enabled: !!s.enabled,
          approvalMode: s.approval_mode === "auto" ? "全自动" : "审核模式",
          autoPublish: s.approval_mode === "auto",
          uin: s.uin || D.qzone.uin,
          cookie: {
            ready: !!s.cookie_ready,
            configured: !!s.cookie_configured,
            note: s.cookie_ready ? "已配置 · 点「检测登录」确认真实状态" : (s.cookie_configured ? "已存 Cookie，但缺 QQ 号或 p_skey" : "尚未配置登录 Cookie")
          },
          notify: s.notify_qq || D.qzone.notify,
          provider: s.provider_id || D.qzone.provider,
          personaMode: s.persona_mode === "fixed" ? "fixed" : "active",
          personaId: s.persona_id || "",
          memoryIds: Array.isArray(s.memory_ids) ? s.memory_ids : [],
          useTemporaryMemory: !!s.use_temporary_memory,
          stylePrompt: s.style_prompt || "",
          maxChars: s.max_chars || 280,
          dailyLimit: s.daily_limit || 1,
          minInterval: s.min_interval_minutes || 360,
          windowStart: s.window_start || "00:00",
          windowEnd: s.window_end || "23:59",
          window: `${s.window_start || "00:00"}–${s.window_end || "23:59"}`,
          nextRun: s.next_run_at ? clock(s.next_run_at) : "—",
          stats: {
            today: stq.today_published || 0,
            published: stq.published_count || published.length,
            rejected: posts.filter((p) => p.status === "rejected").length,
            pending: stq.pending_count || 0,
            failed: stq.failed_count || 0,
            skipped: posts.filter((p) => p.status === "skipped").length
          },
          posts: posts.slice(0, 80).map((p) => ({
            id: p.id,
            time: stamp(p.published_at || p.created_at),
            topic: p.topic || (p.content || "").slice(0, 12),
            status: p.status,
            chars: (p.content || "").length,
            content: p.content || "",
            error: p.error || "",
            reason: p.reason || "",
            images: Array.isArray(p.images) ? p.images : []
          })),
          latest: last ? { text: last.content || "", at: stamp(last.published_at || last.created_at), chars: (last.content || "").length } : D.qzone.latest,
          events: (qz.events || []).slice(0, 12).map((e) => ({ time: stamp(e.time, { withDay: false }), text: e.message, level: e.level })),
          uids: null
        };
        D.series = {
          ...D.series,
          days: series(14, () => 0).days,
          published: series(14, (k) => posts.filter((p) => p.status === "published" && dayKey(p.published_at) === k).length).values,
          rejected: series(14, (k) => posts.filter((p) => p.status === "rejected" && dayKey(p.created_at) === k).length).values
        };
      }
      if (me) {
        D.series.memories = series(14, (k) => (me.memories || []).filter((m) => dayKey(m.created_at) === k).length).values;
      }

      /* ---- 点赞 ---- */
      const lk = R("likes");
      if (lk) {
        const s = lk.settings || {}, today = lk.today || {}, fr = lk.friends || {};
        D.likes = {
          ...D.likes,
          enabled: !!s.enabled,
          dailyLimit: s.daily_limit || 10,
          perFriend: s.times_per_friend || 10,
          interval: s.interval_seconds || 30,
          window: `${s.window_start || "00:00"}–${s.window_end || "23:55"}`,
          replyEnabled: !!s.reply_enabled,
          replyTimes: s.reply_times || 1,
          lastResult: s.last_result || "",
          today: { count: today.count || 0, friends: fr.total || 0, remaining: fr.remaining || 0 },
          friends: (fr.list || []).map((f) => ({ uin: f.uin, name: f.nickname || f.remark || f.uin, remark: f.remark && f.remark !== f.nickname ? f.remark : "", liked: !!f.liked })),
          history: Object.entries(s.history || {}).slice(-5).map(([d, arr]) => [d.slice(5), Array.isArray(arr) ? arr.length : Number(arr) || 0])
        };
      }

      /* ---- 模型 ---- */
      const md = R("models");
      if (md) {
        D.models = {
          providers: (md.providers || []).map((p, i) => ({
            id: p.id, model: p.model, base: p.api_base, timeout: p.timeout,
            enabled: !!p.enable, keys: p.key_count || 1, note: i === 0 ? "主模型" : "备用"
          })),
          templates: (md.templates || []).map((t) => t.name),
          templateTotal: (md.templates || []).length
        };
      }

      /* ---- 回复 ---- */
      const rp = R("replies"), ac = R("autoChat");
      if (rp) {
        const n = rp.native || {}, c = rp.context || {}, nt = rp.name_trigger || {}, im = rp.image || {};
        D.replies = {
          wake: (n.wake_prefix || ["/"])[0] || "/",
          friendNeedsWake: !!n.friend_message_needs_wake_prefix,
          replyMention: !!n.reply_with_mention,
          replyQuote: !!n.reply_with_quote,
          ignoreAtAll: !!n.ignore_at_all,
          prefix: n.reply_prefix || "",
          emptyMentionWait: !!n.empty_mention_waiting,
          nameTrigger: { enabled: !!nt.enabled, aliases: nt.aliases || [], mode: nt.match_mode === "start" ? "仅消息开头" : "消息任意位置", modeRaw: nt.match_mode || "any" },
          emptyWaitReply: !!n.empty_mention_waiting_need_reply,
          context: {
            enabled: !!c.enabled, maxMessages: c.max_messages || 1000,
            emptyMentionContext: !!c.empty_mention_context, readFiles: !!c.read_files,
            maxFileSizeMb: c.max_file_size_mb || 50, maxFiles: c.max_files || 10,
            exts: (c.allowed_file_extensions || []).length, readWeb: !!c.read_web_pages,
            extList: c.allowed_file_extensions || []
          },
          image: { enabled: !!im.enabled, provider: im.provider_id || "—", prompt: im.prompt || "" },
          poke: (() => {
            const pk = rp.poke || {};
            const gi = (x, d) => { const n = Math.floor(Number(x)); return Number.isFinite(n) && n >= 0 ? n : d; };
            return {
              enabled: pk.enabled !== false,
              replies: (Array.isArray(pk.replies) ? pk.replies : []).map(String),
              pokeBack: pk.poke_back === true,
              cooldown: gi(pk.cooldown_seconds, 45)
            };
          })(),
          autoSpeak: (() => {
            const as = rp.autoSpeak || {};
            const gi = (x, d) => { const n = Math.floor(Number(x)); return Number.isFinite(n) ? n : d; };
            return {
              enabled: as.enabled === true,
              groups: (Array.isArray(as.groups) ? as.groups : []).map(String),
              daily_limit: gi(as.daily_limit, 40),
              min_interval_minutes: gi(as.min_interval_minutes, 8),
              chat_probability: gi(as.chat_probability, 55),
              idle_minutes: gi(as.idle_minutes, 5),
              session_minutes: gi(as.session_minutes, 5),
              session_max_turns: gi(as.session_max_turns, 4),
              question_cooldown_seconds: gi(as.question_cooldown_seconds, 15),
              answer_questions: as.answer_questions !== false,
              skip_sticker: as.skip_sticker !== false,
              window_start: as.window_start || "08:00",
              window_end: as.window_end || "23:30",
              personas: (as.personas && typeof as.personas === "object" && !Array.isArray(as.personas)) ? as.personas : {},
              personaOptions: Array.isArray(as.personaOptions) ? as.personaOptions.map(String) : []
            };
          })()
        };
      }
      if (ac) {
        const s = ac.settings || {};
        D.replies.autoChat = {
          enabled: !!s.enabled, daily: s.daily_limit || 3, interval: s.min_interval_minutes || 60,
          window: `${s.window_start || "09:00"}–${s.window_end || "23:00"}`,
          idle: s.idle_threshold_minutes || 180,
          provider: s.provider_id || "",
          promptTemplate: s.prompt_template || "",
          last: (ac.last_result && String(ac.last_result).slice(0, 60)) || "还没主动联系过",
          memory: s.memory_enabled !== false,
          next: ac.next_chat_at ? stamp(ac.next_chat_at) : "—"
        };
      }

      /* ---- 能力 ---- */
      const cp = R("caps");
      if (cp) {
        D.capabilities = {
          runtime: cp.runtime === "local" ? "容器内（Local）" : "隔离沙箱（Sandbox）",
          admin: {
            exec: !!cp.admin.allow_execution, network: !!cp.admin.allow_network,
            fs: cp.admin.filesystem_scope === "host" ? "整个容器文件系统" : cp.admin.filesystem_scope === "workspace" ? "仅 AstrBot 工作区" : "禁止文件访问",
            adminOnly: !!cp.require_admin
          },
          member: {
            exec: !!cp.member.allow_execution, network: !!cp.member.allow_network,
            fs: cp.member.filesystem_scope === "host" ? "整个容器文件系统" : cp.member.filesystem_scope === "workspace" ? "仅 AstrBot 工作区" : "禁止文件访问"
          },
          global: [
            { key: "web_page_reader", label: "读取网页链接内容", on: !!cp.web_page_reader.enabled, desc: "自动提取标题与正文；高防护、登录、付费墙页面可能读不到。" },
            { key: "identity_injection", label: "注入对话者身份信息", on: !!cp.identity_injection.enabled, desc: "把当前对话者的 QQ 号、昵称、群号告诉模型。" },
            { key: "friend_list_tool", label: "好友列表查询", on: !!cp.friend_list_tool.enabled, desc: "有人问「某某的 QQ」时实时查询，不凭印象猜。" },
            { key: "web_search_tool", label: "全网搜索", on: !!cp.web_search_tool.enabled, desc: "新闻、实时信息先搜再答，无需 API Key。" },
            { key: "memory_retrieval", label: "记忆智能检索", on: !!cp.memory_retrieval.enabled, desc: "每次只带与当前话题最相关的几条，恒定省 token。" },
            { key: "memory_smart_write", label: "记忆智能写入", on: !!cp.memory_smart_write.enabled, desc: "入库前先去重合并，矛盾记忆不会越攒越多。" },
            { key: "memory_forgetting", label: "记忆遗忘曲线", on: !!cp.memory_forgetting.enabled, desc: "攒满时淘汰最旧且最久没被想起的，常用的受保护。" },
            { key: "image_gen", label: "AI 生成图片", on: !!cp.image_gen.enabled, desc: "把文字画成图直接发到聊天，免费，出图约 5–10 秒。" }
          ]
        };
      }

      /* ---- 管理员 / 申请 ---- */
      const ad = R("admins"), gp = R("groups"), fp = R("friends");
      if (ad) D.admins.list = ad.admins || [];
      const gadm = R("groupAdmin");
      if (gadm && gadm.settings) D.admins.groupAdmin = { enabled: gadm.settings.enabled !== false };
      if (gp) {
        D.admins.groupApprove = {
          enabled: !!(gp.settings && gp.settings.enabled),
          delay: (gp.settings && gp.settings.delay_seconds) || 0,
          pending: (gp.pending && gp.pending.total) || 0,
          groups: (gp.groups || []).map((g) => ({ id: g.group_id, name: g.group_name, members: g.member_count, role: g.role === "admin" ? "管理员" : g.role || "成员" })),
          allGroups: (gp.all_groups || []).map((g) => ({ id: String(g.group_id), name: g.group_name, members: g.member_count })),
          at: gp.groups_at || 0,
          whitelist: (((gp.settings || {}).groups) || []).map(String)
        };
      }
      if (fp) {
        const last = fp.last || {};
        D.admins.friendApprove = {
          enabled: !!(fp.settings && fp.settings.enabled),
          delay: (fp.settings && fp.settings.delay_seconds) || 0,
          pending: (fp.pending && fp.pending.total) || 0,
          last: last.at ? `${stamp(last.at, { withDay: false })} 通过${last.comment ? "，备注：" + last.comment : ""}` : "还没有通过记录"
        };
      }

      /* ---- 维护 ---- */
      const mt = R("maint"), lm = R("limits");
      if (mt) {
        const s = mt.settings || {};
        const scan = (mt.scan && mt.scan.categories) || {};
        const cat = (key, name, scope, manual) => {
          const c = scan[key] || {};
          return {
            key, name, scope,
            mode: manual ? "MANUAL" : "SAFE",
            days: c.retention_days != null ? c.retention_days : null,
            size: c.total_bytes != null ? gb(c.total_bytes) : null,
            files: c.total_files != null ? c.total_files : (c.files ? c.files.length : null),
            expired: c.expired_bytes != null ? gb(c.expired_bytes) : null
          };
        };
        D.maintenance = {
          targets: [
            cat("temp", "AstrBot 临时附件与缓存", "超过保留期限的普通文件", false),
            cat("snowluma_logs", "SnowLuma 应用日志", "旧 .log 文件，当前日志不动", false),
            cat("backups", "配置与代码备份文件", "*.bak / *.bak.日期", false),
            cat("docker_logs", "容器输出日志", "两个容器的 json-file", true)
          ],
          limits: D.maintenance.limits,
          auto: {
            enabled: !!s.auto_enabled,
            at: `${String(s.auto_hour != null ? s.auto_hour : 4).padStart(2, "0")}:00`,
            tempDays: s.temp_retention_days || 7,
            logDays: s.log_retention_days || 14,
            bakDays: s.backup_retention_days || 14
          },
          lastScan: s.last_scan_at ? stamp(s.last_scan_at) : "—",
          last: s.last_cleanup_at
            ? `${stamp(s.last_cleanup_at)} · 清理 ${(s.last_result && s.last_result.deleted_files) || 0} 个文件，释放 ${gb((s.last_result && s.last_result.deleted_bytes) || 0)}`
            : "还没有跑过清理",
          reclaim: mt.scan && mt.scan.safe_reclaim_bytes ? gb(mt.scan.safe_reclaim_bytes) : "0.0 GB"
        };
      }
      if (lm) {
        const m = lm.memory || {}, q = lm.qzone || {};
        D.maintenance.limits = [
          { label: "记忆条数", value: m.total || 0, max: m.max_items || 500 },
          { label: "空间待审核", value: q.pending_total || 0, max: q.pending_max || 20 },
          { label: "空间事件", value: q.events_total || 0, max: q.events_max || 50 }
        ];
        D.maintenance.memoryBreakdown = { manual: m.manual || 0, auto: m.auto || 0, qzone: m.qzone || 0 };
      }

      /* ---- 凭据 ---- */
      const cr = R("creds");
      if (cr && cr.credentials) {
        const c = cr.credentials;
        D.credentials.groups = [
          { name: "面板 · QQAI Control", rows: [["用户名", c.PANEL_USERNAME || "admin", false], ["密码", c.PANEL_PASSWORD || "—", true]] },
          { name: "AstrBot WebUI", rows: [["用户名", c.ASTRBOT_USERNAME || "—", false], ["密码", c.ASTRBOT_PASSWORD || "—", true]] },
          { name: "SnowLuma WebUI", rows: [["用户名", c.SNOWLUMA_USERNAME || "—", false], ["密码", c.SNOWLUMA_PASSWORD || "—", true]] },
          { name: "noVNC 远程桌面", rows: [["用户名", c.NOVNC_USERNAME || "（留空）", false], ["密码", c.NOVNC_PASSWORD || "—", true]] }
        ];
      }

      /* ---- 今天的一班 / 待办 / KPI / 事件 ---- */
      this.rebuildDerived(D, { me, qz, gp, fp, lk, st });

      return D;
    },

    /* 从已有数据里算出泳道、待办、KPI、事件流 —— 都没有新接口也能算 */
    rebuildDerived(D, { me, qz, gp, fp, lk, st }) {
      const nowMin = (() => {
        const c = clock(new Date().toISOString());
        const [h, m] = c.split(":").map(Number);
        return h * 60 + m;
      })();
      const todayKey = dayKey(new Date().toISOString());
      const lanes = [];
      const memToday = me ? (me.memories || []).filter((m) => dayKey(m.created_at) === todayKey) : [];
      if (memToday.length) {
        lanes.push({
          name: "记忆", note: `${memToday.length} 条写入`,
          marks: memToday.map((m) => ({ at: minutesOfDay(m.created_at), w: 2, tone: m.source === "qzone" ? "hue" : "muted" })).filter((x) => x.at != null)
        });
      }
      if (qz) {
        const posts = (qz.posts || []).filter((p) => dayKey(p.created_at) === todayKey);
        const pub = (qz.posts || []).filter((p) => p.status === "published" && dayKey(p.published_at) === todayKey);
        if (posts.length || pub.length) {
          lanes.push({
            name: "空间", note: `已发 ${pub.length} 条`,
            marks: posts.map((p) => ({ at: minutesOfDay(p.created_at), w: 3, tone: p.status === "published" ? "hue" : "muted" })).filter((x) => x.at != null),
            future: (qz.settings && qz.settings.next_run_at && dayKey(qz.settings.next_run_at) === todayKey)
              ? { at: minutesOfDay(qz.settings.next_run_at), w: 2 } : undefined
          });
        }
        const errs = (qz.events || []).filter((e) => dayKey(e.time) === todayKey && e.level === "error");
        if (errs.length) {
          lanes.push({ name: "事件", note: `失败 ${errs.length} 次`, marks: errs.map((e) => ({ at: minutesOfDay(e.time), w: 3, tone: "neg" })).filter((x) => x.at != null) });
        }
      }
      D.day = {
        lanes,
        legend: [
          { tone: "muted", label: "记忆写入 / 草稿" },
          { tone: "hue", label: "已发布" },
          { tone: "neg", label: "失败" },
          { tone: "future", label: "计划中" }
        ],
        nowMin
      };

      const queue = [];
      if (!D.qzone.cookie.ready) {
        queue.push({ level: "neg", title: "空间 Cookie 未就绪", detail: `${D.qzone.cookie.note}；同步或手动粘贴后点「检测登录」确认。`, action: "配置 Cookie", view: "qzone" });
      } else if (D.qzone.stats.failed > 0) {
        queue.push({ level: "warn", title: `空间有 ${D.qzone.stats.failed} 条发布失败`, detail: "Cookie 已就绪，可在空间页重试或确认这条。", action: "去处理", view: "qzone" });
      }
      if (D.qzone.stats.pending > 0) {
        queue.push({ level: "warn", title: `空间待审核 ${D.qzone.stats.pending} 条`, detail: "审核模式下要人工放行。", action: "去审核", view: "qzone" });
      }
      const gpPending = (gp && gp.pending && gp.pending.total) || 0;
      const fpPending = (fp && fp.pending && fp.pending.total) || 0;
      queue.push({ level: gpPending ? "warn" : "clear", title: `入群申请 ${gpPending} 条`, detail: D.admins.groupApprove.enabled ? `自动通过已开启 · 延迟 ${D.admins.groupApprove.delay} 秒` : "自动通过是关的，得手动放人" });
      queue.push({ level: fpPending ? "warn" : "clear", title: `好友申请 ${fpPending} 条`, detail: D.admins.friendApprove.enabled ? `自动通过已开启 · ${D.admins.friendApprove.last}` : "自动通过是关的" });
      D.queue = queue;

      D.kpis = {
        accounts: { on: D.bot.accounts.length, total: D.bot.accounts.length },
        sessions: D.personas.sessions.total,
        memories: { total: D.memories.total, limit: D.memories.auto.maxItems, today: D.memories.today },
        qzone: { today: D.qzone.stats.today, limit: D.qzone.dailyLimit, next: D.qzone.nextRun },
        likes: { today: D.likes.today.count, friends: D.likes.today.friends, remaining: D.likes.today.remaining }
      };

      const evts = [];
      (qz ? (qz.events || []) : []).slice(0, 8).forEach((e) => {
        evts.push({
          time: stamp(e.time, { withDay: false }), text: e.message,
          level: e.level === "error" ? "error" : e.level === "warn" ? "warn" : "info"
        });
      });
      if (me && me.auto_status && me.auto_status.added) {
        evts.push({ time: stamp(me.auto_status.at, { withDay: false }), text: `自动提炼记忆 ${me.auto_status.added} 条`, level: "info" });
      }
      D.recentEvents = evts.sort((a, b) => (a.time < b.time ? 1 : -1)).slice(0, 6);
    }
  };
})();
