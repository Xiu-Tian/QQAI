/* QQAI Control — 写操作接线
   每个按钮带 data-do="动作名"，可选 data-* 参数；不认识的按钮给一句提示，不假装成功。
   保存类都走「读实时值 → 只覆盖表单里改的那几项 → PUT」，不会把没显示的字段冲掉。 */
(function () {
  const api = async (url, opts = {}) => {
    const r = await fetch(url, {
      cache: "no-store",
      ...opts,
      headers: { "Content-Type": "application/json", "X-Console-Action": "1", ...(opts.headers || {}) }
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || data.ok === false) throw new Error(data.error || data.output || `HTTP ${r.status}`);
    return data;
  };
  const post = (u, body) => api(u, { method: "POST", body: JSON.stringify(body || {}) });
  const put = (u, body) => api(u, { method: "PUT", body: JSON.stringify(body || {}) });
  const patch = (u, body) => api(u, { method: "PATCH", body: JSON.stringify(body || {}) });
  const del = (u, body) => api(u, { method: "DELETE", body: body ? JSON.stringify(body) : undefined });
  const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  const val = (sel) => { const el = document.querySelector(sel); return el ? el.value : ""; };
  const setPersona = (mode, id) => { const p = (window.QQAI_PERSONA = window.QQAI_PERSONA || { mode: "edit", id: "" }); p.mode = mode; p.id = id; };
  const on = (sel) => { const el = document.querySelector(sel); return el ? !!el.checked : false; };
  const tagList = (sel) => String(val(sel) || "").split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean).slice(0, 12);
  const copyText = async (text) => {
    try { await navigator.clipboard.writeText(text); return true; }
    catch {
      const ta = document.createElement("textarea");
      ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta); ta.select();
      let ok = false;
      try { ok = document.execCommand("copy"); } catch {}
      ta.remove();
      return ok;
    }
  };

  /* ---------- 小提示 ---------- */
  let toastEl, toastTimer;
  function toast(text, bad) {
    if (!toastEl) {
      toastEl = document.createElement("div");
      toastEl.className = "toast";
      toastEl.setAttribute("role", "status");
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = text;
    toastEl.dataset.bad = bad ? "1" : "0";
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove("show"), 3600);
  }

  function after(okText) {
    // 先给反馈，再后台把数据刷一遍（刷新要十几秒，不能卡着提示）
    if (okText) toast(okText);
    return window.QQAILIVE.load()
      .then(() => { window.QQAI_RERENDER && window.QQAI_RERENDER(); })
      .catch(() => {});
  }

  /* 把按钮变忙，防连点 */
  async function busy(btn, fn) {
    if (btn && btn.dataset.busy === "1") return;
    if (btn) { btn.dataset.busy = "1"; btn.disabled = true; }
    try { await fn(); }
    catch (e) { toast((e && e.message) || "操作失败", true); }
    finally { if (btn) { btn.dataset.busy = ""; btn.disabled = false; } }
  }

  /* ---------- QQ空间配图 ---------- */
  const rerender = () => { if (window.QQAI_RERENDER) window.QQAI_RERENDER(); };
  const newQzImages = () => (Array.isArray(window.QQAI_NEW_QZ_IMGS) ? window.QQAI_NEW_QZ_IMGS : []);

  /* 弹系统文件选择框，取消时返回空数组（靠 focus 兜底，不用轮询） */
  function pickImageFiles() {
    return new Promise((resolve) => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = "image/*";
      input.multiple = true;
      input.style.position = "fixed";
      input.style.left = "-9999px";
      let settled = false;
      const finish = (files) => {
        if (settled) return;
        settled = true;
        input.remove();
        resolve(files);
      };
      input.addEventListener("change", () => finish(Array.from(input.files || [])));
      window.addEventListener("focus", () => setTimeout(() => finish([]), 900), { once: true });
      document.body.appendChild(input);
      input.click();
    });
  }

  /* 浏览器里先压一道：最长边 1600、JPEG 0.86，免得一张原图十几兆传到天荒地老 */
  async function shrinkImage(file) {
    const max = 1600;
    try {
      const bitmap = await createImageBitmap(file);
      const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
      const w = Math.max(1, Math.round(bitmap.width * scale));
      const h = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(bitmap, 0, 0, w, h);
      if (bitmap.close) bitmap.close();
      return { dataUrl: canvas.toDataURL("image/jpeg", 0.86), w, h };
    } catch {
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("读取图片失败"));
        reader.readAsDataURL(file);
      });
      return { dataUrl, w: 0, h: 0 };
    }
  }

  async function uploadImages(files) {
    const out = [];
    for (const file of files) {
      if (!/^image\//.test(file.type || "")) continue;
      if (file.size > 12 * 1024 * 1024) throw new Error(`「${file.name}」超过 12MB`);
      const packed = await shrinkImage(file);
      const res = await post("/api/qzone/media", {
        data: packed.dataUrl,
        name: file.name,
        w: packed.w,
        h: packed.h
      });
      if (res.image) out.push(res.image);
    }
    return out;
  }

  /* ---------- 动作表 ---------- */
  const ACT = {
    refresh: () => busy(null, () => after("已刷新")),

    "open-tab": (btn) => {
      const urls = (window.QQAI.serviceUrls || {});
      const url = urls[btn.dataset.svc];
      if (url) window.open(url, "_blank", "noopener");
      else window.QQAIACT.toast("这个服务没有对外地址", true);
    },

    restart: (btn) => busy(btn, async () => {
      const svc = btn.dataset.svc;
      await post("/api/action", { service: svc, action: "restart" });
      await after(`${svc} 已发出重启指令`);
    }),

    "embed-reload": () => {
      const f = document.querySelector("iframe.embed-frame");
      if (!f) { toast("页面上没有内嵌框架", true); return; }
      f.src = f.src; toast("已重新载入");
    },

    /* ---- QQ 空间 ---- */
    "qz-sync-cookie": (btn) => busy(btn, async () => { await post("/api/qzone/cookies"); await after("已从 QQ 同步 Cookie"); }),
    "qz-check": (btn) => busy(btn, async () => { await post("/api/qzone/check-session"); await after("空间登录检测完成"); }),
    "qz-clear-cookie": (btn) => busy(btn, async () => { if (!confirm("清除已保存的 QQ 空间 Cookie？")) return; await put("/api/qzone/settings", { clear_cookie: true }); await after("Cookie 已清除"); }),
    "qz-open-login": () => {
      const uin = (val("#qz-uin") || "").replace(/\D/g, "") || ((window.QQAI.qzone && window.QQAI.qzone.uin) || "").replace(/\D/g, "");
      if (!uin) { window.QQAIACT.toast("先填机器人 QQ 号", true); return; }
      window.open(`https://user.qzone.qq.com/${uin}`, "_blank", "noopener");
    },
    "qz-gen": (btn) => busy(btn, async () => { await post("/api/qzone/generate", { temporary_prompt: val("#qz-temp-prompt") || "" }); await after("已生成一条草稿"); }),
    "qz-img-add": (btn) => busy(btn, async () => {
      const target = btn.dataset.id || "new";
      const files = await pickImageFiles();
      if (!files.length) return;
      const added = await uploadImages(files);
      if (!added.length) throw new Error("没有可用的图片");
      if (target === "new") {
        window.QQAI_NEW_QZ_IMGS = newQzImages().concat(added).slice(0, 9);
        rerender();
        toast(`已添加 ${added.length} 张配图`);
        return;
      }
      const snap = await api("/api/qzone");
      const cur = (snap.posts || []).find((x) => x.id === target) || { images: [] };
      const merged = (cur.images || []).concat(added).slice(0, 9);
      await post(`/api/qzone/posts/${encodeURIComponent(target)}/media`, { images: merged });
      await after(`已添加 ${added.length} 张配图`);
    }),
    "qz-img-del": (btn) => busy(btn, async () => {
      const target = btn.dataset.id || "new";
      const file = btn.dataset.file || "";
      if (!file) return;
      if (target === "new") {
        window.QQAI_NEW_QZ_IMGS = newQzImages().filter((img) => img.file !== file);
        rerender();
        return;
      }
      const snap = await api("/api/qzone");
      const cur = (snap.posts || []).find((x) => x.id === target) || { images: [] };
      const rest = (cur.images || []).filter((img) => img.file !== file);
      await post(`/api/qzone/posts/${encodeURIComponent(target)}/media`, { images: rest });
      await after("已移除这张配图");
    }),
    "qz-draft": (btn) => busy(btn, async () => {
      const content = val("#qz-content").trim();
      if (!content) throw new Error("先写说说正文");
      await post("/api/qzone/posts", { content, mode: "draft", images: newQzImages() });
      window.QQAI_NEW_QZ_IMGS = [];
      await after("草稿已保存");
    }),
    "qz-publish-now": (btn) => busy(btn, async () => {
      const content = val("#qz-content").trim();
      if (!content) throw new Error("先写说说正文");
      if (!confirm("立即把这条说说发布到空间？")) return;
      await post("/api/qzone/posts", { content, mode: "publish", images: newQzImages() });
      window.QQAI_NEW_QZ_IMGS = [];
      await after("已提交发布");
    }),
    "qz-post": (btn) => busy(btn, async () => {
      const id = btn.dataset.id, action = btn.dataset.action;
      const labels = { publish: "发布", retry: "重试", reject: "驳回", delete: "删除", "confirm-published": "标记已发布", "confirm-not-published": "标记未发布" };
      if (action === "delete" && !confirm("删除这条空间记录？")) return;
      await post(`/api/qzone/posts/${encodeURIComponent(id)}/${action}`);
      await after(labels[action] || "已执行");
    }),
    "qz-save": (btn) => busy(btn, async () => {
      const live = (await api("/api/qzone")).settings || {};
      const memIds = Array.from(document.querySelectorAll(".qz-mem:checked")).map((el) => el.value);
      const win = String(val("#qz-window")).split(/[–\-~至到]/).map((s) => s.trim()).filter(Boolean);
      const merged = {
        ...live,
        enabled: on("#qz-enabled"),
        approval_mode: on("#qz-auto") ? "auto" : "review",
        uin: val("#qz-uin"),
        notify_qq: val("#qz-notify"),
        max_chars: num(val("#qz-max"), live.max_chars),
        daily_limit: num(val("#qz-daily"), live.daily_limit),
        min_interval_minutes: num(val("#qz-interval"), live.min_interval_minutes),
        provider_id: val("#qz-model") || live.provider_id,
        persona_mode: val("#qz-persona-mode") === "fixed" ? "fixed" : "active",
        persona_id: val("#qz-persona-id") || live.persona_id,
        memory_ids: memIds,
        use_temporary_memory: on("#qz-temp-mem"),
        style_prompt: val("#qz-style"),
        window_start: win[0] || live.window_start || "00:00",
        window_end: win[1] || live.window_end || "23:59"
      };
      const cookie = val("#qz-cookie").trim();
      if (cookie) merged.cookie = cookie;
      await put("/api/qzone/settings", { settings: merged });
      await after("空间设置已保存");
    }),

    /* ---- 名片赞 ---- */
    "like-run": (btn) => busy(btn, async () => { await post("/api/likes/run"); await after("已点了一个"); }),
    "likes-refresh": (btn) => busy(btn, async () => { await window.QQAILIVE.load(); window.QQAI_RERENDER && window.QQAI_RERENDER(); }),
    "like-one": (btn) => busy(btn, async () => { await post("/api/likes/target", { uin: btn.dataset.uin }); await after("已给这一位点赞"); }),
    "likes-save": (btn) => busy(btn, async () => {
      const live = (await api("/api/likes")).settings || {};
      const win = String(val("#lk-win")).split(/[–\-~至到]/).map((s) => s.trim()).filter(Boolean);
      const merged = {
        ...live,
        enabled: on("#lk-enabled"),
        daily_limit: num(val("#lk-daily"), live.daily_limit),
        times_per_friend: num(val("#lk-per"), live.times_per_friend),
        interval_seconds: num(val("#lk-gap"), live.interval_seconds),
        window_start: win[0] || live.window_start || "00:00",
        window_end: win[1] || live.window_end || "23:55",
        reply_times: num(val("#lk-reply-times"), live.reply_times),
        reply_enabled: on("#lk-reply")
      };
      await put("/api/likes/settings", { settings: merged });
      await after("点赞设置已保存");
    }),

    /* ---- 记忆 ---- */
    "mem-clear-context": (btn) => busy(btn, async () => { await post("/api/memories/clear-context"); await after("对话缓存已清除"); }),
    "mem-purge": (btn) => busy(btn, async () => {
      const source = btn.dataset.source;
      if (!confirm(`确定删除全部${source === "auto" ? "自动提炼" : source === "qzone" ? "空间说说" : ""}记忆？手工记忆不会动。`)) return;
      await post("/api/memories/purge", { source });
      await after("已清理");
    }),
    "mem-toggle": (btn) => busy(btn, async () => {
      const raw = (window.QQAI.memories.raw || []).find((m) => m.id === btn.dataset.uid);
      if (!raw) throw new Error("没找到这条记忆，先刷新一次");
      await put("/api/memories/by-id", { ...raw, enabled: btn.dataset.on !== "1" });
      await after(btn.dataset.on === "1" ? "已停用这条" : "已启用这条");
    }),
    "mem-page-all": () => {
      // 全选当前页显示的几条
      const view = document.querySelectorAll("#mem-list [data-mem-check]");
      view.forEach((el) => {
        el.checked = true;
        window.QQAI_MEM.checked.add(el.dataset.memCheck);
      });
      window.QQAI_RERENDER && window.QQAI_RERENDER();
    },
    "mem-bulk": (btn) => busy(btn, async () => {
      const ids = Array.from(window.QQAI_MEM.checked || []);
      if (!ids.length) throw new Error("先勾选要改的记忆");
      await post("/api/memories/bulk-enabled", { ids, enabled: btn.dataset.on === "1" });
      window.QQAI_MEM.checked.clear();
      await after(btn.dataset.on === "1" ? "所选记忆已启用" : "所选记忆已停用");
    }),
    "mem-backfill": (btn) => busy(btn, async () => { await post("/api/memories/backfill-qzone", {}); await after("已开始同步空间说说记忆"); }),
    "mem-save": (btn) => busy(btn, async () => {
      const content = val("#mem-body").trim();
      if (!content) throw new Error("内容不能为空");
      const tags = tagList("#mem-tags");
      const raw = (window.QQAI.memories.raw || []).find((m) => m.id === btn.dataset.uid);
      if (!raw) throw new Error("没找到这条记忆，先刷新一次");
      await put("/api/memories/by-id", {
        ...raw,
        title: val("#mem-title"),
        content,
        tags
      });
      await after("这条记忆已保存");
    }),
    "mem-delete": (btn) => busy(btn, async () => {
      if (!confirm("删掉这条记忆？删了就找不回来。")) return;
      await del("/api/memories/by-id?id=" + encodeURIComponent(btn.dataset.uid));
      await after("已删除");
    }),
    "mem-auto-save": (btn) => busy(btn, async () => {
      const live = ((await api("/api/memories")).settings || {}).auto || {};
      const merged = {
        ...live,
        enabled: on("#mem-auto-enabled"),
        every_turns: num(val("#mem-every"), live.every_turns),
        cooldown_minutes: num(val("#mem-cool"), live.cooldown_minutes),
        max_items: num(val("#mem-max"), live.max_items),
        prompt: (val("#mem-prompt") || "").trim().slice(0, 1000)
      };
      await put("/api/memories/auto-settings", { auto: merged });
      await after("自动记忆设置已保存");
    }),

    /* ---- 人格 ---- */
    "persona-default": (btn) => busy(btn, async () => { await post("/api/personas/default", { persona_id: btn.dataset.id }); await after("默认人格已切换"); }),
    "persona-cache": (btn) => busy(btn, async () => { await post("/api/personas/cache/clear"); await after("人格缓存已清理"); }),
    "persona-edit": (btn) => { setPersona("edit", btn.dataset.id); window.QQAI_RERENDER && window.QQAI_RERENDER(); },
    "persona-new": () => { setPersona("new", ""); window.QQAI_RERENDER && window.QQAI_RERENDER(); },
    "persona-del": (btn) => busy(btn, async () => {
      if (!confirm(`删除人格 ${btn.dataset.id}？`)) return;
      await del("/api/personas/by-id?persona_id=" + encodeURIComponent(btn.dataset.id));
      setPersona("edit", "");
      await after("人格已删除");
    }),
    "persona-save": (btn) => busy(btn, async () => {
      const id = val("#p-id").trim();
      if (!id) throw new Error("先填人格 ID");
      let dialogs = [];
      try { const v = JSON.parse(val("#p-dialog") || "[]"); dialogs = Array.isArray(v) ? v : []; } catch { dialogs = []; }
      const payload = { persona_id: id, system_prompt: val("#p-prompt"), begin_dialogs: dialogs, custom_error_message: val("#p-err") || null, sort_order: num(val("#p-sort"), 0) };
      const exists = (window.QQAI.personas.items || []).some((p) => p.id === id);
      if (exists) await put("/api/personas/by-id", payload);
      else await post("/api/personas", payload);
      setPersona("edit", id);
      await after(exists ? "人格已更新" : "人格已创建");
    }),

    /* ---- 能力 ---- */
    "caps-save": (btn) => busy(btn, async () => {
      const live = await api("/api/capabilities");
      const scope = (sel) => ({ "禁止文件访问": "none", "仅 AstrBot 工作区": "workspace", "整个容器文件系统": "host" })[val(sel)] || "workspace";
      const next = {
        ...live,
        runtime: live.runtime,
        require_admin: on("#cap-adminonly"),
        admin: { ...live.admin, allow_execution: on("#cap-admin-exec"), allow_network: on("#cap-admin-net"), filesystem_scope: scope("#cap-admin-fs") },
        member: { ...live.member, allow_execution: on("#cap-member-exec"), allow_network: on("#cap-member-net"), filesystem_scope: scope("#cap-member-fs") }
      };
      document.querySelectorAll("[data-cap]").forEach((el) => {
        const key = el.dataset.cap;
        if (next[key]) next[key] = { ...next[key], enabled: !!el.checked };
      });
      await put("/api/capabilities", next);
      await after("能力设置已保存");
    }),

    /* ---- 回复 ---- */
    "replies-save": (btn) => busy(btn, async () => {
      const live = await api("/api/replies");
      const next = {
        ...live,
        native: {
          ...live.native,
          wake_prefix: String(val("#rep-wake")).split(/[,，\s]+/).filter(Boolean),
          friend_message_needs_wake_prefix: on("#rep-friend-wake"),
          reply_with_mention: on("#rep-mention"),
          reply_with_quote: on("#rep-quote"),
          ignore_at_all: on("#rep-ignore-atall"),
          empty_mention_waiting: on("#rep-empty-wait"),
          empty_mention_waiting_need_reply: on("#rep-empty-reply"),
          reply_prefix: val("#rep-prefix")
        },
        name_trigger: {
          ...(live.name_trigger || {}),
          enabled: on("#rep-name-trigger"),
          aliases: String(val("#rep-name-aliases")).split(/[,，\s]+/).filter(Boolean),
          match_mode: val("#rep-match-mode") || "any"
        },
        context: {
          ...live.context,
          enabled: on("#rep-ctx-enabled"),
          max_messages: num(val("#rep-ctx-max"), live.context.max_messages),
          empty_mention_context: on("#rep-ctx-empty"),
          read_files: on("#rep-file-enabled"),
          max_file_size_mb: num(val("#rep-file-size"), live.context.max_file_size_mb),
          max_files: num(val("#rep-file-count"), live.context.max_files),
          read_web_pages: on("#rep-read-web"),
          allowed_file_extensions: String(val("#rep-exts")).split(/[,，\s]+/).filter(Boolean)
        },
        image: {
          ...live.image,
          enabled: on("#rep-image-enabled"),
          provider_id: val("#rep-image-provider"),
          prompt: val("#rep-image-prompt").trim()
        },
        poke: {
          ...(live.poke || {}),
          enabled: on("#rep-poke-enabled"),
          replies: String(val("#rep-poke-replies") || "")
            .split("\n")
            .map((s) => s.trim())
            .filter(Boolean),
          poke_back: on("#rep-poke-back"),
          cooldown_seconds: num(val("#rep-poke-cooldown"), (live.poke && live.poke.cooldown) || 45)
        },
        auto_speak: (() => {
          const prev = (live && live.autoSpeak) || {};
          const win = String(val("#as-win") || "").split("-");
          const groups = Array.from(document.querySelectorAll("[data-as-group]"))
            .filter((el) => el.checked)
            .map((el) => String(el.dataset.asGroup || ""))
            .filter(Boolean);
          const personas = {};
          document.querySelectorAll("[data-as-persona]").forEach((el) => {
            const gid = String(el.dataset.asPersona || "");
            const name = String(el.value || "").trim();
            if (gid && name) personas[gid] = name;
          });
          return {
            ...prev,
            enabled: groups.length > 0,
            groups,
            daily_limit: num(val("#as-daily"), prev.daily_limit || 12),
            min_interval_minutes: num(val("#as-gap"), prev.min_interval_minutes || 25),
            chat_probability: num(val("#as-prob"), prev.chat_probability || 35),
            idle_minutes: num(val("#as-idle"), prev.idle_minutes || 10),
            session_minutes: num(val("#as-sess"), prev.session_minutes || 5),
            session_max_turns: num(val("#as-turns"), prev.session_max_turns || 3),
            question_cooldown_seconds: num(val("#as-qcool"), prev.question_cooldown_seconds || 45),
            answer_questions: on("#as-answer"),
            skip_sticker: on("#as-sticker"),
            window_start: (win[0] || "").trim() || prev.window_start || "08:00",
            window_end: (win[1] || "").trim() || prev.window_end || "23:30",
            personas
          };
        })()
      };
      await put("/api/replies", next);
      await after("回复设置已保存");
    }),

    /* ---- 主动聊天 ---- */
    /* ---- 主动聊天 / 群发 ---- */
    "ac-run": (btn) => busy(btn, async () => { await post("/api/auto-chat/run", {}); await after("已尝试主动联系一位好友"); }),
    "ac-refresh-time": (btn) => busy(btn, async () => { await post("/api/auto-chat/refresh-time", {}); await after("已重排下次联系时间"); }),
    "qz-run-now": (btn) => busy(btn, async () => {
      const d = await post("/api/qzone/run-now", { temporary_prompt: val("#qz-temp-prompt") || "" });
      await after(d.failed ? "发布失败：" + (d.message || "") : (d.blocked ? (d.message || "本轮未发布") : "已生成并发布一条"));
    }),
    "model-ping": (btn) => busy(btn, async () => {
      const d = await post("/api/models/test", { provider_id: btn.dataset.id });
      const r = d.result || {};
      const ok = r && (r.ok === true || r.success === true || r.status === "ok" || (!r.error && !r.message));
      await after(ok ? "连通正常" : "连通失败：" + String(r.error || r.message || JSON.stringify(r)).slice(0, 80));
    }),
    "as-refresh-groups": (btn) => busy(btn, async () => {
      const d = await api("/api/group-approve?force=1");
      const n = ((d.all_groups || d.groups) || []).length;
      await after("已刷新 " + n + " 个群的名称");
    }),
    "ga-refresh": (btn) => busy(btn, async () => {
      const d = await api("/api/group-approve?force=1");
      const n = (d.groups || []).length;
      await after("已刷新 " + n + " 个群的名称");
    }),
    "ga-groups-save": (btn) => busy(btn, async () => {
      const live = (await api("/api/group-approve")).settings || {};
      const groups = Array.from(document.querySelectorAll(".ga-group:checked")).map((el) => el.value);
      await put("/api/group-approve/settings", { settings: { ...live, groups } });
      await after("群白名单已保存：" + groups.length + " 个群");
    }),
    "bc-friends": (btn) => busy(btn, async () => {
      const message = val("#bc-msg").trim();
      if (!message) throw new Error("先写群发内容");
      const n = num(val("#bc-interval"), 1.5);
      if (!confirm(`把这条消息发送给全部好友？每条间隔 ${n} 秒。发送后无法撤回。`)) return;
      const r = await post("/api/broadcast", { target: "friends", message, interval_seconds: n });
      await after(`群发完成：成功 ${r.success ?? "?"}，失败 ${r.failed ?? 0}`);
    }),
    "bc-groups": (btn) => busy(btn, async () => {
      const message = val("#bc-msg").trim();
      if (!message) throw new Error("先写群发内容");
      const n = num(val("#bc-interval"), 1.5);
      if (!confirm(`把这条消息发送给机器人所在的所有群？每条间隔 ${n} 秒。发送后无法撤回。`)) return;
      const r = await post("/api/broadcast", { target: "groups", message, interval_seconds: n });
      await after(`群发完成：成功 ${r.success ?? "?"}，失败 ${r.failed ?? 0}`);
    }),
    "auto-chat-save": (btn) => busy(btn, async () => {
      const live = (await api("/api/auto-chat")).settings || {};
      const win = String(val("#ac-win")).split(/[–\-~至到]/).map((s) => s.trim()).filter(Boolean);
      await put("/api/auto-chat/settings", {
        settings: {
          ...live,
          enabled: on("#ac-enabled"),
          daily_limit: num(val("#ac-daily"), live.daily_limit),
          min_interval_minutes: num(val("#ac-gap"), live.min_interval_minutes),
          idle_threshold_minutes: num(val("#ac-idle"), live.idle_threshold_minutes),
          provider_id: val("#ac-provider").trim(),
          prompt_template: val("#ac-prompt").trim(),
          window_start: win[0] || live.window_start || "09:00",
          window_end: win[1] || live.window_end || "23:00",
          memory_enabled: on("#ac-memory")
        }
      });
      await after("主动聊天设置已保存");
    }),

    /* ---- 维护 ---- */
    "mt-clean": (btn) => busy(btn, async () => {
      if (!confirm("清理过期临时文件、SnowLuma 日志和部署备份？容器输出日志不动。")) return;
      await post("/api/maintenance/clean", { categories: { temp: true, snowluma_logs: true, backups: true } });
      await after("清理完成");
    }),
    "mt-clean-one": (btn) => busy(btn, async () => {
      const names = { temp: "过期临时文件", snowluma_logs: "SnowLuma 旧日志", backups: "过期备份文件", docker_logs: "容器输出日志" };
      const cat = btn.dataset.cat;
      if (!names[cat]) throw new Error("未知的清理类别");
      if (!confirm(`清理${names[cat]}？`)) return;
      await post("/api/maintenance/clean", { categories: { [cat]: true } });
      await after(`${names[cat]}清理完成`);
    }),
    "mt-scan": (btn) => busy(btn, async () => { await after("已重新扫描"); }),
    "mt-settings": (btn) => busy(btn, async () => {
      const live = (await api("/api/maintenance")).settings || {};
      await put("/api/maintenance/settings", {
        settings: {
          ...live,
          auto_enabled: on("#mt-auto-enabled"),
          auto_hour: Math.min(23, Math.max(0, num(val("#mt-hour"), live.auto_hour))),
          temp_retention_days: num(val("#mt-temp"), live.temp_retention_days),
          log_retention_days: num(val("#mt-log"), live.log_retention_days),
          backup_retention_days: num(val("#mt-bak"), live.backup_retention_days)
        }
      });
      await after("维护策略已保存");
    }),
    "mt-limits": (btn) => busy(btn, async () => {
      const live = await api("/api/maintenance/data-limits");
      await put("/api/maintenance/data-limits", {
        memory: { max_items: num(val("#mt-mem-max"), live.memory.max_items) },
        qzone: { pending_max: num(val("#mt-pending-max"), live.qzone.pending_max), events_max: num(val("#mt-events-max"), live.qzone.events_max) }
      });
      await after("上限已保存");
    }),

    /* ---- 模型 ---- */
    "model-toggle": (btn) => busy(btn, async () => {
      await patch("/api/models/enabled", { provider_id: btn.dataset.id, enabled: btn.dataset.on !== "1" });
      await after(btn.dataset.on === "1" ? "已停用" : "已启用");
    }),
    "model-test": (btn) => busy(btn, async () => { const d = await post("/api/models/query", { provider_id: btn.dataset.id }); await after(`连接正常，模型 ${(d.models || []).length} 个`); }),
    "model-del": (btn) => busy(btn, async () => {
      if (!confirm(`删除模型接入 ${btn.dataset.id}？删了机器人就用不了这个模型了。`)) return;
      await del("/api/models/by-id?provider_id=" + encodeURIComponent(btn.dataset.id));
      await after("模型接入已删除");
    }),
    "add-provider": (btn) => busy(btn, async () => {
      const providerId = val("#m-id").trim();
      if (!providerId) throw new Error("先填供应商 ID");
      await post("/api/models", {
        template: val("#m-template"),
        provider_id: providerId,
        model: val("#m-model"),
        api_base: val("#m-base"),
        api_key: val("#m-key"),
        timeout: num(val("#m-timeout"), 120),
        enabled: on("#m-enabled")
      });
      await after("模型接入已添加");
    }),
    "model-use-template": (btn) => {
      const sel = document.querySelector("#m-template");
      if (sel) { sel.value = btn.dataset.name; toast(`已选中模板 ${btn.dataset.name}`); }
    },

    /* ---- 管理员 / 申请 ---- */
    "admin-add": (btn) => busy(btn, async () => {
      const id = val("#admin-new").trim();
      if (!id) throw new Error("先填 QQ 号");
      await post("/api/admins", { id });
      await after("管理员已添加");
    }),
    "admin-del": (btn) => busy(btn, async () => {
      if (!confirm(`移除管理员 ${btn.dataset.id}？`)) return;
      await del("/api/admins?id=" + encodeURIComponent(btn.dataset.id));
      await after("已移除");
    }),
    "gadm-save": (btn) => busy(btn, async () => {
      await put("/api/group-admin/settings", { settings: { enabled: on("#gadm-enabled") } });
      await after("群管权限已保存");
    }),
    "ga-approve": (btn) => busy(btn, async () => { await post("/api/group-approve/approve-all"); await after("已执行"); }),
    "fa-approve": (btn) => busy(btn, async () => { await post("/api/friend-approve/approve-all"); await after("已执行"); }),
    "ga-save": (btn) => busy(btn, async () => {
      const live = (await api("/api/group-approve")).settings || {};
      await put("/api/group-approve/settings", { settings: { ...live, enabled: on("#ga-enabled"), delay_seconds: num(val("#ga-delay"), live.delay_seconds) } });
      await after("入群设置已保存");
    }),
    "fa-save": (btn) => busy(btn, async () => {
      const live = (await api("/api/friend-approve")).settings || {};
      await put("/api/friend-approve/settings", { settings: { ...live, enabled: on("#fa-enabled"), delay_seconds: num(val("#fa-delay"), live.delay_seconds) } });
      await after("好友设置已保存");
    })
  };

  window.QQAIACT = {
    toast,
    has: (name) => !!ACT[name],
    run(name, btn) {
      const fn = ACT[name];
      if (!fn) { toast("这个按钮还没接线，先用旧面板 →", true); return; }
      return fn(btn);
    }
  };

  /* ---- 凭据：显示 / 复制 ---- */
  ACT["cred-show"] = (btn) => {
    const span = btn.closest(".kv-val").querySelector(".cred-secret");
    if (!span) return;
    const shown = span.textContent !== "••••••••••••";
    span.textContent = shown ? "••••••••••••" : span.dataset.v;
    btn.textContent = shown ? "显示" : "隐藏";
  };
  ACT["cred-copy"] = (btn) => busy(btn, async () => {
    const g = (window.QQAI.credentials.groups || []).find((x) => x.name === btn.dataset.g);
    if (!g) throw new Error("没找到这组凭据，先刷新一次");
    const lines = g.rows.map(([k, v]) => `${k}：${v}`).join("\n");
    const ok = await copyText(`${g.name}\n${lines}`);
    if (!ok) throw new Error("复制失败，浏览器不允许访问剪贴板");
    toast("已复制这一组凭据");
  });

  /* ---- 运行日志：拉取 ---- */
  window.QQAI_LOG_LOAD = () => busy(null, async () => {
    const L = window.QQAI_LOG || (window.QQAI_LOG = { svc: "astrbot" });
    const view = document.getElementById("log-view");
    const meta = document.getElementById("log-meta");
    if (!view) return;
    if (meta) meta.textContent = "拉取中…";
    const r = await fetch(`/api/logs?service=${encodeURIComponent(L.svc)}&lines=220`, { cache: "no-store" });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.ok === false) throw new Error(d.error || `HTTP ${r.status}`);
    view.textContent = d.content || "(空)";
    if (meta) meta.textContent = `已拉取 ${L.svc === "astrbot" ? "AstrBot" : "SnowLuma"} 最近 ${(d.lines || 0)} 行 · ${new Date().toLocaleTimeString("zh-CN", { hour12: false })}`;
  });
  ACT["log-load"] = () => window.QQAI_LOG_LOAD();

  document.addEventListener("change", (e) => {
    if (e.target.id !== "log-auto") return;
    const L = window.QQAI_LOG || (window.QQAI_LOG = { svc: "astrbot" });
    L.auto = e.target.checked;
    clearInterval(L.timer);
    if (L.auto) {
      L.timer = setInterval(() => { if (document.getElementById("log-view")) window.QQAI_LOG_LOAD(); else clearInterval(L.timer); }, 5000);
      window.QQAI_LOG_LOAD();
    }
    toast(L.auto ? "自动刷新已开启，每 5 秒拉一次" : "自动刷新已关闭");
  });

  document.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-do]");
    if (!btn) return;
    e.preventDefault();
    window.QQAIACT.run(btn.dataset.do, btn);
  });
})();
