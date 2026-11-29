"use strict";

/**
 * bugreport.js —— 启动器 Bug 收集模块（零依赖，挂载在既有面板 server.js 上）
 *
 * 对外两套入口：
 *   1) 启动器：POST /api/bugreport      （Header: X-Report-Key）
 *   2) 后台页面：/bugs  + /bugs/api/*    （Cookie 会话）
 *
 * 改动原则：所有逻辑在本文件内，server.js 只加 require + 路由委托两处。
 */

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const APP_DIR = __dirname;
const ROOT_DIR = path.resolve(APP_DIR, "..");
const DATA_DIR = process.env.BUGREPORT_DATA_DIR || path.join(ROOT_DIR, "data", "bugs");
const REPORTS_DIR = path.join(DATA_DIR, "reports");
const FILES_DIR = path.join(DATA_DIR, "files");
const STATE_PATH = path.join(DATA_DIR, "state.json");
const CONFIG_PATH = process.env.BUGREPORT_CONFIG_PATH || path.join(ROOT_DIR, "bugs.json");
const PAGE_PATH = path.join(APP_DIR, "web", "bugs.html");

const DEFAULTS = {
  enabled: true,
  app_name: "launcher",
  session_hours: 12,
  retention_days: 90,
  limits: {
    max_body_bytes: 24 * 1024 * 1024, // 3 个满额 5MiB 附件 Base64 后约 20MiB，留余量
    max_attachment_bytes: 5 * 1024 * 1024,
    max_attachments: 3,
    per_ip_per_min: 20,
    per_key_per_day: 800,
  },
  report_keys: [],
  login: { username: "root", password: "fjx07260726" },
};

const STATUSES = ["new", "triaged", "fixed", "ignored"];

// ---------------------------------------------------------------------------
// 配置
// ---------------------------------------------------------------------------

let configCache = null;

function hashPassword(password, salt) {
  const useSalt = salt || crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(String(password), useSalt, 64).toString("hex");
  return { salt: useSalt, hash };
}

function verifyPassword(password, salt, hash) {
  try {
    const calc = crypto.scryptSync(String(password), salt, 64);
    const expected = Buffer.from(hash, "hex");
    if (calc.length !== expected.length) return false;
    return crypto.timingSafeEqual(calc, expected);
  } catch {
    return false;
  }
}

// 账号列表：兼容旧的单账号 login，同时支持 logins 数组。
// 所有账号权限一致（登录即管理员），只是名字不同、方便多人各用各的。
function loginEntries(cfg) {
  const out = [];
  const push = (item) => {
    if (!item || typeof item !== "object") return;
    const name = String(item.username || "").trim();
    if (!name || !item.password_hash) return;
    if (out.some((o) => o.username === name)) return;
    out.push({ username: name, salt: item.salt, password_hash: item.password_hash });
  };
  if (cfg && cfg.login) push(cfg.login);
  if (cfg && Array.isArray(cfg.logins)) cfg.logins.forEach(push);
  return out;
}

function hasAnyLogin(raw) {
  if (!raw || typeof raw !== "object") return false;
  if (raw.login && raw.login.password_hash) return true;
  return Array.isArray(raw.logins) && raw.logins.some((x) => x && x.password_hash);
}

function freshConfig() {
  const login = DEFAULTS.login;
  const { salt, hash } = hashPassword(login.password);
  return {
    enabled: true,
    app_name: DEFAULTS.app_name,
    session_secret: crypto.randomBytes(32).toString("hex"),
    session_hours: DEFAULTS.session_hours,
    retention_days: DEFAULTS.retention_days,
    limits: { ...DEFAULTS.limits },
    report_keys: [
      {
        key: crypto.randomBytes(24).toString("hex"),
        label: "launcher-default",
        enabled: true,
        created_at: new Date().toISOString(),
      },
    ],
    login: { username: login.username, salt, password_hash: hash },
  };
}

function loadConfig() {
  if (configCache) return configCache;
  let raw = null;
  try {
    raw = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
  } catch {
    raw = null;
  }
  if (!hasAnyLogin(raw)) {
    raw = freshConfig();
    try {
      fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
      fs.writeFileSync(CONFIG_PATH, JSON.stringify(raw, null, 2), { mode: 0o600 });
    } catch (err) {
      console.warn("[bugreport] cannot write config:", err.message);
    }
  }
  const merged = {
    ...raw,
    limits: { ...DEFAULTS.limits, ...(raw.limits || {}) },
    report_keys: Array.isArray(raw.report_keys) ? raw.report_keys : [],
  };
  if (!merged.session_secret) merged.session_secret = crypto.randomBytes(32).toString("hex");
  configCache = merged;
  return merged;
}

function reloadConfig() {
  configCache = null;
  return loadConfig();
}

function ensureDirs() {
  for (const dir of [DATA_DIR, REPORTS_DIR, FILES_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------

function json(response, status, data) {
  const body = JSON.stringify(data);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(body);
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function clip(value, max) {
  const text = typeof value === "string" ? value : value == null ? "" : String(value);
  return text.length > max ? text.slice(0, max) : text;
}

function readBody(request, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    request.on("data", (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > maxBytes) {
        done = true;
        // 停止消费但先不掐 socket，让上层能把 413 JSON 发回去
        request.pause();
        request.removeAllListeners("data");
        const err = new Error("payload too large");
        err.code = "TOO_LARGE";
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      if (!done) resolve(Buffer.concat(chunks));
    });
    request.on("error", () => {
      if (!done) {
        done = true;
        reject(new Error("request aborted"));
      }
    });
  });
}

async function readJson(request, maxBytes) {
  const buf = await readBody(request, maxBytes);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString("utf8"));
  } catch {
    const err = new Error("invalid json");
    err.code = "BAD_JSON";
    throw err;
  }
}

function clientIp(request) {
  const fwd = String(request.headers["x-forwarded-for"] || "").split(",")[0].trim();
  if (fwd) return fwd;
  const real = String(request.headers["x-real-ip"] || "").trim();
  if (real) return real;
  return (request.socket && request.socket.remoteAddress) || "unknown";
}

function parseCookies(request) {
  const raw = String(request.headers.cookie || "");
  const out = {};
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const name = part.slice(0, idx).trim();
    if (!name) continue;
    out[name] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

// ---------------------------------------------------------------------------
// 限流（内存滑动窗口，够用；重启清零无所谓）
// ---------------------------------------------------------------------------

const ipHits = new Map(); // ip -> [ts]
const keyHits = new Map(); // label -> { day, count }
const loginFails = new Map(); // ip -> { count, until }

function rateLimitIp(ip, limit) {
  const now = Date.now();
  const windowMs = 60 * 1000;
  const arr = (ipHits.get(ip) || []).filter((ts) => now - ts < windowMs);
  if (arr.length >= limit) {
    ipHits.set(ip, arr);
    return false;
  }
  arr.push(now);
  ipHits.set(ip, arr);
  if (ipHits.size > 5000) ipHits.clear();
  return true;
}

function rateLimitKey(label, limit) {
  const day = new Date().toISOString().slice(0, 10);
  const cur = keyHits.get(label);
  if (!cur || cur.day !== day) {
    keyHits.set(label, { day, count: 1 });
    return true;
  }
  if (cur.count >= limit) return false;
  cur.count += 1;
  return true;
}

// ---------------------------------------------------------------------------
// 会话
// ---------------------------------------------------------------------------

function signSession(payload) {
  const cfg = loadConfig();
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const mac = crypto
    .createHmac("sha256", cfg.session_secret)
    .update(body)
    .digest("base64url");
  return body + "." + mac;
}

function verifySession(token) {
  if (!token || token.indexOf(".") < 0) return null;
  const cfg = loadConfig();
  const [body, mac] = token.split(".");
  const expect = crypto
    .createHmac("sha256", cfg.session_secret)
    .update(body)
    .digest("base64url");
  if (!safeEqual(mac, expect)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (!payload.exp || payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

function currentUser(request) {
  const cookies = parseCookies(request);
  return verifySession(cookies.bug_session);
}

function setSessionCookie(response, payload, hours) {
  const token = signSession(payload);
  const maxAge = Math.round(hours * 3600);
  response.setHeader(
    "Set-Cookie",
    `bug_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`
  );
}

function clearSessionCookie(response) {
  response.setHeader("Set-Cookie", "bug_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0");
}

// ---------------------------------------------------------------------------
// 存储与聚合索引
// ---------------------------------------------------------------------------

const issues = new Map(); // fingerprint -> issue
const issueReports = new Map(); // fingerprint -> [reportMeta]
let stateCache = null;
let indexReady = false;

function loadState() {
  if (stateCache) return stateCache;
  try {
    stateCache = JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
  } catch {
    stateCache = { issues: {} };
  }
  if (!stateCache.issues) stateCache.issues = {};
  return stateCache;
}

let stateTimer = null;
function saveStateSoon() {
  if (stateTimer) return;
  stateTimer = setTimeout(() => {
    stateTimer = null;
    try {
      const state = loadState();
      fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 1));
    } catch (err) {
      console.warn("[bugreport] save state failed:", err.message);
    }
  }, 800);
}

function reportFileFor(dateStr) {
  return path.join(REPORTS_DIR, `${dateStr}.jsonl`);
}

function listReportFiles() {
  try {
    return fs
      .readdirSync(REPORTS_DIR)
      .filter((name) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name))
      .sort();
  } catch {
    return [];
  }
}

function touchIssue(record) {
  const fp = record.fingerprint;
  const state = loadState().issues[fp] || {};
  let issue = issues.get(fp);
  if (!issue) {
    issue = {
      fingerprint: fp,
      count: 0,
      first_seen: record.received_at,
      last_seen: record.received_at,
      title: record.title,
      type: record.report_type,
      app: record.app,
      versions: {},
      devices: {},
      channels: {},
      clients: {},
      last_id: record.id,
      last_version: record.app_version,
      status: state.status || "new",
      note: state.note || "",
      updated_at: state.updated_at || "",
    };
    issues.set(fp, issue);
  }
  issue.count += 1;
  if (record.received_at > issue.last_seen) issue.last_seen = record.received_at;
  if (record.received_at < issue.first_seen) issue.first_seen = record.received_at;
  issue.last_id = record.id;
  issue.last_version = record.app_version;
  if (!issue.title) issue.title = record.title;
  const bump = (bucket, key) => {
    if (!key) return;
    bucket[key] = (bucket[key] || 0) + 1;
  };
  bump(issue.versions, record.app_version);
  bump(issue.channels, record.channel);
  bump(issue.devices, deviceKey(record.device));
  bump(issue.clients, record.client_id);

  const metas = issueReports.get(fp) || [];
  metas.push({
    id: record.id,
    received_at: record.received_at,
    occurred_at: record.occurred_at,
    app_version: record.app_version,
    client_id: record.client_id,
    title: record.title,
  });
  if (metas.length > 80) metas.splice(0, metas.length - 80);
  issueReports.set(fp, metas);
  return issue;
}

function deviceKey(device) {
  if (!device || typeof device !== "object") return "";
  const parts = [device.os, device.os_version, device.arch].filter(Boolean);
  return parts.join(" ");
}

function buildIndex() {
  if (indexReady) return;
  ensureDirs();
  issues.clear();
  issueReports.clear();
  for (const name of listReportFiles()) {
    const file = path.join(REPORTS_DIR, name);
    let text = "";
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        const record = JSON.parse(line);
        if (!record || !record.fingerprint) continue;
        touchIssue(record);
      } catch {
        // 半行写入或损坏行，跳过
      }
    }
  }
  indexReady = true;
  pruneFiles();
}

function appendReport(record) {
  const date = record.received_at.slice(0, 10);
  const file = reportFileFor(date);
  fs.appendFileSync(file, JSON.stringify(record) + "\n");
}

function pruneFiles() {
  const cfg = loadConfig();
  const days = Number(cfg.retention_days) || 0;
  if (days <= 0) return;
  const cutoff = Date.now() - days * 86400 * 1000;
  for (const name of listReportFiles()) {
    const date = name.slice(0, 10);
    const ts = Date.parse(date + "T00:00:00Z");
    if (ts && ts < cutoff) {
      try {
        fs.unlinkSync(path.join(REPORTS_DIR, name));
      } catch {
        // ignore
      }
    }
  }
  // 附件目录名以报告 ID 开头（ID 前缀即日期），随保留期一并清理
  try {
    for (const name of fs.readdirSync(FILES_DIR)) {
      const m = /^(\d{4})(\d{2})(\d{2})/.exec(name);
      if (!m) continue;
      const ts = Date.parse(`${m[1]}-${m[2]}-${m[3]}T00:00:00Z`);
      if (ts && ts < cutoff) {
        fs.rmSync(path.join(FILES_DIR, name), { recursive: true, force: true });
      }
    }
  } catch {
    // ignore
  }
}

function makeId() {
  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
  return stamp + "-" + crypto.randomBytes(3).toString("hex");
}

/**
 * 指纹只由「异常类型 + 堆栈关键帧」决定，不含版本号：
 * 同一个 bug 在 2.3.0 和 2.3.1 都出现时要聚成一条，版本只作为维度统计。
 * 没有堆栈（用户手动反馈）时才退化为用标题。
 */
function fingerprintOf(parts) {
  const stack = normalizeStack(parts.stack);
  let basis;
  if (stack) {
    const frames = stack
      .split("\n")
      .filter((line) => line && !line.startsWith("at System."))
      .slice(0, 6)
      .join("\n");
    basis = String(parts.type || "") + "|" + (frames || stack.split("\n")[0]);
  } else {
    basis = String(parts.type || "") + "|" + String(parts.title || "");
  }
  return crypto.createHash("sha1").update(basis).digest("hex").slice(0, 16);
}

// 堆栈里带随机数的行会让指纹每次都不同，先做一轮归一化
function normalizeStack(stack) {
  return String(stack || "")
    .split("\n")
    .slice(0, 40)
    .map((line) =>
      line
        .replace(/0x[0-9a-fA-F]+/g, "0xX")
        .replace(/\b\d{3,}\b/g, "N")
        .replace(/GUID[: ]?[0-9a-fA-F-]{36}/g, "GUID")
        .trim()
    )
    .join("\n");
}

// ---------------------------------------------------------------------------
// 附件
// ---------------------------------------------------------------------------

// 允许的扩展名与 MIME；SVG/HTML/可执行文件一律不收
const ATTACH_EXTS = new Set(["log", "txt", "json", "zip", "png", "jpg", "jpeg", "webp"]);
const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp"]);
const ATTACH_MIMES = new Set([
  "text/plain",
  "application/json",
  "application/zip",
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/octet-stream",
]);
const MAX_NAME_CHARS = 200;
const MAX_IMAGE_PIXELS = 40 * 1024 * 1024; // 40MP，防解码炸弹

function safeFileName(name) {
  const base = path.basename(String(name || "file"));
  const cleaned = base
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, "_")
    .replace(/^\.+/, "_")
    .slice(0, 80);
  return cleaned || "file";
}

function attError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function extOf(name) {
  const m = /\.([A-Za-z0-9]+)$/.exec(name);
  return m ? m[1].toLowerCase() : "";
}

function humanMiB(bytes) {
  return (bytes / (1024 * 1024)).toFixed(1) + " MiB";
}

/**
 * 严格 Base64：只允许标准字母表、'=' 只能在结尾且最多两个、
 * 长度合法，并且回编码一致（Buffer.from 对非法字符是静默忽略的，
 * 必须回程比对才能发现 0 长度/被吞字符）。返回 Buffer 或 null。
 */
function strictDecodeBase64(value) {
  if (typeof value !== "string" || !value.length) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
  if (value.length % 4 === 1) return null;
  let buf;
  try {
    buf = Buffer.from(value, "base64");
  } catch {
    return null;
  }
  if (!buf.length) return null;
  const strip = (s) => s.replace(/=+$/, "");
  if (strip(buf.toString("base64")) !== strip(value)) return null;
  return buf;
}

/** PNG IHDR 宽高 */
function pngSize(buf) {
  if (buf.length < 24) return null;
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (!buf.subarray(0, 8).equals(sig)) return null;
  const w = buf.readUInt32BE(16);
  const h = buf.readUInt32BE(20);
  return w && h ? { w, h } : null;
}

/** JPEG 扫描 SOFn 取宽高 */
function jpegSize(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) {
      i += 1;
      continue;
    }
    const marker = buf[i + 1];
    if (marker === 0xff) {
      i += 1;
      continue;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      i += 2;
      continue;
    }
    if (i + 4 > buf.length) return null;
    const len = buf.readUInt16BE(i + 2);
    if (len < 2) return null;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (i + 9 > buf.length) return null;
      const h = buf.readUInt16BE(i + 5);
      const w = buf.readUInt16BE(i + 7);
      return w && h ? { w, h } : null;
    }
    i += 2 + len;
  }
  return null;
}

/** WebP VP8/VP8L/VP8X 宽高 */
function webpSize(buf) {
  if (buf.length < 30) return null;
  if (buf.toString("latin1", 0, 4) !== "RIFF" || buf.toString("latin1", 8, 12) !== "WEBP") return null;
  const chunk = buf.toString("latin1", 12, 16);
  try {
    if (chunk === "VP8 ") {
      const w = buf.readUInt16LE(26) & 0x3fff;
      const h = buf.readUInt16LE(28) & 0x3fff;
      return w && h ? { w, h } : null;
    }
    if (chunk === "VP8L") {
      const bits = buf.readUInt32LE(21);
      const w = (bits & 0x3fff) + 1;
      const h = ((bits >> 14) & 0x3fff) + 1;
      return { w, h };
    }
    if (chunk === "VP8X") {
      const w = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
      const h = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
      return { w, h };
    }
  } catch {
    return null;
  }
  return null;
}

/** 图片只认签名与可解析尺寸，限制像素总量；非图片仅存档不解析 */
function imageMime(buf, ext) {
  const size =
    ext === "png" ? pngSize(buf) : ext === "webp" ? webpSize(buf) : jpegSize(buf);
  if (!size) return null;
  if (size.w * size.h > MAX_IMAGE_PIXELS) return { tooBig: true };
  return { mime: ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg" };
}

/**
 * 校验 attachments 数组（入库前全部完成，任何一项不合法都抛错，
 * 绝不静默丢附件后仍返回成功）。返回规范化列表。
 */
function validateAttachments(list, limits) {
  if (list == null) return [];
  if (!Array.isArray(list)) throw attError(400, "attachments 必须是数组");
  if (list.length > limits.max_attachments) {
    throw attError(413, `附件数量超过上限（最多 ${limits.max_attachments} 个）`);
  }
  const out = [];
  let total = 0;
  const maxTotal = limits.max_attachments * limits.max_attachment_bytes;
  for (let idx = 0; idx < list.length; idx++) {
    const item = list[idx];
    const no = `第 ${idx + 1} 个附件`;
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw attError(400, `${no}格式不正确`);
    }
    const rawName = item.name;
    if (typeof rawName !== "string" || !rawName.trim()) {
      throw attError(400, `${no}缺少文件名`);
    }
    if (rawName.length > MAX_NAME_CHARS) {
      throw attError(400, `${no}文件名过长（最多 ${MAX_NAME_CHARS} 字符）`);
    }
    if (/[\x00-\x1f\x7f]/.test(rawName)) {
      throw attError(400, `${no}文件名含有控制字符`);
    }
    const name = safeFileName(rawName);
    const ext = extOf(name);
    if (!ATTACH_EXTS.has(ext)) {
      throw attError(
        400,
        `${no}（${name}）类型不支持，允许：log/txt/json/zip/png/jpg/jpeg/webp`
      );
    }
    const buf = strictDecodeBase64(item.data);
    if (!buf) throw attError(400, `${no}（${name}）不是有效的 Base64 内容`);
    if (buf.length > limits.max_attachment_bytes) {
      throw attError(
        413,
        `${no}（${name}）超过单文件上限 ${humanMiB(limits.max_attachment_bytes)}`
      );
    }
    total += buf.length;
    if (total > maxTotal) {
      throw attError(413, `附件总大小超过上限 ${humanMiB(maxTotal)}`);
    }
    // 客户端声明了 size/sha256 就必须对得上，不能只信声明
    if (item.size != null) {
      const n = Number(item.size);
      if (!Number.isSafeInteger(n) || n < 0 || n !== buf.length) {
        throw attError(400, `${no}（${name}）声明的 size 与实际不符`);
      }
    }
    const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
    if (item.sha256 != null) {
      if (
        typeof item.sha256 !== "string" ||
        !/^[0-9a-fA-F]{64}$/.test(item.sha256) ||
        item.sha256.toLowerCase() !== sha256
      ) {
        throw attError(400, `${no}（${name}）sha256 校验失败`);
      }
    }
    let mime;
    if (IMAGE_EXTS.has(ext)) {
      const info = imageMime(buf, ext);
      if (!info) throw attError(400, `${no}（${name}）不是有效的图片文件`);
      if (info.tooBig) {
        throw attError(413, `${no}（${name}）图片尺寸超出限制`);
      }
      mime = info.mime;
    } else {
      mime = ext === "json" ? "application/json" : ext === "zip" ? "application/zip" : "text/plain";
    }
    if (item.content_type != null) {
      if (typeof item.content_type !== "string") {
        throw attError(400, `${no}（${name}）content_type 不合法`);
      }
      const declared = item.content_type.split(";")[0].trim().toLowerCase();
      if (!ATTACH_MIMES.has(declared)) {
        throw attError(400, `${no}（${name}）content_type 不被接受`);
      }
      if (declared !== "application/octet-stream" && declared !== mime) {
        throw attError(400, `${no}（${name}）content_type 与文件实际类型不符`);
      }
    }
    out.push({ name, buf, size: buf.length, sha256, mime });
  }
  return out;
}

function saveAttachments(reportId, validated) {
  if (!validated.length) return [];
  const dir = path.join(FILES_DIR, reportId);
  fs.mkdirSync(dir, { recursive: true });
  const now = new Date().toISOString();
  // 存储名带序号前缀：同名附件不会互相覆盖，也不拿原始文件名拼路径
  return validated.map((v, i) => {
    const stored = `${i}_${v.name}`;
    fs.writeFileSync(path.join(dir, stored), v.buf, { mode: 0o600 });
    return {
      name: v.name,
      size: v.size,
      content_type: v.mime,
      sha256: v.sha256,
      stored,
      created_at: now,
    };
  });
}

function removeAttachmentDir(reportId) {
  try {
    fs.rmSync(path.join(FILES_DIR, reportId), { recursive: true, force: true });
  } catch {
    // 清理失败只告警，不掩盖主流程错误
    console.warn("[bugreport] cleanup attachments failed for", reportId);
  }
}

// ---------------------------------------------------------------------------
// 上报接口
// ---------------------------------------------------------------------------

const seenRecent = new Map(); // client|fingerprint -> ts

function findKey(rawKey) {
  const cfg = loadConfig();
  for (const item of cfg.report_keys) {
    if (!item || item.enabled === false) continue;
    if (item.key && safeEqual(item.key, rawKey)) return item;
  }
  return null;
}

async function handleReport(request, response) {
  const cfg = loadConfig();
  if (!cfg.enabled) {
    json(response, 503, { ok: false, error: "bug report disabled" });
    return;
  }
  const rawKey = String(request.headers["x-report-key"] || "").trim();
  const keyItem = rawKey ? findKey(rawKey) : null;
  if (!keyItem) {
    json(response, 401, { ok: false, error: "invalid report key" });
    return;
  }
  const ip = clientIp(request);
  const limits = cfg.limits;
  if (!rateLimitIp(ip, limits.per_ip_per_min)) {
    json(response, 429, { ok: false, error: "too many requests" });
    return;
  }
  if (!rateLimitKey(keyItem.label, limits.per_key_per_day)) {
    json(response, 429, { ok: false, error: "daily quota exceeded" });
    return;
  }

  let body;
  try {
    body = await readJson(request, limits.max_body_bytes);
  } catch (err) {
    const code = err.code === "TOO_LARGE" ? 413 : 400;
    json(response, code, { ok: false, error: err.message });
    return;
  }

  const title = clip(body.title || body.message || "(untitled)", 200).trim() || "(untitled)";
  const stack = clip(body.stack || body.traceback || "", 60000);
  const appVersion = clip(body.app_version || body.version || "", 40);
  const reportType = ["crash", "error", "feedback", "manual"].includes(body.report_type)
    ? body.report_type
    : "error";
  const clientId = clip(body.client_id || "", 64);

  // 附件先全部校验，任何一项不合法直接 400/413，不会静默丢附件
  let attValidated = [];
  try {
    attValidated = validateAttachments(body.attachments, limits);
  } catch (err) {
    json(response, err.status || 400, { ok: false, error: err.message });
    return;
  }

  // 指纹一律由服务端计算，客户端传的只作参考存进 extra，
  // 避免客户端规则变动导致同一问题被拆成多条。
  const fingerprint = fingerprintOf({
    type: reportType,
    title,
    stack,
  });

  const now = Date.now();
  let idemKey = null;

  if (!attValidated.length) {
    // 无附件：同一设备同一问题 10 分钟内不重复入库，避免崩溃循环刷屏
    const dedupeKey = (clientId || ip) + "|" + fingerprint;
    const last = seenRecent.get(dedupeKey) || 0;
    if (now - last < 10 * 60 * 1000) {
      json(response, 200, { ok: true, duplicate: true, fingerprint });
      return;
    }
    seenRecent.set(dedupeKey, now);
    if (seenRecent.size > 5000) seenRecent.clear();
  } else {
    // 有附件：用户明确提交的文件不能因为 duplicate 被丢掉。
    // 改按「客户端 + 指纹 + 附件内容哈希」做 10 分钟幂等：
    // 离线重试同一份请求返回原报告号，不再重复入库/存盘；
    // 附件不同（哪怕指纹相同）则照常入库。
    const contentKey = attValidated
      .map((a) => `${a.name}:${a.size}:${a.sha256}`)
      .join("|");
    idemKey =
      (clientId || ip) + "|" + fingerprint + "|" +
      crypto.createHash("sha256").update(contentKey).digest("hex");
    const prev = seenRecent.get(idemKey);
    if (prev && typeof prev === "object" && now - prev.ts < 10 * 60 * 1000) {
      json(response, 200, {
        ok: true,
        id: prev.id,
        fingerprint,
        duplicate: true,
        issue_count: prev.issue_count,
        attachments: prev.attachments,
      });
      return;
    }
  }

  const id = makeId();
  const attachments = saveAttachments(id, attValidated);
  const attachmentsPublic = attachments.map(({ name, size, content_type, sha256 }) => ({
    name,
    size,
    content_type,
    sha256,
  }));

  const record = {
    id,
    fingerprint,
    received_at: new Date().toISOString(),
    occurred_at: clip(body.occurred_at || "", 40) || new Date().toISOString(),
    app: clip(body.app || cfg.app_name, 40),
    app_version: appVersion,
    channel: clip(body.channel || "", 30),
    report_type: reportType,
    title,
    detail: clip(body.detail || body.description || "", 8000),
    stack,
    logs: clip(body.logs || "", 200000),
    device: body.device && typeof body.device === "object" ? body.device : {},
    user: body.user && typeof body.user === "object" ? body.user : {},
    client_id: clientId,
    client_fingerprint: clip(body.fingerprint || "", 32),
    session_id: clip(body.session_id || "", 64),
    extra: body.extra && typeof body.extra === "object" ? body.extra : {},
    attachments,
    source_ip: ip,
    source_ua: clip(request.headers["user-agent"] || "", 200),
    key_label: keyItem.label,
  };

  try {
    buildIndex();
    appendReport(record);
    const issue = touchIssue(record);
    if (idemKey) {
      seenRecent.set(idemKey, {
        ts: now,
        id,
        issue_count: issue.count,
        attachments: attachmentsPublic,
      });
      if (seenRecent.size > 5000) seenRecent.clear();
    }
    json(response, 200, {
      ok: true,
      id,
      fingerprint,
      duplicate: false,
      issue_count: issue.count,
      attachments: attachmentsPublic,
    });
  } catch (err) {
    // 入库失败：清理本次暂存的附件目录，不留孤儿文件
    removeAttachmentDir(id);
    console.error("[bugreport] save failed:", err.message);
    json(response, 500, { ok: false, error: "save failed" });
  }
}

function findReport(id) {
  for (const name of listReportFiles().reverse()) {
    const file = path.join(REPORTS_DIR, name);
    if (!fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, "utf8");
    if (!text.includes(id)) continue;
    for (const line of text.split("\n")) {
      if (!line.trim() || !line.includes(id)) continue;
      try {
        const record = JSON.parse(line);
        if (record.id === id) return record;
      } catch {
        // ignore
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// 页面接口
// ---------------------------------------------------------------------------

function requireUser(request, response) {
  const user = currentUser(request);
  if (!user) {
    json(response, 401, { ok: false, error: "unauthorized" });
    return null;
  }
  return user;
}

// 写操作要求自定义头，配合 SameSite=Lax 防跨站提交
function requireAction(request, response) {
  if (request.headers["x-bug-action"] === "1") return true;
  json(response, 403, { ok: false, error: "missing action header" });
  return false;
}

async function handleLogin(request, response) {
  const cfg = loadConfig();
  const ip = clientIp(request);
  const fail = loginFails.get(ip);
  const now = Date.now();
  if (fail && fail.until > now) {
    json(response, 429, {
      ok: false,
      error: "too many attempts",
      retry_after: Math.ceil((fail.until - now) / 1000),
    });
    return;
  }
  let body;
  try {
    body = await readJson(request, 8192);
  } catch {
    json(response, 400, { ok: false, error: "invalid json" });
    return;
  }
  const username = String(body.username || "").trim();
  const password = String(body.password || "");
  // 多账号：逐个比对用户名，密码永远走一遍 scrypt，避免用时间差探出账号是否存在
  const entries = loginEntries(cfg);
  let matched = null;
  for (const item of entries) {
    if (safeEqual(username, item.username)) matched = item;
  }
  const probe = matched || entries[0] || { salt: "0".repeat(32), password_hash: "" };
  const okPass = verifyPassword(password, probe.salt, probe.password_hash);
  const okUser = !!matched;
  if (!okUser || !okPass) {
    const count = (fail && fail.count ? fail.count : 0) + 1;
    const until = count >= 5 ? now + 15 * 60 * 1000 : 0;
    loginFails.set(ip, { count: until ? 0 : count, until });
    json(response, 401, { ok: false, error: "账号或密码不正确" });
    return;
  }
  loginFails.delete(ip);
  const hours = Number(cfg.session_hours) || 12;
  setSessionCookie(
    response,
    { u: username, exp: Date.now() + hours * 3600 * 1000 },
    hours
  );
  json(response, 200, { ok: true, username });
}

function issueList(url) {
  buildIndex();
  const status = url.searchParams.get("status") || "";
  const type = url.searchParams.get("type") || "";
  const q = (url.searchParams.get("q") || "").trim().toLowerCase();
  const version = url.searchParams.get("version") || "";
  const page = Math.max(1, parseInt(url.searchParams.get("page") || "1", 10) || 1);
  const size = Math.min(100, Math.max(5, parseInt(url.searchParams.get("size") || "30", 10) || 30));

  let list = Array.from(issues.values());
  if (status && status !== "all") list = list.filter((it) => it.status === status);
  if (type) list = list.filter((it) => it.type === type);
  if (version) list = list.filter((it) => it.versions[version]);
  if (q) {
    list = list.filter(
      (it) =>
        String(it.title || "").toLowerCase().includes(q) ||
        String(it.fingerprint || "").includes(q) ||
        String(it.last_id || "").includes(q)
    );
  }
  list.sort((a, b) => String(b.last_seen).localeCompare(String(a.last_seen)));

  const total = list.length;
  const start = (page - 1) * size;
  const items = list.slice(start, start + size).map((it) => ({
    fingerprint: it.fingerprint,
    title: it.title,
    type: it.type,
    status: it.status,
    count: it.count,
    first_seen: it.first_seen,
    last_seen: it.last_seen,
    last_id: it.last_id,
    versions: Object.keys(it.versions).slice(0, 4),
    devices: Object.keys(it.devices).filter(Boolean).length,
    clients: Object.keys(it.clients).filter(Boolean).length,
    note: it.note || "",
  }));
  return { ok: true, total, page, size, items };
}

function statsOf() {
  buildIndex();
  const list = Array.from(issues.values());
  const today = new Date().toISOString().slice(0, 10);
  let todayNew = 0;
  let unresolved = 0;
  const versionCount = {};
  for (const it of list) {
    if (String(it.first_seen).slice(0, 10) === today) todayNew += 1;
    if (it.status === "new" || it.status === "triaged") unresolved += 1;
    for (const [v, c] of Object.entries(it.versions)) {
      if (v) versionCount[v] = (versionCount[v] || 0) + c;
    }
  }
  const topVersions = Object.entries(versionCount)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([version, count]) => ({ version, count }));
  return {
    ok: true,
    issues: list.length,
    today_new: todayNew,
    unresolved,
    reports: list.reduce((sum, it) => sum + it.count, 0),
    top_versions: topVersions,
  };
}

function detailOf(fingerprint) {
  buildIndex();
  const issue = issues.get(fingerprint);
  if (!issue) return null;
  const metas = (issueReports.get(fingerprint) || []).slice().reverse().slice(0, 20);
  const samples = metas.map((meta) => {
    const record = findReport(meta.id);
    if (!record) return { ...meta, missing: true };
    return {
      id: record.id,
      title: record.title,
      detail: record.detail,
      stack: record.stack,
      logs: record.logs,
      device: record.device,
      user: record.user,
      app_version: record.app_version,
      channel: record.channel,
      occurred_at: record.occurred_at,
      received_at: record.received_at,
      attachments: record.attachments || [],
      extra: record.extra,
    };
  });
  return { ok: true, issue, samples };
}


// ---------------------------------------------------------------------------
// 导出：把某个 issue 下的全部反馈（不截断到 20 条）汇成一份 Markdown
// ---------------------------------------------------------------------------
function mdCell(value) {
  if (value && typeof value === "object") {
    const flat = [value.nickname, value.name, value.id, value.user_id, value.uid, value.qq]
      .filter(function (v) { return v != null && v !== ""; });
    value = flat.length ? Array.from(new Set(flat.map(String))).join(" / ") : "";
  }
  const text = String(value == null ? "" : value)
    .replace(/\r?\n/g, " ")
    .replace(/\|/g, "\\|")
    .slice(0, 300);
  return text || "-";
}

function fmtTs(value) {
  if (!value) return "-";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  try {
    const s = d.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
    return s + "（北京时间）";
  } catch {
    return d.toISOString();
  }
}

function fenceFor(text) {
  return String(text || "").includes("````") ? "~~~~" : "````";
}

function exportIssueMarkdown(fingerprint) {
  buildIndex();
  const issue = issues.get(fingerprint);
  if (!issue) return null;

  const metas = (issueReports.get(fingerprint) || []).slice();
  metas.sort((a, b) => String(a.received_at || "").localeCompare(String(b.received_at || "")));

  const out = [];
  const versions = Object.keys(issue.versions || {});
  out.push("# " + (issue.title || "(无标题)"));
  out.push("");
  out.push("| 字段 | 值 |");
  out.push("| --- | --- |");
  out.push("| 指纹 | `" + issue.fingerprint + "` |");
  out.push("| 状态 | " + mdCell(issue.status) + " |");
  out.push("| 类型 | " + mdCell(issue.type) + " |");
  out.push("| 来源 | " + mdCell(issue.app) + " |");
  out.push("| 上报次数 | " + (issue.count || metas.length) + " |");
  out.push("| 受影响版本 | " + mdCell(versions.join(", ")) + " |");
  out.push("| 首次出现 | " + fmtTs(issue.first_seen) + " |");
  out.push("| 最近出现 | " + fmtTs(issue.last_seen) + " |");
  if (issue.note) out.push("| 处理备注 | " + mdCell(issue.note) + " |");
  out.push("");
  out.push("> 导出时间：" + fmtTs(new Date().toISOString()) + "　共 " + metas.length + " 条反馈");
  out.push("");
  out.push("---");

  let found = 0;
  metas.forEach(function (meta, index) {
    out.push("");
    out.push("## 反馈 " + (index + 1) + " / " + metas.length);
    out.push("");
    const r = findReport(meta.id);
    if (!r) {
      out.push("> 报告号 `" + meta.id + "` 的记录文件已不存在。");
      return;
    }
    found += 1;

    out.push("| 字段 | 值 |");
    out.push("| --- | --- |");
    out.push("| 报告号 | `" + r.id + "` |");
    out.push("| 标题 | " + mdCell(r.title) + " |");
    out.push("| 版本 | " + mdCell(r.app_version) + " |");
    out.push("| 渠道 | " + mdCell(r.channel) + " |");
    out.push("| 用户 | " + mdCell(r.user) + " |");
    out.push("| 发生时间 | " + fmtTs(r.occurred_at) + " |");
    out.push("| 收到时间 | " + fmtTs(r.received_at) + " |");
    out.push("");

    if (r.detail) {
      const f = fenceFor(r.detail);
      out.push("### 用户描述");
      out.push("");
      out.push(f);
      out.push(String(r.detail));
      out.push(f);
      out.push("");
    }

    out.push("### 堆栈");
    out.push("");
    const fStack = fenceFor(r.stack);
    out.push(fStack);
    out.push(String(r.stack || "（没有堆栈，可能是用户手动反馈）"));
    out.push(fStack);
    out.push("");

    if (r.logs) {
      out.push("### 日志");
      out.push("");
      const fLog = fenceFor(r.logs);
      out.push(fLog);
      out.push(String(r.logs));
      out.push(fLog);
      out.push("");
    }

    const dev = r.device || {};
    const devKeys = Object.keys(dev);
    if (devKeys.length) {
      out.push("### 设备信息");
      out.push("");
      devKeys.forEach(function (k) {
        out.push("- " + k + "：" + mdCell(dev[k]));
      });
      out.push("");
    }

    if (r.extra && Object.keys(r.extra).length) {
      out.push("### 附加字段");
      out.push("");
      out.push("```json");
      out.push(JSON.stringify(r.extra, null, 2));
      out.push("```");
      out.push("");
    }

    const atts = r.attachments || [];
    if (atts.length) {
      out.push("### 附件");
      out.push("");
      atts.forEach(function (a, i) {
        const size = typeof a.size === "number" ? " · " + humanMiB(a.size) : "";
        out.push("- [" + (a.name || ("附件 " + (i + 1))) + "](/bugs/api/file?id=" + encodeURIComponent(r.id) + "&i=" + i + ")" + size);
      });
      out.push("");
    }
  });

  return { markdown: out.join("\n"), total: metas.length, found: found };
}

async function handleExport(request, response, url) {
  const fingerprint = url.searchParams.get("fingerprint") || "";
  const result = exportIssueMarkdown(fingerprint);
  if (!result) {
    json(response, 404, { ok: false, error: "issue not found" });
    return;
  }
  const issue = issues.get(fingerprint);
  const safeTitle = String((issue && issue.title) || "bug")
    .replace(/[\\/:*?"<>|\r\n\t]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40) || "bug";
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const fileName = "bug-" + safeTitle + "-" + String(fingerprint).slice(0, 8) + "-" + stamp + ".md";
  const body = Buffer.from(result.markdown, "utf8");
  response.writeHead(200, {
    "Content-Type": "text/markdown; charset=utf-8",
    "Content-Length": body.length,
    "Content-Disposition": "attachment; filename=\"bug.md\"; filename*=UTF-8''" + encodeURIComponent(fileName),
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(body);
}

async function updateIssue(request, response) {
  if (!requireAction(request, response)) return;
  let body;
  try {
    body = await readJson(request, 16384);
  } catch {
    json(response, 400, { ok: false, error: "invalid json" });
    return;
  }
  const fp = String(body.fingerprint || "");
  buildIndex();
  const issue = issues.get(fp);
  if (!issue) {
    json(response, 404, { ok: false, error: "issue not found" });
    return;
  }
  const state = loadState();
  const record = state.issues[fp] || {};
  if (body.status && STATUSES.includes(body.status)) {
    issue.status = body.status;
    record.status = body.status;
  }
  if (typeof body.note === "string") {
    issue.note = clip(body.note, 3000);
    record.note = issue.note;
  }
  record.updated_at = new Date().toISOString();
  issue.updated_at = record.updated_at;
  state.issues[fp] = record;
  saveStateSoon();
  json(response, 200, { ok: true, status: issue.status });
}

function serveFile(request, response, url, user) {
  const id = String(url.searchParams.get("id") || "");
  const index = parseInt(url.searchParams.get("i") || "0", 10) || 0;
  const record = findReport(id);
  if (!record) {
    json(response, 404, { ok: false, error: "not found" });
    return;
  }
  const item = (record.attachments || [])[index];
  if (!item) {
    json(response, 404, { ok: false, error: "attachment not found" });
    return;
  }
  const file = path.resolve(FILES_DIR, id, item.stored);
  const base = path.resolve(FILES_DIR);
  if (!file.startsWith(base + path.sep)) {
    json(response, 403, { ok: false, error: "forbidden" });
    return;
  }
  let data;
  try {
    data = fs.readFileSync(file);
  } catch {
    json(response, 404, { ok: false, error: "file missing" });
    return;
  }
  const KNOWN_MIMES = {
    "image/png": "image/png",
    "image/jpeg": "image/jpeg",
    "image/webp": "image/webp",
    "application/zip": "application/zip",
    "application/json": "application/json",
    "text/plain": "text/plain",
  };
  let type = KNOWN_MIMES[item.content_type] || null;
  if (!type) {
    // 兼容只有扩展名的旧记录；图片类型必须经签名验证过才可能出现在 content_type
    type = /\.(png|jpe?g|webp)$/i.test(item.name)
      ? "image/" + (item.name.split(".").pop().toLowerCase().replace("jpg", "jpeg"))
      : "application/octet-stream";
  }
  // 图片已经过签名校验，允许 inline 预览；其余一律强制下载，避免浏览器渲染
  const inline = type === "image/png" || type === "image/jpeg" || type === "image/webp";
  response.writeHead(200, {
    "Content-Type": type,
    "Content-Length": data.length,
    "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(item.name)}`,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-store",
  });
  response.end(data);
}

function servePage(response) {
  fs.readFile(PAGE_PATH, (err, data) => {
    if (err) {
      response.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("bugs.html missing");
      return;
    }
    response.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Length": data.length,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy":
        "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
    });
    response.end(data);
  });
}

// ---------------------------------------------------------------------------
// 路由入口
// ---------------------------------------------------------------------------

function match(pathname) {
  if (pathname === "/bugs" || pathname === "/bugs/" || pathname === "/bugs/index.html") return true;
  if (pathname.startsWith("/bugs/api/")) return true;
  if (pathname === "/api/bugreport" || pathname.startsWith("/api/bugreport/")) return true;
  return false;
}

async function handle(request, response, url) {
  ensureDirs();
  const method = request.method || "GET";
  const p = url.pathname;

  if (p === "/api/bugreport/ping") {
    json(response, 200, { ok: true, service: "bugreport", time: new Date().toISOString() });
    return;
  }
  if (p === "/api/bugreport" && method === "POST") {
    await handleReport(request, response);
    return;
  }

  if (p === "/bugs" || p === "/bugs/" || p === "/bugs/index.html") {
    servePage(response);
    return;
  }
  if (p === "/bugs/api/login" && method === "POST") {
    await handleLogin(request, response);
    return;
  }
  if (p === "/bugs/api/logout" && method === "POST") {
    clearSessionCookie(response);
    json(response, 200, { ok: true });
    return;
  }
  if (p === "/bugs/api/me") {
    const user = currentUser(request);
    json(response, 200, { ok: true, username: user ? user.u : "" });
    return;
  }

  const user = requireUser(request, response);
  if (!user) return;

  if (p === "/bugs/api/issues" && method === "GET") {
    json(response, 200, issueList(url));
    return;
  }
  if (p === "/bugs/api/stats" && method === "GET") {
    json(response, 200, statsOf());
    return;
  }
  if (p === "/bugs/api/issue" && method === "GET") {
    const detail = detailOf(url.searchParams.get("fingerprint") || "");
    if (!detail) {
      json(response, 404, { ok: false, error: "issue not found" });
      return;
    }
    json(response, 200, detail);
    return;
  }
  if (p === "/bugs/api/export" && method === "GET") {
    await handleExport(request, response, url);
    return;
  }
  if (p === "/bugs/api/issue" && method === "POST") {
    await updateIssue(request, response);
    return;
  }
  if (p === "/bugs/api/file" && method === "GET") {
    serveFile(request, response, url, user);
    return;
  }
  json(response, 404, { ok: false, error: "not found" });
}

module.exports = {
  match,
  handle,
  // 运维用：在别的脚本里生成密码哈希 / 新上报密钥
  hashPassword,
  configPath: CONFIG_PATH,
  dataDir: DATA_DIR,
};
