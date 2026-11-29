/* QQAI Control — 原型视图
   每个视图回答一个问题，标题行的那句话就是答案。数据来自 assets/data.js。 */
(function () {
  const D = window.QQAI;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const nf = (n) => new Intl.NumberFormat("zh-CN").format(n);
  const hhmm = (m) => `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(Math.round(m % 60)).padStart(2, "0")}`; // taste-skill-ignore: 时间，不是编号
  const pct = (v, of) => Math.max(0, Math.min(100, (v / (of || 1)) * 100));

  const icon = (id, cls) => `<svg${cls ? ` class="${cls}"` : ""} aria-hidden="true"><use href="#i-${id}"></use></svg>`;
  const sw = (on, label, id) => `<input class="switch" type="checkbox" role="switch"${id ? ` id="${id}"` : ""} aria-label="${esc(label)}"${on ? " checked" : ""}>`;
  const pill = (tone, text) => `<span class="pill${tone ? " " + tone : ""}">${esc(text)}</span>`;

  const titleRow = (title, sub, actions) => `
    <div class="title-row">
      <div>
        <h1>${esc(title)}</h1>
        ${sub ? `<p class="sub">${sub}</p>` : ""}
      </div>
      <div class="title-actions">${actions || ""}</div>
    </div>`;

  const stampNow = () => `<span class="meta">数据 ${esc(D.asOf)}</span>`;
  const refresh = `<button class="btn" data-do="refresh">${icon("refresh")}<span>刷新</span></button>`;

  /* ---------------- 运行总览 ---------------- */
  function overview() {
    const day = D.day;
    const nowMin = 16 * 60 + 31;
    const guides = [1, 2, 3, 4, 5].map((k) => `<i class="lane-grid" style="left:${(k / 6) * 100}%"></i>`).join("");
    const lanes = day.lanes.map((l) => {
      const marks = (l.marks || []).map((m) => {
        const tone = m.tone === "hue" ? " hue" : m.tone === "ink" ? " ink" : m.tone === "neg" ? " neg" : "";
        const w = Math.max(0.35, (m.w / 1440) * 100);
        return `<i class="lane-mark${tone}" style="left:${pct(m.at, 1440)}%;width:${w}%" title="${hhmm(m.at)}"></i>`;
      }).join("");
      const spans = (l.spans || []).map((s) => `<i class="lane-mark" style="left:${pct(s.from, 1440)}%;width:${pct(s.to - s.from, 1440)}%;opacity:.35"></i>`).join("");
      const future = l.future ? `<i class="lane-mark future" style="left:${pct(l.future.at, 1440)}%;width:${Math.max(0.5, (l.future.w / 1440) * 100)}%" title="计划 ${hhmm(l.future.at)}"></i>` : "";
      return `
        <div class="lane">
          <div class="lane-name"><b>${esc(l.name)}</b><span title="${esc(l.note)}">${esc(l.note)}</span></div>
          <div class="lane-track">${guides}${spans}${marks}${future}<i class="lane-now" style="left:${pct(nowMin, 1440)}%"></i></div>
        </div>`;
    }).join("");

    const legend = day.legend.map((g) => `<span><i class="${g.tone}"></i>${esc(g.label)}</span>`).join("");

    const services = D.services.map((s) => `
      <div class="cell">
        <div class="cell-label">${esc(s.name)} ${pill(s.ok ? "pos" : "neg", s.ok ? "正常" : "异常")}</div>
        <div class="cell-value">${s.latency}<small>ms</small></div>
        <div class="cell-note">${esc(s.note)} · ${esc(s.since ? "容器 " + s.container + " " + s.since : "容器直连")}</div>
      </div>`).join("");

    const queue = D.queue.map((q) => `
      <div class="todo-item">
        <div class="todo-text">
          <strong>${esc(q.title)}</strong> ${q.level === "neg" ? pill("neg", "失败") : ""}
          <p>${esc(q.detail)}</p>
        </div>
        ${q.action ? `<button class="btn sm" data-goto="${q.view}">${esc(q.action)}</button>` : `<span class="todo-clear">无需处理</span>`}
      </div>`).join("");

    const k = D.kpis;
    const kpis = [
      { label: "在线 QQ", value: k.accounts.on, small: `/ ${k.accounts.total}`, note: "OneBot 已连接" },
      { label: "群会话", value: k.sessions, small: "个", note: "全部跟随默认人格" },
      { label: "长期记忆", value: nf(k.memories.total), small: `条 / 上限 ${k.memories.limit}`, note: `今天写入 ${k.memories.today} 条` },
      { label: "空间说说", value: k.qzone.today, small: `/ ${k.qzone.limit} 条`, note: `下一条 ${k.qzone.next}` },
      { label: "今日点赞", value: k.likes.today, small: "位", note: `剩 ${k.likes.remaining} 位好友` }
    ].map((x) => `
      <div class="cell">
        <div class="cell-label">${esc(x.label)}</div>
        <div class="cell-value">${x.value}<small>${esc(x.small)}</small></div>
        <div class="cell-note">${esc(x.note)}</div>
      </div>`).join("");

    const events = D.recentEvents.map((e) => `
      <li class="row">
        <span class="mono" style="color:var(--muted);flex:none">${esc(e.time)}</span>
        <span style="flex:1;min-width:0">${esc(e.text)}</span>
        ${e.level === "error" ? pill("neg", "失败") : e.level === "warn" ? pill("warn", "注意") : e.level === "ok" ? pill("pos", "完成") : ""}
      </li>`).join("");

    // 标题行那句话直接由实时数据编出来，不写死
    const subline = (() => {
      const k = D.kpis || {};
      const bad = (D.queue || []).find((q) => q.level === "neg" || q.level === "warn");
      const ok = (D.services || []).filter((s) => s.ok).length;
      const bits = [];
      if (bad) bits.push(bad.title);
      bits.push(`${k.accounts ? k.accounts.on : 0} 个 QQ 在线，${ok} / ${(D.services || []).length} 个服务正常`);
      if (D.qzone && D.qzone.stats) bits.push(`空间今天已发 ${D.qzone.stats.today} / ${D.qzone.dailyLimit} 条，下一条 ${D.qzone.nextRun}`);
      return bits.join("；") + "。";
    })();
    return titleRow("运行总览", esc(subline), stampNow() + refresh) + `
      <div class="strip cols-3">${services}</div>

      <div class="grid top">
        <section class="panel col-8">
          <header>
            <h2>今天的一班</h2>
            <span class="meta">0:00 至 24:00 · 现在 ${esc(D.asOf.slice(11))}</span>
          </header>
          <div class="lanes">${lanes}</div>
          <div class="lane-axis">
            <div></div>
            <div class="axis-ticks"><span>00</span><span>04</span><span>08</span><span>12</span><span>16</span><span>20</span><span>24</span></div> <!-- taste-skill-ignore: 24 小时刻度 -->
          </div>
          <div class="lane-legend">${legend}</div>
        </section>

        <aside class="panel col-4">
          <header><h2>需要处理</h2><span class="meta">${(D.queue || []).filter((q) => q.level !== "clear").length} 条</span></header>
          <div class="todo">${queue}</div>
        </aside>
      </div>

      <div class="strip cols-5">${kpis}</div>

      <div class="grid top">
        <section class="panel col-8">
          <header>
            <h2>记忆写入 · 近 14 天</h2>
            <span class="meta">10-29 起回落到每天 12 到 15 条</span>
          </header>
          <div class="chart" id="chart-mem"></div>
        </section>
        <section class="panel col-4">
          <header><h2>最近的自动化</h2><button class="link quiet" data-goto="logs">全部日志</button></header>
          <ul class="rows">${events}</ul>
        </section>
      </div>`;
  }

  /* ---------------- 模型接入 ---------------- */
  function models() {
    const rows = D.models.providers.map((p) => `
      <tr>
        <td><span class="cell-strong mono">${esc(p.id)}</span><span class="sub">${esc(p.note)}</span></td>
        <td class="mono">${esc(p.model)}</td>
        <td class="mono hide-sm" style="color:var(--muted)">${esc(p.base)}</td>
        <td class="n mono hide-sm">${p.timeout}<span style="color:var(--muted)"> s</span></td>
        <td>${pill(p.enabled ? "pos" : "", p.enabled ? "启用" : "停用")}</td>
        <td><div class="row-actions"><button class="link quiet" data-do="model-test" data-id="${esc(p.id)}">测试</button><button class="link quiet" data-do="model-ping" data-id="${esc(p.id)}">测连通</button><button class="link quiet" data-do="model-toggle" data-id="${esc(p.id)}" data-on="${p.enabled ? "1" : "0"}">${p.enabled ? "停用" : "启用"}</button><button class="link quiet" data-do="model-del" data-id="${esc(p.id)}" style="color:var(--negative)">删除</button></div></td>
      </tr>`).join("");

    const tpl = D.models.templates.slice(0, 6).map((name) => `
      <li class="row"><span style="flex:1">${esc(name)}</span><button class="link quiet" data-do="model-use-template" data-name="${esc(name)}">用这个模板</button></li>`).join("");

    const onCount = D.models.providers.filter((p) => p.enabled).length;
    const main = D.models.providers[0];
    const sub = D.models.providers.length
      ? `${D.models.providers.length} 个接入，${onCount} 个启用${main ? `：主模型 <span class="mono">${esc(main.model)}</span>` : ""}，都走同一台中转。`
      : "还没有接入，先用右下角的模板加一个。";

    return titleRow("模型接入", sub,
      `<button class="btn primary" data-do="add-provider">添加接入</button>`) + `
      <section class="panel">
        <header><h2>已接入的提供方</h2><span class="meta">${D.models.providers.length} 个</span></header>
        <div class="table-wrap">
          <table>
            <thead><tr><th>名称</th><th>模型</th><th>接口地址</th><th class="n">超时</th><th>状态</th><th></th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </section>

      <div class="grid top">
        <section class="panel col-7">
          <header><h2>接入模板</h2><span class="meta">共 ${D.models.templateTotal} 个，列出常用的 6 个</span></header>
          <ul class="rows">${tpl}</ul>
        </section>
        <section class="panel col-5">
          <header><h2>新接入</h2><span class="meta">填完立即生效</span></header>
          <div class="setting-body">
            <div class="field"><label for="m-template">模板</label><select class="input" id="m-template">${D.models.templates.map((t) => `<option>${esc(t)}</option>`).join("")}</select></div>
            <div class="field"><label for="m-id">供应商 ID</label><input class="input" id="m-id" placeholder="例如 deepseek-main"></div>
            <div class="field"><label for="m-model">模型名</label><input class="input" id="m-model" placeholder="例如 cn:deepseek-v4.1-flash"></div>
            <div class="field"><label for="m-base">API Base</label><input class="input" id="m-base" placeholder="https://api.deepseek.com/v1"></div>
            <div class="field"><label for="m-key">API Key</label><input class="input" id="m-key" type="password" placeholder="留空则使用模板默认值"></div>
            <div class="field"><label for="m-timeout">超时 / 秒</label><input class="input mono" id="m-timeout" value="120" inputmode="numeric"></div>
            <div class="inline">
              <label class="inline" style="gap:8px">${sw(true, "添加后立即启用", "m-enabled")} 添加后立即启用</label>
              <span class="spacer" style="flex:1"></span>
              <button class="btn primary" data-do="add-provider">添加接入</button>
            </div>
          </div>
        </section>
      </div>`;
  }

  /* ---------------- 人格 ---------------- */
  const personaState = () => (window.QQAI_PERSONA = window.QQAI_PERSONA || { mode: "edit", id: "" });

  function personas() {
    const PERSONA = personaState();
    const P = D.personas;
    const active = P.items.find((p) => p.id === P.active) || P.items[0];
    const editing = PERSONA.mode === "new"
      ? { id: "", chars: 0, used: 0, updated: "—", prompt: "", error: "", beginDialogs: "[]", sort: 0 }
      : (P.items.find((p) => p.id === PERSONA.id) || active);

    const rows = P.items.map((p) => `
      <tr${p.id === P.active ? ' aria-selected="true"' : ""}>
        <td><span class="cell-strong">${esc(p.id)}</span>${p.role ? `<span class="sub">${esc(p.role)}</span>` : ""}</td>
        <td class="n mono hide-sm">${p.chars}</td>
        <td class="n mono">${p.used}</td>
        <td class="mono hide-sm" style="color:var(--muted)">${esc(p.updated)}</td>
        <td>${p.id === P.active ? pill("pos", "生效中") : `<button class="pill-btn" data-do="persona-default" data-id="${esc(p.id)}" title="设为默认">${pill("", "未使用")}</button>`}</td>
        <td><div class="row-actions">
          <button class="link quiet" data-do="persona-edit" data-id="${esc(p.id)}">编辑</button>
          <button class="link quiet" data-do="persona-del" data-id="${esc(p.id)}" style="color:var(--negative)">删除</button>
        </div></td>
      </tr>`).join("");

    return titleRow("人格",
      `${P.items.length} 个人格，默认「${esc(P.active)}」；${P.sessions.total} 个会话，${P.sessions.following} 个跟随默认，${P.sessions.overridden} 个单独指定。`,
      `<button class="btn" data-do="persona-cache">清理人格缓存</button><button class="btn primary" data-do="persona-new">新建人格</button>`) + `
      <div class="grid top">
        <section class="panel col-5">
          <header><h2>人格列表</h2><span class="meta">点「未使用」立即切为默认</span></header>
          <div class="table-wrap">
            <table>
              <thead><tr><th>人格 ID</th><th class="n hide-sm">提示词</th><th class="n">会话</th><th class="hide-sm">更新</th><th>状态</th><th></th></tr></thead>
              <tbody>${rows}</tbody>
            </table>
          </div>
          <div class="kv" style="margin-top:14px;border-top:1px solid var(--rule)"><div class="kv-row"><div class="kv-key">跟随默认人格</div><div class="kv-val mono">${P.sessions.following} / ${P.sessions.total} 个会话</div></div><div class="kv-row"><div class="kv-key">会话级覆盖</div><div class="kv-val mono">${P.sessions.overridden} 个</div></div><div class="kv-row"><div class="kv-key">最近一个会话</div><div class="kv-val">${esc(P.sessions.latest)}</div></div></div>
        </section>

        <section class="panel col-7">
          <header>
            <h2>${PERSONA.mode === "new" ? "新建人格" : esc(editing.id) + " · 编辑"}</h2>
            <span class="meta">${PERSONA.mode === "new" ? "填完保存即创建" : editing.chars + " 字 · 更新于 " + esc(editing.updated)}</span>
          </header>
          <div class="setting-body">
            <div class="field">
              <label for="p-id">人格 ID</label>
              <input class="input mono" id="p-id" value="${esc(editing.id)}" placeholder="例如 qq-default" ${PERSONA.mode === "new" ? "" : "readonly"}>
              <div class="hint">${PERSONA.mode === "new" ? "创建后不可改，建议用英文 / 数字 / 短横线" : "已有的人格 ID 不可修改"}</div>
            </div>
            <div class="field">
              <label for="p-prompt">系统提示词</label>
              <textarea class="input" id="p-prompt" rows="9">${esc(editing.prompt)}</textarea>
              <div class="hint">定义身份、语气、边界与行为方式。默认人格的改动作用于全部会话。</div>
            </div>
            <div class="grid" style="gap:16px">
              <div class="field col-6"><label for="p-err">自定义错误回复</label><input class="input" id="p-err" value="${esc(editing.error)}"></div>
              <div class="field col-4"><label for="p-sort">排序号</label><input class="input mono" id="p-sort" value="${Number(editing.sort || 0)}" inputmode="numeric"><span class="hint">数字越小越靠前</span></div>
              <div class="field col-8"><label for="p-dialog">预设对话 / JSON</label><input class="input" id="p-dialog" placeholder="可选" value="${esc(editing.beginDialogs || "[]")}"></div>
            </div>
            <div class="inline" style="justify-content:flex-end">
              <button class="btn ghost" data-do="persona-new">取消 / 新建</button>
              <button class="btn primary" data-do="persona-save" data-id="${esc(editing.id)}">${PERSONA.mode === "new" ? "创建人格" : "保存修改"}</button>
            </div>
          </div>
        </section>
      </div>`;
  }

  /* ---------------- 记忆 ---------------- */
  const MEM = (window.QQAI_MEM = window.QQAI_MEM || { tab: "all", q: "", tag: "", sel: 1, page: 0 });
  MEM.tab = MEM.tab || "all"; MEM.q = MEM.q || ""; MEM.tag = MEM.tag || "";
  MEM.sel = MEM.sel == null ? 1 : MEM.sel; MEM.page = MEM.page || 0;
  if (!(MEM.checked instanceof Set)) MEM.checked = new Set();
  const SRC = { auto: "自动提炼", qzone: "空间说说", house: "她的家" };

  function memFiltered() {
    const M = D.memories;
    const q = (MEM.q || "").trim().toLowerCase();
    return M.rows.filter((r) => {
      if (MEM.tab === "auto" && r.source !== "auto") return false;
      if (MEM.tab === "qzone" && r.source !== "qzone") return false;
      if (MEM.tab === "house" && r.source !== "house") return false;
      if (MEM.tab === "off" && r.on) return false;
      if (MEM.tag && !r.tags.includes(MEM.tag)) return false;
      if (q) {
        const hay = (r.title + " " + r.content + " " + r.tags.join(" ") + " " + (r.reason || "") + " " + (r.ses || "") + " " + (r.user || "") + " " + (r.userName || "")).toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  const MEM_PAGE = 8;

  /* 当前页：把过滤后的结果切成一页 8 条 */
  function memPage() {
    const all = memFiltered();
    const pages = Math.max(1, Math.ceil(all.length / MEM_PAGE));
    const page = Math.min(Math.max(0, MEM.page || 0), pages - 1);
    const from = page * MEM_PAGE;
    const slice = all.slice(from, from + MEM_PAGE);
    return { all, pages, page, from, to: from + slice.length, slice };
  }

  function memListHtml() {
    const { slice: list } = memPage();
    if (!list.length) return `<div class="empty">这个筛选下没有记忆。换个标签，或清空搜索。</div>`;
    return list.map((r) => {
      const sel = r.id === MEM.sel;
      return `
        <div class="mem-row" data-mem-row="${r.id}" role="button" tabindex="0" aria-selected="${sel}">
          <span class="mem-check"><input type="checkbox" data-mem-check="${esc(r.uid || String(r.id))}"${MEM.checked.has(String(r.uid || r.id)) ? " checked" : ""} aria-label="选中这条记忆"></span>
          <span class="mem-line">
            <b>${esc(r.title)}</b>
            ${r.tags.slice(0, 2).map((t) => `<span class="tag">${esc(t)}</span>`).join("")}
            ${r.userName ? `<span class="tag who">${esc(r.userName)}</span>` : ""}
            ${r.on ? "" : `<span class="pill">已停用</span>`}
          </span>
          <span class="mem-time mono">${esc(r.created)}</span>
          <span class="mem-preview">${esc(r.content)}</span>
        </div>`;
    }).join("");
  }

  function memCountText() {
    const { all, from, to } = memPage();
    if (!all.length) return "0 条";
    return `第 ${from + 1}–${to} 条 / 共 ${nf(all.length)} 条`;
  }

  window.QQAI_MEM_LIST = function (root) {
    const { page, pages } = memPage();
    const l = root.querySelector("#mem-list");
    if (l) l.innerHTML = memListHtml();
    const c = root.querySelector("#mem-count");
    if (c) c.textContent = memCountText();
    const pg = root.querySelector("#mem-pager");
    if (pg) pg.textContent = `第 ${page + 1} / ${pages} 页`;
    const prev = root.querySelector('[data-mem-page="prev"]');
    if (prev) prev.disabled = page === 0;
    const next = root.querySelector('[data-mem-page="next"]');
    if (next) next.disabled = page >= pages - 1;
  };

  function memories() {
    const M = D.memories;
    const list = memFiltered();
    const isNew = false;
    if (list.length && !list.some((r) => r.id === MEM.sel)) MEM.sel = list[0].id;
    const pager = memPage();
    if (MEM.page !== pager.page) MEM.page = pager.page;
    const cur = M.rows.find((r) => r.id === MEM.sel) || list[0] || M.rows[0];

    const tabDefs = [["all", "全部", M.total], ["auto", "自动提炼", M.sources.auto], ["qzone", "空间说说", M.sources.qzone], ["house", "她的家", M.sources.house || 0], ["off", "已停用", M.total - M.enabled]];
    const tabs = tabDefs.map(([key, label, n]) =>
      `<button data-mem-tab="${key}" aria-selected="${MEM.tab === key}">${label}<span class="count">${n}</span></button>`).join("");

    const facets = M.tags.map(([t, n]) =>
      `<button class="chip-btn" data-mem-tag="${esc(t)}" aria-pressed="${MEM.tag === t}">${esc(t)}<b>${n}</b></button>`).join("");

    const strip = [
      { label: "记忆条数", value: nf(M.total), small: `/ ${M.auto.maxItems} 条`, note: "超限只删最旧的临时记忆" },
      { label: "今天写入", value: M.today, small: "条", note: "09:02 起，最后一条 16:28" },
      { label: "自动提炼", value: M.sources.auto, small: "条", note: `每 ${M.auto.everyTurns} 轮一次 · 冷却 ${M.auto.cooldown} 分钟` },
      { label: "已停用", value: M.total - M.enabled, small: "条", note: "留在库里，不参与对话" }
    ].map((x) => `
      <div class="cell">
        <div class="cell-label">${esc(x.label)}</div>
        <div class="cell-value">${x.value}<small>${esc(x.small)}</small></div>
        <div class="cell-note">${esc(x.note)}</div>
      </div>`).join("");

    return titleRow("记忆",
      `${nf(M.total)} 条，${M.enabled} 条参与对话；今天自动写入 ${M.today} 条，最近一条 ${M.rows[0] ? M.rows[0].created : "—"} 记下。`,
      `<button class="btn" data-do="mem-backfill">同步空间说说</button>`) + `
      <div class="strip cols-4">${strip}</div>

      <div class="grid">
        <section class="panel col-7">
          <div class="tabs" role="tablist">${tabs}</div>
          <div class="toolbar">
            <input class="input search" id="mem-q" value="${esc(MEM.q)}" placeholder="搜索标题 / 正文 / 标签 / 来源 / 发言人" aria-label="搜索记忆">
            <span class="spacer"></span>
            <span class="meta" id="mem-count">${memCountText()}</span>
          </div>
          <div class="facet-row">
            ${MEM.tag ? `<button class="chip-btn" data-mem-tag="" aria-pressed="true">全部标签<b>×</b></button>` : ""}
            ${facets}
          </div>
          <div class="mem-list" id="mem-list">${memListHtml()}</div>
          <div class="toolbar" style="margin-top:12px">
            <span class="meta" id="mem-pager">第 ${memPage().page + 1} / ${memPage().pages} 页</span>
            <span class="spacer"></span>
            <button class="btn sm" data-mem-page="prev"${memPage().page === 0 ? " disabled" : ""}>上一页</button>
            <button class="btn sm" data-mem-page="next"${memPage().page >= memPage().pages - 1 ? " disabled" : ""}>下一页</button>
          </div>
          <div class="toolbar" style="margin-top:2px">
            <span class="meta">已勾选 ${MEM.checked.size} 条</span>
            <span class="spacer"></span>
            <button class="btn sm" data-do="mem-page-all">全选本页</button>
            <button class="btn sm" data-do="mem-bulk" data-on="1">启用选中</button>
            <button class="btn sm" data-do="mem-bulk" data-on="0">停用选中</button>
          </div>
        </section>

        <aside class="panel col-5 detail-panel">
          <header>
            <h2>${esc(cur.title)}</h2>
            <span class="pill">${esc(SRC[cur.source] || "自动提炼")}</span>
          </header>
          <div class="setting-body">
            ${isNew ? "" : `
            <div class="inline" style="justify-content:space-between">
              <div><strong style="font-weight:500">参与后续对话</strong><div class="hint">关掉仍在库里，只是不再进上下文</div></div>
              ${sw(cur.on, "参与后续对话").replace('class="switch"', 'class="switch" data-do="mem-toggle" data-uid="' + (cur.uid || "") + '" data-on="' + (cur.on ? "1" : "0") + '"')}
            </div>`}
            <div class="field">
              <label for="mem-title">标题</label>
              <input class="input" id="mem-title" value="${esc(cur.title)}" placeholder="便于识别的标题">
            </div>
            <div class="field">
              <label for="mem-body">内容</label>
              <textarea class="input" id="mem-body" rows="5">${esc(cur.content)}</textarea>
              <span class="hint">${isNew ? "写入希望机器人长期记住的事实或规则" : cur.content.length + " 字 · 改完点「保存这条」才生效"}</span>
            </div>
            ${isNew ? `
            <div class="field">
              <label for="mem-tags">标签</label>
              <input class="input" id="mem-tags" value="" placeholder="逗号分隔，可不填">
              <span class="hint">最多 12 个</span>
            </div>` : `
            <div class="field">
              <label for="mem-tags">标签</label>
              <input class="input" id="mem-tags" value="${esc(cur.tags.join("，"))}" placeholder="逗号分隔，例如：称呼，游戏">
              <span class="hint">逗号分隔，保存这条时一并写入，最多 12 个</span>
            </div>
            <div class="kv kv-detail">
              <div class="kv-row">
                <div class="kv-key">从哪儿来</div>
                <div class="kv-val">${cur.ses ? esc(cur.ses) : esc(SRC[cur.source] === "空间说说" ? "空间说说发布记录" : SRC[cur.source] === "她的家" ? "房间事件记录" : "自动提炼")}</div>
              </div>
              <div class="kv-row">
                <div class="kv-key">归属人</div>
                <div class="kv-val">${cur.userName ? esc(cur.userName) + (cur.user ? `（${esc(cur.user)}）` : "") : "未标注 · 群公共"}</div>
              </div>
              <div class="kv-row">
                <div class="kv-key">为什么记这条</div>
                <div class="kv-val">${esc(cur.reason || "—")}</div>
              </div>
              <div class="kv-row">
                <div class="kv-key">写入 / 最近改动</div>
                <div class="kv-val mono">${esc(cur.created)}${cur.updated !== cur.created ? " → " + esc(cur.updated) : ""}</div>
              </div>
            </div>`}
            <div class="inline detail-foot" style="justify-content:space-between;margin-top:auto">
              <span class="inline" style="gap:14px"><button class="link" data-do="mem-delete" data-uid="${cur.uid || ''}" style="color:var(--negative)">删除这条</button></span>
              <span><button class="btn" data-do="mem-toggle" data-uid="${cur.uid || ''}" data-on="${cur.on ? "1" : "0"}">${cur.on ? "停用" : "启用"}</button> <button class="btn primary" data-do="mem-save" data-uid="${cur.uid || ''}" data-on="${cur.on ? "1" : "0"}">保存这条</button></span>
            </div>
          </div>
        </aside>
      </div>

      <div class="grid top">
        <section class="panel col-6">
          <header><h2>自动提炼</h2>${pill(M.auto.enabled ? "pos" : "", M.auto.enabled ? "开启" : "关闭")}</header>
          <div class="setting-body">
            <div class="inline" style="justify-content:space-between">
              <div><strong style="font-weight:500">从对话里自己记</strong><div class="hint">新记忆入库前先和相似的旧记忆比对：同一件事就更新，没新信息就丢掉</div></div>
              ${sw(M.auto.enabled, "从对话里自己记").replace('class="switch"', 'class="switch" id="mem-auto-enabled"')}
            </div>
            <div class="field"><label for="mem-provider">提炼模型</label>
              <select class="input" id="mem-provider"><option>跟随当前模型（${esc(M.auto.provider)}）</option><option>glm-5v-turbo</option></select>
            </div>
            <div class="grid" style="gap:12px">
              <div class="field col-4"><label for="mem-every">每几轮提炼</label><input class="input mono" id="mem-every" value="${M.auto.everyTurns}"></div>
              <div class="field col-4"><label for="mem-cool">冷却 / 分钟</label><input class="input mono" id="mem-cool" value="${M.auto.cooldown}"></div>
              <div class="field col-4"><label for="mem-max">上限 / 条</label><input class="input mono" id="mem-max" value="${M.auto.maxItems}"></div>
            </div>
            <div class="field">
              <label for="mem-prompt">提炼偏好（可选）</label>
              <textarea class="input" id="mem-prompt" rows="3" placeholder="例如：重点记住主人的称呼、喜好和长期项目，忽略一次性的闲聊">${esc(M.auto.prompt || "")}</textarea>
              <span class="hint">告诉提炼模型该重点记什么、忽略什么，不填就用默认规则</span>
            </div>
            <div class="limit-row">
              <div class="top-line"><span>已经用了</span><b>${nf(M.total)} / ${M.auto.maxItems}</b></div>
              <div class="track"><i style="width:${pct(M.total, M.auto.maxItems)}%"></i></div>
              <div class="top-line"><span>上次运行 ${esc(M.auto.lastRun)}，写入 ${M.auto.lastAdded} 条</span><span>超限删最旧且最久没被想起的</span></div>
              <div class="inline" style="justify-content:flex-end"><button class="btn sm" data-do="mem-auto-save">保存自动记忆设置</button></div>
            </div>
          </div>
        </section>

        <section class="panel col-6">
          <header><h2>记忆从哪儿来</h2><span class="meta">${M.sessions.length ? `最密的 ${M.sessions.length} 个会话` : "还没有按会话归属的记忆"}</span></header>
          <div class="chart" id="chart-mem-src"></div>
        </section>
      </div>

      <section class="panel">
        <header><h2>清理</h2><span class="meta">只删临时记忆，档案和她的家的回忆不动</span></header>
        <div class="grid" style="gap:var(--gap)">
          <div class="col-4">
            <h3 style="font-size:var(--fs-body);font-weight:500">清除对话缓存</h3>
            <p class="hint">下一次对话重新读库，不删任何一条记忆。</p>
            <button class="btn" data-do="mem-clear-context" style="margin-top:10px;color:var(--negative)">清除缓存</button>
          </div>
          <div class="col-4">
            <h3 style="font-size:var(--fs-body);font-weight:500">清除临时记忆</h3>
            <p class="hint">删掉自动提炼的 ${M.sources.auto} 条，档案和她的家的回忆保留。</p>
            <button class="btn" data-do="mem-purge" data-source="auto" style="margin-top:10px;color:var(--negative)">清除 ${M.sources.auto} 条</button>
          </div>
          <div class="col-4">
            <h3 style="font-size:var(--fs-body);font-weight:500">清除空间说说记忆</h3>
            <p class="hint">删掉由说说的 ${M.sources.qzone} 条，说说本身不删。</p>
            <button class="btn" data-do="mem-purge" data-source="qzone" style="margin-top:10px;color:var(--negative)">清除 ${M.sources.qzone} 条</button>
          </div>
        </div>
      </section>`;
  }

  /* ---------------- 回复设置 ---------------- */
  function settingRow(label, desc, body, pillHtml, toggle, wide) {
    return `
      <div class="setting-row${wide ? " wide" : ""}">
        <div class="setting-label">
          <h3>${esc(label)} ${pillHtml || ""}</h3>
          ${desc ? `<p>${desc}</p>` : ""}
        </div>
        ${wide ? "" : `<div class="setting-body">${body}</div>`}
        <div class="setting-toggle">${toggle || ""}</div>
      </div>`;
  }

  function replies() {
    const R = D.replies;
    R.autoSpeak = R.autoSpeak || { enabled: false, groups: [], daily_limit: 40, min_interval_minutes: 8, chat_probability: 55, idle_minutes: 5, answer_questions: true, skip_sticker: true, window_start: "08:00", window_end: "23:30", session_minutes: 5, session_max_turns: 4, question_cooldown_seconds: 15 };
    R.poke = R.poke || { enabled: true, replies: [], pokeBack: false, cooldown: 45 };
    // 群自动说话改成按群开关：群列表优先取全量群，取不到再退回管理员群
    const gaData = (D.admins && D.admins.groupApprove) || {};
    const asGroups = (gaData.allGroups && gaData.allGroups.length) ? gaData.allGroups : (gaData.groups || []);
    const asOnSet = new Set((R.autoSpeak.groups || []).map(String));
    const asOnGroups = asGroups.filter((g) => asOnSet.has(String(g.id)));
    const asPersonaMap = R.autoSpeak.personas || {};
    const asPersonaOpts = R.autoSpeak.personaOptions || [];
    const asGroupRows = asGroups.map((g) => {
      const gid = String(g.id || "");
      const cur = String(asPersonaMap[gid] || "");
      const opts = asPersonaOpts
        .map((name) => `<option value="${esc(name)}"${name === cur ? " selected" : ""}>${esc(name)}</option>`)
        .join("");
      return `
      <div class="as-line">
        <label class="as-row">
          <span class="as-text">
            <span class="as-name">${esc(g.name || g.id)}</span>
            <span class="as-sub mono">${esc(g.id)}${g.members ? " · " + nf(g.members) + " 人" : ""}</span>
          </span>
          <input class="switch" type="checkbox" role="switch" data-as-group="${esc(g.id)}" aria-label="${esc(g.name || g.id)} 自动说话"${asOnSet.has(String(g.id)) ? " checked" : ""}>
        </label>
        <select class="input as-persona" data-as-persona="${esc(gid)}" aria-label="${esc(g.name || g.id)} 人格">
          <option value=""${cur ? "" : " selected"}>默认</option>${opts}
        </select>
      </div>`;
    }).join("");
    return titleRow("回复设置",
      `平时只在被 @ 或被叫到时回；开了自动说话的群，她会自己挑话接。上下文读最近 ${nf(R.context.maxMessages)} 条。`,
      `<button class="btn primary" data-do="replies-save">保存设置</button>`) + `
      <div class="grid top">
        <section class="panel col-8">
          <div class="settings">
            ${settingRow("唤醒词", "每行或逗号分隔，只在消息开头匹配。", `
              <div class="field"><input class="input" id="rep-wake" value="${esc(R.wake)}" aria-label="唤醒词"><span class="hint">当前：只有「/」开头的消息会唤醒它</span></div>`, pill(R.friendNeedsWake ? "pos" : "", R.friendNeedsWake ? "私聊也需唤醒" : "私聊免唤醒"), sw(R.friendNeedsWake, "私聊需唤醒词", "rep-friend-wake"))}

            ${settingRow("名称触发", "群消息命中机器人名字或别名时无需 @ 也可回复，逗号分隔，最多 24 个名称。", `
              <div class="field"><input class="input" id="rep-name-aliases" value="${esc(R.nameTrigger.aliases.join("，"))}" aria-label="名称与别名"><span class="hint">匹配方式：${esc(R.nameTrigger.mode)}</span></div>`, pill(R.nameTrigger.enabled ? "pos" : "", R.nameTrigger.enabled ? "开启" : "关闭"), sw(R.nameTrigger.enabled, "名称触发", "rep-name-trigger"))}

            ${settingRow("群聊上下文", "回复前读取当前群最近的消息，知道没被 @ 时大家在聊什么。", `
              <div class="inline" style="gap:16px">
                <label class="inline" style="gap:8px">最近 <input class="input sm mono" id="rep-ctx-max" style="width:76px" value="${R.context.maxMessages}" aria-label="读取最近消息条数"> 条</label>
                <label class="inline" style="gap:8px">${sw(R.context.emptyMentionContext, "空 @ 时回溯发言", "rep-ctx-empty")} 空 @ 时回溯他的发言</label>
              </div>`, pill(R.context.enabled ? "pos" : "", R.context.enabled ? "开启" : "关闭"), sw(R.context.enabled, "群聊上下文", "rep-ctx-enabled"))}

            ${settingRow("读取上下文文件", "自动读取消息或引用消息里的文本、PDF、DOCX、XLSX 附件。", `
              <div class="inline" style="gap:16px">
                <label class="inline" style="gap:8px">单个上限 <input class="input sm mono" id="rep-file-size" style="width:64px" value="${R.context.maxFileSizeMb}" aria-label="单个文件大小上限"> MB</label>
                <label class="inline" style="gap:8px">每次最多 <input class="input sm mono" id="rep-file-count" style="width:56px" value="${R.context.maxFiles}" aria-label="每次最多读取附件"> 个</label>
                <span class="meta">支持 ${R.context.exts} 种扩展名</span>
              </div>`, pill(R.context.readFiles ? "pos" : "", R.context.readFiles ? "开启" : "关闭"), sw(R.context.readFiles, "读取上下文文件", "rep-file-enabled"))}

            ${settingRow("识别图片内容", "先用视觉模型把图片转成文字描述，再交给主模型。", `
              <select class="input" id="rep-image-provider" aria-label="图片识别模型" style="width:240px"><option>${esc(R.image.provider)}</option><option>glm-5v</option></select>
              `, pill(R.image.enabled ? "pos" : "", R.image.enabled ? "开启" : "关闭"), sw(R.image.enabled, "识别图片内容", "rep-image-enabled"))}

            ${settingRow("空 @ 等待", "群里有人只 @ 机器人不说话时，先等几秒看有没有后续消息。", `
              <div class="inline" style="gap:16px">
                <label class="inline" style="gap:8px">${sw(R.emptyMentionWait, "空 @ 等待", "rep-empty-wait")} 开启等待</label>
                <label class="inline" style="gap:8px">${sw(R.emptyWaitReply, "空 @ 也回一句", "rep-empty-reply")} 无后续也回复</label>
              </div>`)}

            ${settingRow("回复前缀", "每条回复前附加的固定文字，留空则不加。", `
              <div class="field"><input class="input" id="rep-prefix" value="${esc(R.prefix)}" aria-label="回复前缀"></div>`)}

            ${settingRow("读取网页链接", "消息里的网页链接自动抓标题和正文给模型参考。", `
              <div class="inline" style="gap:16px">
                <label class="inline" style="gap:8px">${sw(R.context.readWeb, "读网页", "rep-read-web")} 自动读取</label>
                <label class="inline" style="gap:8px">允许的附件扩展名 <input class="input sm mono" id="rep-exts" style="width:180px" value="${esc((R.context.extList || []).join(", "))}"></label>
              </div>`, pill(R.context.readWeb ? "pos" : "", R.context.readWeb ? "开启" : "关闭"))}

            ${settingRow("名称匹配方式", "群消息里触发名称匹配的位置。", `
              <select class="input" id="rep-match-mode" aria-label="名称匹配方式" style="width:200px">
                <option value="any"${R.nameTrigger.modeRaw !== "start" ? " selected" : ""}>消息任意位置</option>
                <option value="start"${R.nameTrigger.modeRaw === "start" ? " selected" : ""}>仅消息开头</option>
              </select>`, pill(R.nameTrigger.enabled ? "pos" : "", R.nameTrigger.enabled ? "开启" : "关闭"))}

            ${settingRow("图片提示词", "视觉模型描述图片时用的指令。", `
              <div class="field"><textarea class="input" id="rep-image-prompt" rows="4" aria-label="图片识别提示词">${esc(R.image.prompt)}</textarea></div>`)}

            ${settingRow("回复时附加动作", "群聊回复前插入 @，或引用用户刚发的消息。", `
              <div class="inline" style="gap:24px">
                <label class="inline" style="gap:8px">${sw(R.replyMention, "回复时 @ 发送人", "rep-mention")} @ 发送人</label>
                <label class="inline" style="gap:8px">${sw(R.replyQuote, "引用触发消息", "rep-quote")} 引用触发消息</label>
                <label class="inline" style="gap:8px">${sw(R.ignoreAtAll, "忽略 @全体成员", "rep-ignore-atall")} 忽略 @全体成员</label>
              </div>`)}

            ${settingRow("被戳一戳", "有人戳她时从下面随机挑一句回，走固定短句不走模型。", `
              <div class="field">
                <textarea class="input" id="rep-poke-replies" rows="5" placeholder="每行一句；留空就用内置的几句">${esc((R.poke.replies || []).join("\n"))}</textarea>
                <span class="hint">每行一条，最多 20 条，单条 80 字以内；留空回落到内置默认文案</span>
              </div>
              <div class="inline" style="gap:24px;flex-wrap:wrap">
                <label class="inline" style="gap:8px">${sw(R.poke.pokeBack, "被戳后戳回去", "rep-poke-back")} 被戳后戳回去</label>
                <label class="inline" style="gap:8px">同一个人冷却 <input class="input sm mono" id="rep-poke-cooldown" style="width:64px" value="${R.poke.cooldown}" aria-label="戳一戳冷却秒数"> 秒</label>
              </div>`, pill(R.poke.enabled ? "pos" : "", R.poke.enabled ? "开启" : "关闭"), sw(R.poke.enabled, "被戳一戳回一句", "rep-poke-enabled"))}
          </div>
        </section>

        <aside class="col-4 stack">
          <section class="panel">
            <header>
              <h2>群自动说话</h2>
              <span class="inline" style="gap:8px">${pill(asOnGroups.length ? "pos" : "", asOnGroups.length ? asOnGroups.length + " 个群开启" : "全部关闭")}<button class="btn ghost sm" data-do="as-refresh-groups" title="重新拉取机器人所在群与最新群名">刷新群列表</button></span>
            </header>
            <div class="setting-body">
              <p class="hint as-note">开了的群，没人叫她时也会挑着接；没开的群只有 @ 或叫名字才回。改完点上方「保存设置」生效。</p>

              <div class="as-list">
                ${asGroupRows || '<div class="hint" style="padding:8px 0">还没拿到群列表，点右上角「刷新群列表」重试。</div>'}
              </div>

              <div class="grid" style="gap:14px">
                <div class="field col-6"><label for="as-daily">每群每天最多 / 条</label><input class="input mono" id="as-daily" value="${R.autoSpeak.daily_limit}"><span class="hint">说满这个数就先停，防刷屏，也少烧点积分</span></div>
                <div class="field col-6"><label for="as-gap">闲聊最小间隔 / 分钟</label><input class="input mono" id="as-gap" value="${R.autoSpeak.min_interval_minutes}"><span class="hint">两回闲聊之间至少隔这么久</span></div>
                <div class="field col-6"><label for="as-prob">插话概率 / %</label><input class="input mono" id="as-prob" value="${R.autoSpeak.chat_probability}"><span class="hint">隔够了也不一定接，按这个概率掷一次</span></div>
                <div class="field col-6"><label for="as-idle">活跃门槛 / 分钟</label><input class="input mono" id="as-idle" value="${R.autoSpeak.idle_minutes}"><span class="hint">这段时间里消息少于 2 条，她一般不插嘴</span></div>
                <div class="field col-6"><label for="as-win">生效时段（起-止）</label><input class="input mono" id="as-win" value="${R.autoSpeak.window_start}-${R.autoSpeak.window_end}"><span class="hint">只在这个区间里开口，夜里不冒头</span></div>
                <div class="field col-6"><label>有人提问</label><label class="as-toggle">${sw(R.autoSpeak.answer_questions, "有人提问就接", "as-answer")}<span>看到提问会接，不保证每次都答</span></label></div>
                <div class="field col-6"><label>纯表情包</label><label class="as-toggle">${sw(R.autoSpeak.skip_sticker, "纯表情包不接话", "as-sticker")}<span>不接话</span></label></div>
                <div class="field col-6"><label for="as-qcool">提问冷却 / 秒</label><input class="input mono" id="as-qcool" value="${R.autoSpeak.question_cooldown_seconds}"><span class="hint">两次答问之间至少隔这么久，免得一个问题连发几条</span></div>
                <div class="field col-6"><label for="as-sess">连聊窗口 / 分钟</label><input class="input mono" id="as-sess" value="${R.autoSpeak.session_minutes}"><span class="hint">她接话后这段时间，群里接着说都不用再 @</span></div>
                <div class="field col-6"><label for="as-turns">窗口内最多接 / 句</label><input class="input mono" id="as-turns" value="${R.autoSpeak.session_max_turns}"><span class="hint">连到这么多句就收住，退回上面的间隔</span></div>
              </div>
            </div>
          </section>
          <section class="panel">
            <header>
              <h2>自动找好友聊天</h2>
              <span class="inline" style="gap:10px">${pill(R.autoChat.enabled ? "pos" : "", R.autoChat.enabled ? "开启" : "关闭")}<button class="btn sm" data-do="ac-run">立即联系一位好友</button><button class="btn sm" data-do="ac-refresh-time">重排时间</button></span>
            </header>
            <div class="setting-body">
              <div class="inline" style="justify-content:space-between">
                <div><strong style="font-weight:500">到达时间随机挑一位好友</strong><div class="hint">从「上次对话超过 ${R.autoChat.idle} 分钟」的好友里挑，未聊过的优先</div></div>
                ${sw(R.autoChat.enabled, "自动找好友聊天", "ac-enabled")}
              </div>
              <div class="grid" style="gap:12px">
                <div class="field col-6"><label for="ac-daily">每天最多</label><input class="input mono" id="ac-daily" value="${R.autoChat.daily}"></div>
                <div class="field col-6"><label for="ac-gap">最小间隔 / 分钟</label><input class="input mono" id="ac-gap" value="${R.autoChat.interval}"></div>
                <div class="field col-6"><label for="ac-idle">算「太久没聊」/ 分钟</label><input class="input mono" id="ac-idle" value="${R.autoChat.idle}"></div>
                <div class="field col-6"><label for="ac-provider">生成模型（留空跟随当前）</label><input class="input mono" id="ac-provider" value="${esc(R.autoChat.provider || "")}" placeholder="例如 cn:deepseek-v4.1-flash"></div>
              </div>
              <div class="field"><label for="ac-win">时段</label><input class="input mono" id="ac-win" value="${esc(R.autoChat.window)}"></div>
              <div class="field"><label for="ac-prompt">开口提示词模板</label><textarea class="input" id="ac-prompt" rows="3" placeholder="留空用内置默认；{name} 会替换成好友昵称">${esc(R.autoChat.promptTemplate || "")}</textarea></div>
              <div class="inline" style="justify-content:space-between">
                <div><strong style="font-weight:500">带记忆主动开口</strong><div class="hint">联系前读取共同记忆，开口更自然</div></div>
                ${sw(R.autoChat.memory !== false, "带记忆主动开口", "ac-memory")}
              </div>
              <p class="hint" style="color:var(--muted);font-size:var(--fs-small)">下一次：${esc(R.autoChat.next || "—")} · 上次：${esc(R.autoChat.last)}</p>
              <div class="inline" style="justify-content:flex-end"><button class="btn" data-do="auto-chat-save">保存主动聊天</button></div>
            </div>
          </section>
          <section class="panel">
            <header><h2>当前生效的组合</h2></header>
            <div class="kv">
              <div class="kv-row"><div class="kv-key"><b>唤醒</b>「${esc(R.wake)}」开头${R.friendNeedsWake ? "，私聊也需唤醒" : "，私聊免唤醒"}</div><div class="kv-val">${pill(R.friendNeedsWake ? "" : "pos", R.friendNeedsWake ? "私聊需唤醒" : "开")}</div></div>
              <div class="kv-row"><div class="kv-key"><b>名称触发</b>${R.nameTrigger.aliases.length ? R.nameTrigger.aliases.map(esc).join(" / ") : "没配别名"}</div><div class="kv-val">${pill(R.nameTrigger.enabled ? "pos" : "", R.nameTrigger.enabled ? "开" : "关")}</div></div>
              <div class="kv-row"><div class="kv-key"><b>上下文</b>最近 ${nf(R.context.maxMessages)} 条 + 附件 + 网页</div><div class="kv-val">${pill(R.context.enabled ? "pos" : "", R.context.enabled ? "开" : "关")}</div></div>
              <div class="kv-row"><div class="kv-key"><b>主动聊天</b>${esc(R.autoChat.window)} · 每天 ${R.autoChat.daily} 位</div><div class="kv-val">${pill(R.autoChat.enabled ? "pos" : "", R.autoChat.enabled ? "开" : "关")}</div></div>
            </div>
          </section>
        </aside>
      </div>

      <section class="panel">
        <header><h2>群发消息</h2><span class="meta">同一句话发给全部好友或全部群，间隔防风控</span></header>
        <div class="setting-body">
          <div class="field">
            <label for="bc-msg">群发内容</label>
            <textarea class="input" id="bc-msg" rows="3" maxlength="2000" placeholder="填写要发送给全部好友或全部群的消息内容（最多 2000 字）"></textarea>
          </div>
          <div class="grid" style="gap:12px">
            <div class="field col-6"><label for="bc-interval">每条间隔 / 秒</label><input class="input mono" id="bc-interval" value="1.5"></div>
          </div>
          <div class="inline">
            <button class="btn" data-do="bc-friends">发送给所有好友</button>
            <button class="btn" data-do="bc-groups">发送给所有群</button>
            <span class="hint">发送是一锤子买卖，点之前会再确认一次</span>
          </div>
        </div>
      </section>`;
  }

  /* ---------------- 能力开关 ---------------- */
  function capabilities() {
    const C = D.capabilities;
    const fsSelect = (id, val, label) => `
      <select class="input" id="${id}" aria-label="${esc(label)}" style="width:220px">
        <option${val === "禁止文件访问" ? " selected" : ""}>禁止文件访问</option>
        <option${val === "仅 AstrBot 工作区" ? " selected" : ""}>仅 AstrBot 工作区</option>
        <option${val === "整个容器文件系统" ? " selected" : ""}>整个容器文件系统</option>
      </select>`;

    const globalRows = C.global.map((g) => `
      <div class="setting-row wide">
        <div class="setting-label">
          <h3>${esc(g.label)} ${pill(g.on ? "pos" : "", g.on ? "开启" : "关闭")}</h3>
          <p>${esc(g.desc)}</p>
        </div>
        <div class="setting-toggle">${sw(g.on, g.label).replace('class="switch"', 'class="switch" data-cap="' + g.key + '"')}</div>
      </div>`).join("");

    return titleRow("能力开关",
      `运行在 AstrBot 容器内；管理员可执行命令、可联网、可读整个容器文件系统，普通成员只到自己工作区。`,
      `<button class="btn primary" data-do="caps-save">保存能力设置</button>`) + `
      <div class="grid top">
        <section class="panel col-6">
          <header><h2>管理员</h2><span class="meta">只对 ${esc(D.bot.adminId)} 生效</span></header>
          <div class="setting-body">
            <div class="inline" style="justify-content:space-between"><div><strong style="font-weight:500">允许执行代码 / 命令</strong><div class="hint">Shell、Python 等执行类工具</div></div>${sw(C.admin.exec, "管理员允许执行代码或命令", "cap-admin-exec")}</div>
            <div class="inline" style="justify-content:space-between"><div><strong style="font-weight:500">允许执行环境联网</strong><div class="hint">工具执行过程可访问网络</div></div>${sw(C.admin.network, "管理员允许执行环境联网", "cap-admin-net")}</div>
            <div class="field"><label for="cap-admin-fs">文件访问范围</label>${fsSelect("cap-admin-fs", C.admin.fs, "管理员文件访问范围")}<span class="hint">「整个容器文件系统」只指 AstrBot 所在的 Linux 容器</span></div>
            <div class="inline" style="justify-content:space-between"><div><strong style="font-weight:500">仅管理员可使用</strong><div class="hint">开启后普通成员策略被忽略</div></div>${sw(C.admin.adminOnly, "仅管理员可使用", "cap-adminonly")}</div>
          </div>
        </section>

        <section class="panel col-6">
          <header><h2>普通成员</h2><span class="meta">默认全禁</span></header>
          <div class="setting-body">
            <div class="inline" style="justify-content:space-between"><div><strong style="font-weight:500">允许执行代码 / 命令</strong><div class="hint">不建议向群成员开放服务器命令</div></div>${sw(C.member.exec, "普通成员允许执行代码或命令", "cap-member-exec")}</div>
            <div class="inline" style="justify-content:space-between"><div><strong style="font-weight:500">允许执行环境联网</strong><div class="hint">执行工具的对外访问</div></div>${sw(C.member.network, "普通成员允许执行环境联网", "cap-member-net")}</div>
            <div class="field"><label for="cap-member-fs">文件访问范围</label>${fsSelect("cap-member-fs", C.member.fs, "普通成员文件访问范围")}<span class="hint">建议保持「仅 AstrBot 工作区」</span></div>
          </div>
        </section>
      </div>

      <section class="panel">
        <header><h2>全局能力</h2><span class="meta">${C.global.filter((g) => g.on).length} / ${C.global.length} 开启 · 运行环境 ${esc(C.runtime)}</span></header>
        <div class="settings" style="margin-top:-6px">${globalRows}</div>
      </section>`;
  }

  /* ---------------- 管理员 ---------------- */
  function admins() {
    const A = D.admins;
    const gadm = A.groupAdmin || { enabled: true };
    const ga = A.groupApprove;
    const gaAt = ga.at ? new Date(ga.at).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }) : "尚未刷新";
    const rows = A.list.map((id) => `
      <tr>
        <td><span class="cell-strong mono">${esc(id)}</span></td>
        <td>${pill("pos", "管理员")}</td>
        <td class="hide-sm" style="color:var(--muted)">可执行命令、可联网、可读容器文件系统</td>
        <td><div class="row-actions"><button class="link quiet" data-do="admin-del" data-id="${esc(id)}">移除</button></div></td>
      </tr>`).join("");

    const groups = ga.groups.map((g) => `
      <tr>
        <td><span class="cell-strong">${esc(g.name)}</span><span class="sub mono">${esc(g.id)}</span></td>
        <td class="n mono">${nf(g.members)}</td>
        <td>${pill("pos", g.role)}</td>
        <td><label class="inline" style="gap:6px"><input type="checkbox" class="ga-group" value="${esc(g.id)}"${(ga.whitelist || []).includes(String(g.id)) ? " checked" : ""}> 白名单</label></td>
      </tr>`).join("");

    const pendingTotal = (ga.pending || 0) + (A.friendApprove.pending || 0);
    return titleRow("管理员",
      `${A.list.length} 位管理员；入群与好友申请${ga.enabled && A.friendApprove.enabled ? "都设为自动通过" : ga.enabled ? "入群自动通过" : A.friendApprove.enabled ? "好友自动通过" : "都是手动审核"}，当前 ${pendingTotal} 条待审核。`,
      ``) + `
      <div class="grid top">
        <section class="panel col-7">
          <header><h2>管理员名单</h2><span class="meta">${A.list.length} 位</span></header>
          <div class="table-wrap">
            <table>
              <thead><tr><th>QQ 号</th><th>角色</th><th>权限</th><th></th></tr></thead>
              <tbody>${rows}</tbody>
            </table>
          </div>
          <div class="join" style="margin-top:16px">
            <input class="input" id="admin-new" placeholder="QQ 号或 /sid 返回的管理员 ID" aria-label="新增管理员 QQ 号">
            <button class="btn" data-do="admin-add">添加</button>
          </div>
        </section>

        <aside class="col-5 stack">
          <section class="panel">
            <header><h2>群管理员权限</h2>${pill(gadm.enabled ? "pos" : "", gadm.enabled ? "已开启" : "已关闭")}</header>
            <div class="setting-body">
              <div class="inline" style="justify-content:space-between">
                <div><strong style="font-weight:500">允许执行群管理操作</strong><div class="hint">禁言 / 踢人 / 撤回 / 改名片 / 全体禁言</div></div>
                ${sw(gadm.enabled, "允许执行群管理操作", "gadm-enabled")}
              </div>
              <div class="hint">只有上面「管理员名单」里的人 @ 她下命令才会执行；普通群员说了不算。机器人需在该群本身是管理员。</div>
              <div class="inline" style="justify-content:flex-end">
                <button class="btn primary sm" data-do="gadm-save">保存群管权限</button>
              </div>
            </div>
          </section>
          <section class="panel">
            <header><h2>入群申请</h2><span class="inline" style="gap:8px">${pill(ga.enabled ? "pos" : "", ga.enabled ? "自动通过" : "手动")}<button class="btn sm" data-do="ga-refresh" title="重新向机器人拉取最新群名与人数">刷新群名</button></span></header>
            <div class="setting-body">
              <div class="inline" style="justify-content:space-between">
                <div><strong style="font-weight:500">机器人是管理员的群</strong><div class="hint">待审核 ${ga.pending} 条</div></div>
                ${sw(ga.enabled, "自动通过入群申请", "ga-enabled")}
              </div>
              <div class="field"><label for="ga-delay">通过延迟 / 秒</label><input class="input sm mono" id="ga-delay" style="width:120px" value="${ga.delay}" aria-label="入群通过延迟秒数"></div>
              <div class="table-wrap">
                <table><tbody>${groups}</tbody></table>
              </div>
              <div class="hint">群名与人数更新于 ${esc(gaAt)}，缓存在服务器上保留 10 分钟</div>
              <div class="inline" style="justify-content:flex-end">
                <button class="btn sm" data-do="ga-approve">全部通过</button>
                <button class="btn sm" data-do="ga-groups-save">保存白名单</button>
                <button class="btn primary sm" data-do="ga-save">保存入群设置</button>
              </div>
            </div>
          </section>
          <section class="panel">
            <header><h2>好友申请</h2>${pill(A.friendApprove.enabled ? "pos" : "", A.friendApprove.enabled ? "自动通过" : "手动")}</header>
            <div class="setting-body">
              <div class="inline" style="justify-content:space-between">
                <div><strong style="font-weight:500">自动通过好友申请</strong><div class="hint">待审核 ${A.friendApprove.pending} 条 · ${esc(A.friendApprove.last)}</div></div>
                ${sw(A.friendApprove.enabled, "自动通过好友申请", "fa-enabled")}
              </div>
              <div class="field"><label for="fa-delay">通过延迟 / 秒</label><input class="input sm mono" id="fa-delay" style="width:120px" value="${A.friendApprove.delay}" aria-label="好友通过延迟秒数"></div>
              <div class="inline" style="justify-content:flex-end">
                <button class="btn sm" data-do="fa-approve">全部通过</button>
                <button class="btn primary sm" data-do="fa-save">保存好友设置</button>
              </div>
            </div>
          </section>
        </aside>
      </div>`;
  }

  /* ---------------- QQ 空间 ---------------- */
  function qzone() {
    const Q = D.qzone;
    const statusPill = (s) => ({
      published: pill("pos", "已发布"),
      rejected: pill("", "已驳回"),
      failed: pill("neg", "失败"),
      uncertain: pill("warn", "待确认"),
      pending_review: pill("warn", "待审核"),
      draft: pill("", "草稿"),
      publishing: pill("warn", "发布中"),
      skipped: pill("", "跳过")
    }[s] || pill("", s));

    const postActions = (p) => {
      if (!p.id) return "";
      const b = [];
      if (p.status === "draft" || p.status === "pending_review") {
        b.push(`<button class="link" data-do="qz-post" data-id="${esc(p.id)}" data-action="publish">发布</button>`);
        b.push(`<button class="link quiet" data-do="qz-post" data-id="${esc(p.id)}" data-action="reject">驳回</button>`);
      }
      if (p.status === "failed") {
        b.push(`<button class="link" data-do="qz-post" data-id="${esc(p.id)}" data-action="retry">重试</button>`);
        b.push(`<button class="link quiet" data-do="qz-post" data-id="${esc(p.id)}" data-action="confirm-published">确认已发布</button>`);
      }
      if (p.status === "uncertain") {
        b.push(`<button class="link" data-do="qz-post" data-id="${esc(p.id)}" data-action="confirm-published">确认已发布</button>`);
        b.push(`<button class="link quiet" data-do="qz-post" data-id="${esc(p.id)}" data-action="confirm-not-published">确认未发布</button>`);
      }
      if (p.status !== "publishing") {
        b.push(`<button class="link quiet" data-do="qz-post" data-id="${esc(p.id)}" data-action="delete" style="color:var(--negative)">删除</button>`);
      }
      return b.join("");
    };

    // 发布队列：紧凑卡片列表。草稿/待审核默认展开正文，其余折叠；
    // 默认只展示最近 6 条，其余收进「展开全部」。
    const QZ_LIST = 6;
    const postCard = (p) => {
      const title = p.topic || (p.content || "").slice(0, 12) || "（无标题）";
      const openBody = p.status === "draft" || p.status === "pending_review";
      const body = p.content
        ? `<details class="qz-body"${openBody ? " open" : ""}><summary>正文 · ${p.chars} 字</summary><p class="qz-body-text">${esc(p.content)}</p></details>`
        : `<div class="hint">暂无正文</div>`;
      const err = p.error ? `<div class="qz-err">${esc(p.error)}</div>` : "";
      const imgs = Array.isArray(p.images) ? p.images : [];
      const canEditImg = ["draft", "pending_review", "failed"].includes(p.status);
      const imgRow = (imgs.length || canEditImg)
        ? `<div class="qz-imgs">
            ${imgs.map((img, i) => `
              <figure class="qz-img">
                <img src="${esc(img.url || "")}" alt="${esc(img.name || ("配图 " + (i + 1)))}" loading="lazy">
                ${canEditImg ? `<button class="qz-img-del" data-do="qz-img-del" data-id="${esc(p.id)}" data-file="${esc(img.file)}" title="移除这张">×</button>` : ""}
              </figure>`).join("")}
            ${canEditImg && imgs.length < 9 ? `<button class="qz-img-add" data-do="qz-img-add" data-id="${esc(p.id)}" title="给这条草稿加图">＋<span>图片</span></button>` : ""}
          </div>`
        : "";
      return `
      <div class="qz-post" data-status="${esc(p.status)}">
        <div class="qz-post-head">
          ${statusPill(p.status)}
          <span class="qz-post-title">${esc(title)}</span>
          <span class="meta">${p.chars} 字${imgs.length ? ` · ${imgs.length} 图` : ""}</span>
          <span class="mono qz-post-time">${esc(p.time)}</span>
          <span class="row-actions">${postActions(p)}</span>
        </div>
        ${body}${err}${imgRow}
      </div>`;
    };
    const visiblePosts = Q.posts.slice(0, QZ_LIST);
    const hiddenPosts = Q.posts.slice(QZ_LIST);
    const postsList = visiblePosts.map(postCard).join("") +
      (hiddenPosts.length
        ? `<details class="qz-more"><summary>展开全部 ${Q.posts.length} 条（另有 ${hiddenPosts.length} 条）</summary>${hiddenPosts.map(postCard).join("")}</details>`
        : "");

    // 事件流：单行紧凑，超长截断；默认 6 条，其余折叠。
    const EV_LIST = 6;
    const evCard = (e) => `
      <div class="qz-ev">
        <span class="mono qz-ev-time">${esc(e.time)}</span>
        <span class="qz-ev-text" title="${esc(e.text)}">${esc(e.text)}</span>
        <i class="qz-ev-dot ${e.level === "error" ? "neg" : e.level === "warn" ? "warn" : "pos"}"></i>
      </div>`;
    const events = Q.events || [];
    const eventsList = events.length
      ? `<div class="qz-evs">${events.slice(0, EV_LIST).map(evCard).join("")}${events.length > EV_LIST ? `<details class="qz-more"><summary>展开全部 ${events.length} 条</summary>${events.slice(EV_LIST).map(evCard).join("")}</details>` : ""}</div>`
      : `<div class="empty">最近没有空间相关事件。</div>`;

    const strip = [
      { label: "今天已发", value: Q.stats.today, small: `/ ${Q.dailyLimit} 条`, note: `下一条 ${esc(Q.nextRun)}` },
      { label: "累计发布", value: Q.stats.published, small: "条", note: `待审核 ${Q.stats.pending} 条` },
      { label: "审核驳回", value: Q.stats.rejected, small: "条", note: "可重新生成" },
      { label: "Cookie", value: Q.cookie.ready ? "已配置" : "未配置", small: "", note: esc(Q.cookie.note) }
    ].map((x) => `
      <div class="cell">
        <div class="cell-label">${esc(x.label)}</div>
        <div class="cell-value">${x.value}<small>${esc(x.small)}</small></div>
        <div class="cell-note">${esc(x.note)}</div>
      </div>`).join("");

    const fixedMemories = D.memories.rows.filter((r) => r.on);
    const memSel = Array.isArray(Q.memoryIds) ? Q.memoryIds.map(String) : [];
    const memChecks = fixedMemories.length
      ? fixedMemories.map((m) => {
          const val = String(m.uid || m.id);
          return `<label class="inline" style="gap:6px;margin:0"><input type="checkbox" class="qz-mem" value="${esc(val)}"${memSel.includes(val) ? " checked" : ""}> ${esc(m.title)}</label>`;
        }).join("")
      : `<span class="hint">没有可选用的记忆</span>`;

    return titleRow("QQ空间",
      `${Q.stats.today} / ${Q.dailyLimit} 已发，下一条 ${esc(Q.nextRun)}；${esc(Q.approvalMode)}，待审核 ${Q.stats.pending} 条${Q.cookie.ready ? "" : " · Cookie 未就绪"}。`,
      `<button class="btn" data-do="qz-sync-cookie">同步 Cookie</button><button class="btn" data-do="qz-check">检测登录</button>`) + `
      <div class="strip cols-4">${strip}</div>

      <section class="panel">
        <header><h2>AI 生成一条</h2><span class="meta">AI 按当前人格、记忆和下面这条提示生成草稿（提示可留空）</span></header>
        <div class="setting-body">
          <div class="field">
            <label for="qz-temp-prompt">临时生成提示（仅本次生效，生成后自动清空）</label>
            <textarea class="input" id="qz-temp-prompt" rows="2" placeholder="例如：写一段下雨天独自散步的感受，再结合你自己的想法自然展开"></textarea>
          </div>
          <div class="inline" style="justify-content:flex-end">
            <button class="btn primary" data-do="qz-gen">AI 生成一条</button><button class="btn" data-do="qz-run-now">生成并立即发布</button>
          </div>
        </div>
      </section>

      <div class="grid top">
        <section class="panel col-7">
          <header><h2>发布队列</h2><span class="meta">最近 ${Q.posts.length} 条 · 点击「正文」展开内容</span></header>
          <div class="qz-posts">${postsList || `<div class="empty">队列为空。</div>`}</div>
          <div class="qz-latest">
            <div class="inline" style="justify-content:space-between;margin-bottom:8px">
              <strong style="font-weight:500">最近一条 · ${esc(Q.latest.at)}</strong>
              <span class="meta">${Q.latest.chars} / ${Q.maxChars} 字</span>
            </div>
            <p class="post-text">${esc(Q.latest.text)}</p>
          </div>
        </section>

        <aside class="panel col-5">
          <header><h2>设置</h2><span class="meta">${esc(Q.approvalMode)}</span></header>
          <div class="setting-body">
            <div class="inline" style="justify-content:space-between"><div><strong style="font-weight:500">空间自主发布</strong><div class="hint">到点读人格与记忆，自行判断发不发</div></div>${sw(Q.enabled, "空间自主发布").replace('class="switch"', 'class="switch" id="qz-enabled"')}</div>
            <div class="inline" style="justify-content:space-between"><div><strong style="font-weight:500">全自动发布</strong><div class="hint">关闭时生成后进入待审核</div></div>${sw(Q.autoPublish, "全自动发布").replace('class="switch"', 'class="switch" id="qz-auto"')}</div>
            <div class="field">
              <label for="qz-cookie">QQ 空间 Cookie</label>
              <textarea class="input" id="qz-cookie" rows="3" placeholder="${Q.cookie.configured ? "已保存（留空保持原值）。粘贴包含 uin、skey、p_skey 的完整 Cookie 可覆盖" : "粘贴包含 uin、skey 和 p_skey 的完整 Cookie"}"></textarea>
              <span class="hint" style="display:flex;align-items:center;gap:7px"><i style="width:6px;height:6px;border-radius:50%;background:${Q.cookie.ready ? "var(--positive)" : "var(--warning)"};flex:none"></i>${esc(Q.cookie.note)}</span>
              <details style="font-size:var(--fs-small);color:var(--muted)">
                <summary style="cursor:pointer">如何获取 Cookie</summary>
                <span style="line-height:1.7">1. 确认 SnowLuma 里的 QQ 已登录；2. 点「从 QQ 同步」自动读取并复检；3. 或手动：用机器人 QQ 在浏览器登录 QQ 空间，复制 user.qzone.qq.com 请求的完整 Cookie 粘贴到上方。</span>
              </details>
              <div class="inline" style="gap:8px">
                <button class="btn sm" data-do="qz-sync-cookie">从 QQ 同步</button>
                <button class="btn sm ghost" data-do="qz-check">检测登录</button>
                <button class="btn sm ghost" data-do="qz-open-login">打开登录页</button>
                <button class="link quiet" data-do="qz-clear-cookie" style="font-size:var(--fs-small)">清除</button>
              </div>
            </div>
            <div class="grid" style="gap:12px">
              <div class="field col-6"><label for="qz-uin">机器人 QQ 号</label><input class="input mono" id="qz-uin" value="${esc(Q.uin)}"></div>
              <div class="field col-6"><label for="qz-notify">失败通知 QQ</label><input class="input mono" id="qz-notify" value="${esc(Q.notify)}"></div>
              <div class="field col-6"><label for="qz-max">最大字符数</label><input class="input mono" id="qz-max" value="${Q.maxChars}"></div>
              <div class="field col-6"><label for="qz-interval">最小间隔 / 分钟</label><input class="input mono" id="qz-interval" value="${Q.minInterval}"></div>
              <div class="field col-6"><label for="qz-daily">每天最多发布</label><input class="input mono" id="qz-daily" value="${Q.dailyLimit}"></div>
              <div class="field col-6"><label for="qz-window">发布时段</label><input class="input mono" id="qz-window" value="${esc(Q.window)}"></div>
            </div>
            <div class="field"><label for="qz-model">生成模型</label><input class="input mono" id="qz-model" value="${esc(Q.provider)}"></div>
            <div class="field">
              <label for="qz-persona-mode">人格来源</label>
              <select class="input" id="qz-persona-mode">
                <option value="active"${Q.personaMode !== "fixed" ? " selected" : ""}>跟随当前人格</option>
                <option value="fixed"${Q.personaMode === "fixed" ? " selected" : ""}>固定使用某个人格</option>
              </select>
            </div>
            <div class="field">
              <label for="qz-persona-id">固定人格</label>
              <select class="input" id="qz-persona-id">
                ${D.personas.items.map((p) => `<option value="${esc(p.id)}"${p.id === (Q.personaId || "") ? " selected" : ""}>${esc(p.id)}</option>`).join("")}
              </select>
              <span class="hint">仅在「固定使用某个人格」时生效</span>
            </div>
            <div class="field">
              <label>用于发布的记忆</label>
              <div class="chips">${memChecks}</div>
              <span class="hint">勾哪条就带上哪条；一条不勾则不带额外记忆</span>
            </div>
            <div class="inline" style="justify-content:space-between"><div><strong style="font-weight:500">使用临时记忆</strong><div class="hint">自动提炼与空间说说记忆一并纳入</div></div>${sw(!!Q.useTemporaryMemory, "使用临时记忆", "qz-temp-mem")}</div>
            <div class="field"><label for="qz-style">空间专用风格</label><textarea class="input" id="qz-style" rows="2" placeholder="例如：简短、自然、生活化，不发营销文案，不提及 AI 身份">${esc(Q.stylePrompt || "")}</textarea></div>
            <div class="inline" style="justify-content:flex-end"><button class="btn" data-do="qz-save">保存空间设置</button></div>
          </div>
        </aside>
      </div>

      <section class="panel">
        <header><h2>手动写一条</h2><span class="meta">AI 生成或手写，保存草稿 / 立即发布</span></header>
        <div class="setting-body">
          <div class="field"><label for="qz-content">说说正文</label><textarea class="input" id="qz-content" rows="4" placeholder="手动写一条空间说说，或先让模型生成草稿"></textarea></div>
          <div class="field">
            <label>配图</label>
            <div class="qz-imgs" id="qz-new-imgs">
              ${(window.QQAI_NEW_QZ_IMGS || []).map((img, i) => `
                <figure class="qz-img">
                  <img src="${esc(img.url || "")}" alt="配图 ${i + 1}" loading="lazy">
                  <button class="qz-img-del" data-do="qz-img-del" data-id="new" data-file="${esc(img.file)}" title="移除这张">×</button>
                </figure>`).join("")}
              ${(window.QQAI_NEW_QZ_IMGS || []).length < 9 ? `<button class="qz-img-add" data-do="qz-img-add" data-id="new" title="选择图片">＋<span>图片</span></button>` : ""}
            </div>
            <span class="hint">最多 9 张；发布时会一起传到说说里（上传失败的图会自动跳过）</span>
          </div>
          <div class="inline" style="justify-content:flex-end">
            <button class="btn" data-do="qz-draft">保存草稿</button>
            <button class="btn primary" data-do="qz-publish-now">立即发布</button>
          </div>
        </div>
      </section>

      <section class="panel">
        <header><h2>空间事件流</h2><span class="meta">同步、检测与发布的最新动态</span></header>
        ${eventsList}
      </section>

      <section class="panel">
        <header><h2>近 14 天：发布与驳回</h2><span class="meta">上方为已发布，下方为审核驳回</span></header>
        <div class="chart" id="chart-qzone"></div>
      </section>`;
  }

  /* ---------------- 名片赞 ---------------- */
  const LIKES = (window.QQAI_LIKES = window.QQAI_LIKES || { page: 0 });
  const LIKE_PAGE = 20;

  function likes() {
    const L = D.likes;
    const friends = L.friends || [];
    const likePages = Math.max(1, Math.ceil(friends.length / LIKE_PAGE));
    const likePage = Math.min(Math.max(0, LIKES.page || 0), likePages - 1);
    const likeFrom = likePage * LIKE_PAGE;
    const viewFriends = friends.slice(likeFrom, likeFrom + LIKE_PAGE);
    const friendTotal = L.today.friends || friends.length;

    const strip = [
      { label: "今天已赞", value: L.today.count, small: "位", note: `窗口 ${esc(L.window)}` },
      { label: "好友总数", value: friendTotal, small: "位", note: "含备用号" },
      { label: "还没赞", value: L.today.remaining, small: "位", note: "下一位由系统挑" },
      { label: "每天上限", value: L.dailyLimit, small: "位", note: `每人 ${L.perFriend} 次` }
    ].map((x) => `
      <div class="cell">
        <div class="cell-label">${esc(x.label)}</div>
        <div class="cell-value">${x.value}<small>${esc(x.small)}</small></div>
        <div class="cell-note">${esc(x.note)}</div>
      </div>`).join("");

    const rows = viewFriends.map((f) => `
      <tr>
        <td><span class="cell-strong">${esc(f.name)}</span>${f.remark ? `<span class="sub">${esc(f.remark)}</span>` : ""}</td>
        <td class="mono" style="color:var(--muted)">${esc(f.uin)}</td>
        <td>${f.liked ? pill("pos", "今天已赞") : pill("", "未赞")}</td>
        <td><div class="row-actions"><button class="link quiet" data-do="like-one" data-uin="${esc(f.uin)}">单独点赞</button></div></td>
      </tr>`).join("");

    const lastNote = L.lastResult ? `上次：${esc(L.lastResult)}` : "";
    return titleRow("名片赞",
      `今天已赞 ${L.today.count} 位，好友 ${friendTotal} 位里还剩 ${L.today.remaining} 位；窗口 ${esc(L.window)}，每 ${L.interval} 秒一位。${L.enabled ? "" : "　⚠ 自动点赞当前未开启"}${lastNote ? "　·　" + lastNote : ""}`,
      `<button class="btn" data-do="likes-refresh">刷新</button><button class="btn primary" data-do="like-run">立即点一个</button>`) + `
      <div class="strip cols-4">${strip}</div>

      <div class="grid top">
        <section class="panel col-7">
          <header><h2>好友名单</h2><span class="meta">第 ${likeFrom + 1}–${likeFrom + viewFriends.length} / ${friends.length} 位</span></header>
          <div class="table-wrap">
            <table>
              <thead><tr><th>昵称</th><th>QQ 号</th><th>今天</th><th></th></tr></thead>
              <tbody>${rows}</tbody>
            </table>
          </div>
          <div class="toolbar" style="margin-top:12px">
            <span class="meta">第 ${likePage + 1} / ${likePages} 页</span>
            <span class="spacer"></span>
            <button class="btn sm" data-like-page="prev"${likePage === 0 ? " disabled" : ""}>上一页</button>
            <button class="btn sm" data-like-page="next"${likePage >= likePages - 1 ? " disabled" : ""}>下一页</button>
          </div>
        </section>

        <aside class="panel col-5">
          <header><h2>设置</h2><span class="meta">历史 ${L.history.length} 天</span></header>
          <div class="setting-body">
            <div class="inline" style="justify-content:space-between"><div><strong style="font-weight:500">每天自动点赞</strong><div class="hint">从好友列表里按顺序挑</div></div>${sw(L.enabled, "每天自动点赞").replace('class="switch"', 'class="switch" id="lk-enabled"')}</div>
            <div class="grid" style="gap:12px">
              <div class="field col-6"><label for="lk-daily">每天好友数上限</label><input class="input mono" id="lk-daily" value="${L.dailyLimit}"></div>
              <div class="field col-6"><label for="lk-per">每人点赞次数</label><input class="input mono" id="lk-per" value="${L.perFriend}"></div>
              <div class="field col-6"><label for="lk-gap">两次间隔 / 秒</label><input class="input mono" id="lk-gap" value="${L.interval}"></div>
              <div class="field col-6"><label for="lk-win">时段</label><input class="input mono" id="lk-win" value="${esc(L.window)}"></div>
              <div class="field col-6"><label for="lk-reply-times">对话触发点赞次数</label><input class="input mono" id="lk-reply-times" value="${L.replyTimes}" inputmode="numeric"></div>
            </div>
            <div class="inline" style="justify-content:space-between"><div><strong style="font-weight:500">允许对话触发</strong><div class="hint">群里 @ 或私信说「点赞」时立即执行 ${L.replyTimes} 次</div></div>${sw(L.replyEnabled, "允许对话触发").replace('class="switch"', 'class="switch" id="lk-reply"')}</div>
            <div class="inline" style="justify-content:flex-end"><button class="btn" data-do="likes-save">保存点赞设置</button></div>
          </div>
        </aside>
      </div>

      <section class="panel">
        <header><h2>近 ${L.history.length} 天点赞数</h2><span class="meta">每天上限 ${L.dailyLimit} 位</span></header>
        <div class="chart" id="chart-likes"></div>
      </section>`;
  }

  /* ---------------- 内嵌服务 ---------------- */
  function embedView(key) {
    const s = D.services.find((x) => x.key === key);
    const url = `127.0.0.1:${s.port} / 远端 ${key === "astrbot" ? 6185 : key === "snowluma" ? 5099 : 6081}`;
    return titleRow(s.name,
      `${esc(url)} · 容器 ${esc(s.container)} ${esc(s.containerState)} · 响应 ${s.latency} ms。`,
      `<button class="btn" data-do="restart" data-svc="${s.key}">重启</button><button class="btn primary" data-do="open-tab" data-svc="${s.key}">新窗口打开</button>`) + `
      <div class="embed-shell">
        <div class="embed-bar">
          <span class="chip"><i class="dot"></i>已连接</span>
          <span class="mono">${esc("127.0.0.1:" + s.port)}</span>
          <span class="spacer" style="flex:1"></span>
          <button class="icon-btn" data-do="embed-reload" aria-label="重新载入" title="重新载入">${icon("refresh")}</button>
        </div>
        <div class="embed-body">
          ${(D.serviceUrls && D.serviceUrls[key])
            ? `<iframe class="embed-frame" src="${esc(D.serviceUrls[key])}" title="${esc(s.name)} WebUI" loading="lazy"></iframe>`
            : `<div class="dash"><strong>${esc(s.name)} WebUI</strong><p class="meta">这个服务没有配置对外地址。</p></div>`}
          <aside class="embed-facts">
            <h3>这个服务的事实</h3>
            <div class="kv">
              <div class="kv-row"><div class="kv-key">本机端口</div><div class="kv-val mono">${s.port}</div></div>
              <div class="kv-row"><div class="kv-key">远端端口</div><div class="kv-val mono">${key === "astrbot" ? 6185 : key === "snowluma" ? 5099 : 6081}</div></div>
              <div class="kv-row"><div class="kv-key">响应</div><div class="kv-val mono">${s.latency} ms</div></div>
              <div class="kv-row"><div class="kv-key">容器</div><div class="kv-val">${s.since ? `${esc(s.container)} · ${esc(s.since)} 起` : "直连，无容器"}</div></div>
              <div class="kv-row"><div class="kv-key">用途</div><div class="kv-val">${esc(s.note)}</div></div>
            </div>
          </aside>
        </div>
      </div>`;
  }

  /* ---------------- 运行日志 ---------------- */
  const LOG = (window.QQAI_LOG = window.QQAI_LOG || { svc: "astrbot", auto: false, timer: null });

  function logs() {
    const line = (s) => {
      const cls = /ERROR|失败|error/.test(s) ? "e" : /\bWARN|警告/.test(s) ? "w" : "";
      return `<span class="${cls}">${esc(s)}</span>`;
    };
    const body = (D.logs[LOG.svc] || []).map(line).join("\n");
    return titleRow("运行日志",
      `AstrBot 与 SnowLuma 的容器实时输出；点页签切换，面板只在内存里保留最近一段。`,
      `<button class="btn" data-do="log-load">拉取最新</button>`) + `
      <section class="panel">
        <div class="tabs" role="tablist">
          <button data-log-tab="astrbot" aria-selected="${LOG.svc === "astrbot"}">AstrBot</button>
          <button data-log-tab="snowluma" aria-selected="${LOG.svc === "snowluma"}">SnowLuma</button>
        </div>
        <div class="toolbar">
          <label class="inline" style="gap:8px"><input class="switch" type="checkbox" role="switch" id="log-auto"${LOG.auto ? " checked" : ""} aria-label="自动刷新"> 自动刷新（5 秒）</label>
          <span class="spacer"></span>
          <span class="meta" id="log-meta">还没拉取，点「拉取最新」</span>
        </div>
        <pre class="code" id="log-view">${body}</pre>
      </section>`;
  }

  /* ---------------- 维护中心 ---------------- */
  function maintenance() {
    const M = D.maintenance;
    const memLimit = (M.limits[0] && M.limits[0].max) || 0;
    const memVal = (M.limits[0] && M.limits[0].value) || 0;
    const pendingLimit = (M.limits[1] && M.limits[1].max) || 0;
    const pendingVal = (M.limits[1] && M.limits[1].value) || 0;
    const eventsLimit = (M.limits[2] && M.limits[2].max) || 0;
    const eventsVal = (M.limits[2] && M.limits[2].value) || 0;
    const strip = [
      { label: "磁盘", value: D.server.disk.percent, small: "%", note: `${D.server.disk.used} / ${D.server.disk.total} · 剩 ${D.server.disk.free}` },
      { label: "内存", value: D.server.mem.percent, small: "%", note: `${D.server.mem.used} / ${D.server.mem.total}` },
      { label: "长期记忆", value: nf(memVal), small: `/ ${nf(memLimit)} 条`, note: "超限删最旧的临时记忆" },
      { label: "空间事件", value: nf(eventsVal), small: `/ ${nf(eventsLimit)} 条`, note: eventsVal >= eventsLimit && eventsLimit ? "已到上限，新的会顶掉旧的" : "按写入顺序保留最新" }
    ].map((x) => `
      <div class="cell">
        <div class="cell-label">${esc(x.label)}</div>
        <div class="cell-value">${x.value}<small>${esc(x.small)}</small></div>
        <div class="cell-note">${esc(x.note)}</div>
      </div>`).join("");

    const limits = M.limits.map((l) => `
      <div class="limit-row">
        <div class="top-line"><span>${esc(l.label)}</span><b>${nf(l.value)} / ${nf(l.max)}</b></div>
        <div class="track"><i style="width:${pct(l.value, l.max)}%"></i></div>
      </div>`).join("");

    const rows = M.targets.map((t) => `
      <tr>
        <td><span class="cell-strong">${esc(t.name)}</span><span class="sub">${esc(t.scope)}</span></td>
        <td>${t.mode === "MANUAL" ? pill("warn", "手动") : pill("", "安全")}</td>
        <td class="n mono hide-sm">${t.days == null ? "<span style='color:var(--faint)'>—</span>" : t.days + " 天"}</td>
        <td class="n mono">${t.expired ? esc(t.expired) : (t.files != null ? t.files + " 个" : "<span style='color:var(--faint)'>—</span>")}</td>
        <td><div class="row-actions">${t.key ? `<button class="link quiet" data-do="mt-clean-one" data-cat="${esc(t.key)}">清理此类</button>` : ""}</div></td>
      </tr>`).join("");

    return titleRow("维护中心",
      `磁盘 ${D.server.disk.percent}%（剩 ${D.server.disk.free}），内存 ${D.server.mem.percent}%；上次自动维护：${esc(M.last)}。`,
      `<button class="btn" data-do="mt-scan">重新扫描</button><button class="btn primary" data-do="mt-clean">全部清理</button>`) + `
      <div class="strip cols-4">${strip}</div>

      <section class="panel">
        <header><h2>限额与保留</h2><span class="meta">超限只删最旧的临时记忆，人格与数据库不在此列</span></header>
        <div class="grid" style="gap:var(--gap)">
          <div class="col-6 setting-body">
            <h3 style="font-size:var(--fs-body);font-weight:500">数据上限</h3>
            ${limits}
            <div class="grid" style="gap:12px">
              <div class="field col-4"><label for="mt-mem-max">记忆 / 上限</label><input class="input mono" id="mt-mem-max" value="${memLimit}"></div>
              <div class="field col-4"><label for="mt-pending-max">待审核 / 上限</label><input class="input mono" id="mt-pending-max" value="${pendingLimit}"></div>
              <div class="field col-4"><label for="mt-events-max">事件 / 上限</label><input class="input mono" id="mt-events-max" value="${eventsLimit}"></div>
            </div>
            <div class="inline" style="justify-content:flex-end"><button class="btn" data-do="mt-limits">保存上限</button></div>
          </div>
          <div class="col-6 setting-body">
            <div class="inline" style="justify-content:space-between">
              <div><h3 style="font-size:var(--fs-body);font-weight:500">每天自动维护</h3><div class="hint">按 Asia/Shanghai 时区；容器输出日志不参与自动清理</div></div>
              ${sw(M.auto.enabled, "每天自动安全维护", "mt-auto-enabled")}
            </div>
            <div class="grid" style="gap:12px">
              <div class="field col-4"><label for="mt-hour">每天几点</label><input class="input mono" id="mt-hour" value="${Number((M.auto.at || "04:00").split(":")[0]) || 0}" inputmode="numeric"></div>
              <div class="field col-4"><label for="mt-temp">临时文件 / 天</label><input class="input mono" id="mt-temp" value="${M.auto.tempDays}"></div>
              <div class="field col-4"><label for="mt-log">应用日志 / 天</label><input class="input mono" id="mt-log" value="${M.auto.logDays}"></div>
              <div class="field col-4"><label for="mt-bak">备份文件 / 天</label><input class="input mono" id="mt-bak" value="${M.auto.bakDays}"></div>
            </div>
            <div class="inline" style="justify-content:flex-end"><button class="btn" data-do="mt-settings">保存策略</button></div>
          </div>
        </div>
      </section>

      <section class="panel">
        <header><h2>清理目标</h2><span class="meta">人格、记忆与数据库不在范围内 · 可单独清理某一类</span></header>
        <div class="table-wrap">
          <table>
            <thead><tr><th>目标</th><th>模式</th><th class="n hide-sm">保留</th><th class="n">可清理</th><th></th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </section>`;
  }

  /* ---------------- 访问凭据 ---------------- */
  function credentials() {
    const C = D.credentials;
    const credRow = ([k, v, secret]) => `
      <div class="kv-row">
        <div class="kv-key">${esc(k)}</div>
        <div class="kv-val">
          <span class="mono">${secret ? `<span class="cred-secret" data-v="${esc(v)}">••••••••••••</span>` : `<span>${esc(v)}</span>`}</span>
          ${secret ? `<button class="link quiet" style="font-size:var(--fs-small)" data-do="cred-show">显示</button>` : ""}
        </div>
      </div>`;

    const credPanel = (g) => `
      <section class="panel">
        <header><h2>${esc(g.name)}</h2><button class="link quiet" data-do="cred-copy" data-g="${esc(g.name)}">复制全部</button></header>
        <div class="kv">${g.rows.map(credRow).join("")}</div>
      </section>`;

    return titleRow("访问凭据",
      `四个面板的口令都存在服务器的 <span class="mono">${esc(C.file)}</span>，只有 root 可读；密码默认打码，点「显示」查看。`,
      `<button class="btn" data-do="refresh">刷新</button>`) + `
      <div class="grid top">
        <div class="col-6 stack">${C.groups.slice(0, 2).map(credPanel).join("")}</div>
        <div class="col-6 stack">${C.groups.slice(2).map(credPanel).join("")}</div>
      </div>
      <section class="panel">
        <header><h2>服务器</h2><span class="meta">SSH 只允许密码登录</span></header>
        <div class="kv">
          <div class="kv-row"><div class="kv-key">主机</div><div class="kv-val mono">root@${esc(D.server.ip)}</div></div>
          <div class="kv-row"><div class="kv-key">域名</div><div class="kv-val mono">${esc(D.server.domain)}</div></div>
          <div class="kv-row"><div class="kv-key">面板监听</div><div class="kv-val mono">127.0.0.1:${D.server.panelPort}</div></div>
        </div>
      </section>`;
  }

  /* ---------------- 图表挂载 ---------------- */
  const charts = {
    overview(root) {
      const el = root.querySelector("#chart-mem");
      if (!el || !window.Charts) return;
      window.Charts.bars(el, {
        labels: D.series.days, values: D.series.memories, highlight: D.series.days.length - 1,
        format: window.Charts.fmt.int
      });
    },
    memories(root) {
      const el = root.querySelector("#chart-mem-src");
      if (!el || !window.Charts) return;
      window.Charts.barList(el,
        D.memories.sessions.map((s) => ({ label: s.name ? `${s.kind} ${s.id} · ${s.name}` : `${s.kind} ${s.id}`, value: s.count })),
        { thin: true, format: window.Charts.fmt.int });
    },
    qzone(root) {
      const el = root.querySelector("#chart-qzone");
      if (!el || !window.Charts) return;
      window.Charts.diverging(el, {
        labels: D.series.days, up: D.series.published, down: D.series.rejected,
        above: "已发布", below: "驳回"
      });
    },
    likes(root) {
      const el = root.querySelector("#chart-likes");
      if (!el || !window.Charts) return;
      window.Charts.bars(el, {
        labels: D.likes.history.map((h) => h[0]), values: D.likes.history.map((h) => h[1]),
        highlight: D.likes.history.length - 1, format: window.Charts.fmt.int,
        reference: { value: D.likes.dailyLimit, label: `上限 ${D.likes.dailyLimit}` }
      });
    }
  };

  window.QQAI_VIEWS = {
    overview: { render: overview, chart: charts.overview },
    models: { render: models },
    memories: { render: memories, chart: charts.memories },
    personas: { render: personas },
    replies: { render: replies },
    capabilities: { render: capabilities },
    admins: { render: admins },
    qzone: { render: qzone, chart: charts.qzone },
    likes: { render: likes, chart: charts.likes },
    astrbot: { render: () => embedView("astrbot") },
    snowluma: { render: () => embedView("snowluma") },
    novnc: { render: () => embedView("novnc") },
    logs: { render: logs },
    maintenance: { render: maintenance },
    credentials: { render: credentials }
  };

  window.QQAI_NAV = [
    { group: "概览", items: [{ id: "overview", label: "运行总览", icon: "grid" }] },
    {
      group: "对话", items: [
        { id: "models", label: "模型接入", icon: "plug" },
        { id: "personas", label: "人格", icon: "user" },
        { id: "memories", label: "记忆", icon: "memory" },
        { id: "replies", label: "回复设置", icon: "chat" },
        { id: "capabilities", label: "能力开关", icon: "terminal" },
        { id: "admins", label: "管理员", icon: "shield" }
      ]
    },
    { group: "账号", items: [{ id: "qzone", label: "QQ空间", icon: "qzone" }, { id: "likes", label: "名片赞", icon: "heart" }, { id: "house", label: "她的家", icon: "home", href: "/v2/house.html?v=20261107r6" }] },
    {
      group: "服务", items: [
        { id: "astrbot", label: "AstrBot", icon: "bot" },
        { id: "snowluma", label: "SnowLuma", icon: "monitor" },
        { id: "novnc", label: "QQ 扫码", icon: "qr" }
      ]
    },
    {
      group: "系统", items: [
        { id: "logs", label: "运行日志", icon: "logs" },
        { id: "maintenance", label: "维护中心", icon: "drive" },
        { id: "credentials", label: "访问凭据", icon: "key" }
      ]
    }
  ];
})();
