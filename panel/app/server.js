"use strict";

const crypto = require("node:crypto");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const { spawn } = require("node:child_process");
const bugreport = require("./bugreport.js");

const APP_DIR = __dirname;
const ROOT_DIR = path.resolve(APP_DIR, "..");
const CONFIG_PATH = path.join(ROOT_DIR, "config.json");
const WEB_DIR = path.join(APP_DIR, "web");
const REMOTE_AGENT_PATH = path.join(APP_DIR, "remote-agent.py");
const MAINTENANCE_AGENT_PATH = path.join(APP_DIR, "maintenance-agent.py");

let statusCache = { at: 0, value: null };
let statusPromise = null;
let personasRefreshPromise = null;
let credentialsCache = { at: 0, value: null };
let astrbotTokenCache = { token: "", at: 0 };
let providerSchemaCache = { at: 0, value: null };
let qzoneSchedulerTimer = null;
let qzoneSchedulerRunning = false;
let likeSchedulerTimer = null;
let groupApproveTimer = null;
let groupApproveRunning = false;
let friendApproveRunning = false;
let likeRunning = false;
let maintenanceSchedulerTimer = null;
let maintenanceRunning = false;

function loadConfig() {
  const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
  const resolvePath = (value) => {
    if (!value) return "";
    return path.isAbsolute(value) ? value : path.resolve(ROOT_DIR, value);
  };
  return {
    ...raw,
    runtime_mode: raw.runtime_mode === "server" ? "server" : "local",
    keyPath: resolvePath(raw.server?.key_path),
    passwordPath: resolvePath(raw.server?.password_file),
    askpassPath: resolvePath(raw.server?.askpass_path),
    secretsPath: resolvePath(raw.secrets_file),
    memoryPath: resolvePath(raw.memory_file),
    replyPath: resolvePath(raw.reply_file),
    qzonePath: resolvePath(raw.qzone_file),
  };
}

function sshBaseArgs(config) {
  const common = [
    "-p",
    String(config.server.port),
    "-o",
    "StrictHostKeyChecking=accept-new",
    "-o",
    "ConnectTimeout=8",
    "-o",
    "ServerAliveInterval=20",
    "-o",
    "ServerAliveCountMax=3",
  ];
  if (config.server.auth_mode === "password") {
    return [
      ...common,
      "-o",
      "BatchMode=no",
      "-o",
      "PubkeyAuthentication=no",
      "-o",
      "PreferredAuthentications=password",
      "-o",
      "NumberOfPasswordPrompts=1",
    ];
  }
  return [
    "-i",
    config.keyPath,
    ...common,
    "-o",
    "BatchMode=yes",
    "-o",
    "IdentitiesOnly=yes",
  ];
}

function sshEnvironment(config) {
  if (config.server.auth_mode !== "password") return {};
  return {
    QQAI_PASSWORD_FILE: config.passwordPath,
    SSH_ASKPASS: config.askpassPath,
    SSH_ASKPASS_REQUIRE: "force",
    DISPLAY: ":0",
  };
}

function runProcess(command, args, options = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: options.cwd || ROOT_DIR,
      env: { ...process.env, ...(options.env || {}) },
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let settled = false;
    const timeoutMs = options.timeoutMs || 15000;
    const timer = setTimeout(() => {
      if (!settled) {
        child.kill();
        finish(124, stdout, `${stderr}\nRequest timed out`);
      }
    }, timeoutMs);

    function finish(code, out, err) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout: out, stderr: err });
    }

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
      if (stdout.length > 8 * 1024 * 1024) child.kill();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
      if (stderr.length > 1024 * 1024) child.kill();
    });
    child.on("error", (error) => finish(127, stdout, error.message));
    child.on("close", (code) => finish(code ?? 1, stdout, stderr));

    if (options.input) child.stdin.end(options.input);
    else child.stdin.end();
  });
}

async function runSsh(config, remoteCommand, options = {}) {
  return runProcess(
    "ssh",
    [...sshBaseArgs(config), `${config.server.user}@${config.server.host}`, remoteCommand],
    { ...options, env: { ...sshEnvironment(config), ...(options.env || {}) } },
  );
}

async function runServerShell(config, command, options = {}) {
  return runProcess("bash", ["-lc", command], {
    ...options,
    cwd: config.server.remote_root || "/opt/qqai",
  });
}

function maintenanceStorePath(config) {
  return config.runtime_mode === "server"
    ? path.join(config.server.remote_root, "panel", "maintenance.json")
    : path.join(ROOT_DIR, ".runtime", "maintenance.json");
}

function defaultMaintenanceStore() {
  return {
    version: 1,
    temp_retention_days: 7,
    log_retention_days: 14,
    backup_retention_days: 14,
    auto_enabled: true,
    auto_hour: 4,
    last_auto_date: "",
    last_scan_at: "",
    last_cleanup_at: "",
    last_result: null,
  };
}

function normalizeMaintenanceStore(value) {
  const defaults = defaultMaintenanceStore();
  if (!value || typeof value !== "object") return defaults;
  const tempRetentionDays = Number(value.temp_retention_days);
  const logRetentionDays = Number(value.log_retention_days);
  const backupRetentionDays = Number(value.backup_retention_days);
  const autoHour = Number(value.auto_hour);
  return {
    version: 1,
    temp_retention_days:
      Number.isInteger(tempRetentionDays) && tempRetentionDays >= 1 && tempRetentionDays <= 30
        ? tempRetentionDays
        : defaults.temp_retention_days,
    log_retention_days:
      Number.isInteger(logRetentionDays) && logRetentionDays >= 1 && logRetentionDays <= 90
        ? logRetentionDays
        : defaults.log_retention_days,
    backup_retention_days:
      Number.isInteger(backupRetentionDays) &&
      backupRetentionDays >= 1 &&
      backupRetentionDays <= 365
        ? backupRetentionDays
        : defaults.backup_retention_days,
    auto_enabled: value.auto_enabled !== false,
    auto_hour:
      Number.isInteger(autoHour) && autoHour >= 0 && autoHour <= 23
        ? autoHour
        : defaults.auto_hour,
    last_auto_date:
      typeof value.last_auto_date === "string" ? value.last_auto_date.slice(0, 40) : "",
    last_scan_at:
      typeof value.last_scan_at === "string" ? value.last_scan_at.slice(0, 40) : "",
    last_cleanup_at:
      typeof value.last_cleanup_at === "string" ? value.last_cleanup_at.slice(0, 40) : "",
    last_result:
      value.last_result && typeof value.last_result === "object"
        ? value.last_result
        : null,
  };
}

function readMaintenanceStore(config) {
  try {
    return normalizeMaintenanceStore(
      JSON.parse(fs.readFileSync(maintenanceStorePath(config), "utf8")),
    );
  } catch (error) {
    if (error.code === "ENOENT") return defaultMaintenanceStore();
    throw new Error(`Unable to read maintenance settings: ${error.message}`);
  }
}

function writeMaintenanceStore(config, value) {
  const filePath = maintenanceStorePath(config);
  const store = normalizeMaintenanceStore(value);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.tmp`;
  fs.writeFileSync(tempPath, `${JSON.stringify(store, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.renameSync(tempPath, filePath);
  return store;
}

function maintenanceAgentArgs(command, store, selection = {}) {
  const args = [
    command,
    "--temp-retention-days",
    String(store.temp_retention_days),
    "--log-retention-days",
    String(store.log_retention_days),
    "--backup-retention-days",
    String(store.backup_retention_days),
  ];
  if (command === "cleanup") {
    if (selection.temp) args.push("--clean-temp");
    if (selection.snowluma_logs) args.push("--clean-snowluma-logs");
    if (selection.backups) args.push("--clean-backups");
    if (selection.docker_logs) args.push("--clean-docker-logs");
  }
  return args;
}

async function runMaintenanceAgent(config, store, command, selection = {}) {
  let agentSource;
  try {
    agentSource = fs.readFileSync(MAINTENANCE_AGENT_PATH, "utf8");
  } catch (error) {
    throw new Error(`Maintenance agent missing: ${error.message}`);
  }

  const args = maintenanceAgentArgs(command, store, selection);
  const result =
    config.runtime_mode === "server"
      ? await runProcess("python3", ["-", ...args], {
          cwd: config.server.remote_root,
          env: { QQAI_ROOT: config.server.remote_root },
          input: agentSource,
          timeoutMs: 60000,
        })
      : await runSsh(
          config,
          `QQAI_ROOT=${shellQuote(config.server.remote_root)} python3 - ${args
            .map(shellQuote)
            .join(" ")}`,
          { input: agentSource, timeoutMs: 60000 },
        );

  if (result.code !== 0) {
    throw new Error(
      (result.stderr || result.stdout || "Maintenance command failed").trim(),
    );
  }
  try {
    return JSON.parse(result.stdout);
  } catch (error) {
    throw new Error(`Maintenance response parse failed: ${error.message}`);
  }
}

function maintenanceSettingsPayload(store) {
  return {
    temp_retention_days: store.temp_retention_days,
    log_retention_days: store.log_retention_days,
    backup_retention_days: store.backup_retention_days,
    auto_enabled: store.auto_enabled,
    auto_hour: store.auto_hour,
    last_auto_date: store.last_auto_date,
    last_scan_at: store.last_scan_at,
    last_cleanup_at: store.last_cleanup_at,
    last_result: store.last_result,
  };
}

let maintenanceCache = { at: 0, value: null, promise: null };

function startMaintenanceScan(config, store) {
  if (maintenanceCache.promise) return maintenanceCache.promise;
  const p = (async () => {
    const scan = await runMaintenanceAgent(config, store, "scan");
    const nextStore = writeMaintenanceStore(config, {
      ...store,
      last_scan_at: new Date().toISOString(),
    });
    const value = {
      ok: true,
      settings: maintenanceSettingsPayload(nextStore),
      scan,
    };
    maintenanceCache = { at: Date.now(), value, promise: null };
    return value;
  })().catch(() => {
    maintenanceCache.promise = null;
    return null;
  });
  maintenanceCache.promise = p;
  return p;
}

async function maintenanceSnapshot(config, store = readMaintenanceStore(config)) {
  // 20261106: 扫盘一次要 19s，不能让 GET 等它——有缓存先给缓存，没有就立刻返回 scanning
  if (maintenanceCache.value) {
    if (Date.now() - maintenanceCache.at >= 120000) startMaintenanceScan(config, store);
    return maintenanceCache.value;
  }
  startMaintenanceScan(config, store);
  return {
    ok: true,
    settings: maintenanceSettingsPayload(store),
    scan: null,
    scanning: true,
  };
}

function validateMaintenanceSettings(value) {
  const input = value && typeof value === "object" ? value : {};
  const tempRetentionDays = Number(input.temp_retention_days);
  const logRetentionDays = Number(input.log_retention_days);
  const backupRetentionDays = Number(input.backup_retention_days);
  const autoHour = Number(input.auto_hour);
  if (
    !Number.isInteger(tempRetentionDays) ||
    tempRetentionDays < 1 ||
    tempRetentionDays > 30
  ) {
    throw new Error("临时文件保留天数必须在 1 到 30 天之间");
  }
  if (
    !Number.isInteger(logRetentionDays) ||
    logRetentionDays < 1 ||
    logRetentionDays > 90
  ) {
    throw new Error("日志保留天数必须在 1 到 90 天之间");
  }
  if (
    !Number.isInteger(backupRetentionDays) ||
    backupRetentionDays < 1 ||
    backupRetentionDays > 365
  ) {
    throw new Error("备份文件保留天数必须在 1 到 365 天之间");
  }
  if (!Number.isInteger(autoHour) || autoHour < 0 || autoHour > 23) {
    throw new Error("自动维护时间必须在 0 到 23 点之间");
  }
  return {
    temp_retention_days: tempRetentionDays,
    log_retention_days: logRetentionDays,
    backup_retention_days: backupRetentionDays,
    auto_enabled: input.auto_enabled === true,
    auto_hour: autoHour,
  };
}

async function cleanMaintenance(config, store, selection, source = "manual") {
  if (maintenanceRunning) throw new Error("维护任务正在执行，请稍后重试");
  const cleanSelection = {
    temp: selection.temp === true,
    snowluma_logs: selection.snowluma_logs === true,
    backups: selection.backups === true,
    docker_logs: selection.docker_logs === true,
  };
  if (!Object.values(cleanSelection).some(Boolean)) {
    throw new Error("请至少选择一个清理项目");
  }

  maintenanceRunning = true;
  try {
    const result = await runMaintenanceAgent(
      config,
      store,
      "cleanup",
      cleanSelection,
    );
    const cleanedAt = new Date().toISOString();
    const nextStore = writeMaintenanceStore(config, {
      ...store,
      last_cleanup_at: cleanedAt,
      last_result: {
        source,
        cleaned_at: cleanedAt,
        deleted_bytes: result.deleted_bytes || 0,
        deleted_files: result.deleted_files || 0,
        categories: result.categories || {},
        errors: result.errors || [],
      },
    });
    const snapshot = await maintenanceSnapshot(config, nextStore);
    return {
      ...snapshot,
      cleanup: result,
    };
  } finally {
    maintenanceRunning = false;
  }
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function serviceUrls(config) {
  if (config.runtime_mode === "server" && config.service_urls) {
    return {
      astrbot: config.service_urls.astrbot,
      snowluma: config.service_urls.snowluma,
      novnc: config.service_urls.novnc,
    };
  }
  const result = {};
  for (const [name, tunnel] of Object.entries(config.tunnel || {})) {
    result[name] =
      name === "novnc"
        ? `http://127.0.0.1:${tunnel.local_port}/vnc.html`
        : `http://127.0.0.1:${tunnel.local_port}`;
  }
  return result;
}

async function probe(url) {
  const started = Date.now();
  try {
    const response = await fetch(url, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(2500),
      headers: { "User-Agent": "QQAI-Console/1.0" },
    });
    return {
      reachable: true,
      status: response.status,
      latency_ms: Date.now() - started,
    };
  } catch (error) {
    return {
      reachable: false,
      status: null,
      latency_ms: Date.now() - started,
      error: error.message,
    };
  }
}

async function localStatus(config) {
  const urls = serviceUrls(config);
  const entries = await Promise.all(
    ["astrbot", "snowluma", "novnc"].map(async (service) => [
      service,
      await probe(urls[service]),
    ]),
  );
  return Object.fromEntries(entries);
}

async function remoteStatus(config) {
  let agentSource;
  try {
    agentSource = fs.readFileSync(REMOTE_AGENT_PATH, "utf8");
  } catch (error) {
    return { reachable: false, error: `Remote agent missing: ${error.message}` };
  }

  const result =
    config.runtime_mode === "server"
      ? await runProcess("python3", ["-"], {
          cwd: config.server.remote_root,
          env: { QQAI_ROOT: config.server.remote_root },
          input: agentSource,
          timeoutMs: 22000,
        })
      : await runSsh(
          config,
          `QQAI_ROOT=${shellQuote(config.server.remote_root)} python3 -`,
          { input: agentSource, timeoutMs: 22000 },
        );

  if (result.code !== 0) {
    return {
      reachable: false,
      error: (result.stderr || result.stdout || "Remote command failed").trim(),
    };
  }

  try {
    return { ...JSON.parse(result.stdout), reachable: true };
  } catch (error) {
    return {
      reachable: false,
      error: `Remote status parse failed: ${error.message}`,
      raw: result.stdout.slice(0, 500),
    };
  }
}

async function buildStatus(config) {
  const [local, remote] = await Promise.all([localStatus(config), remoteStatus(config)]);
  const value = {
    generated_at: new Date().toISOString(),
    runtime_mode: config.runtime_mode,
    server: {
      host: config.server.host,
      user: config.server.user,
      remote_root: config.server.remote_root,
    },
    local,
    remote,
  };
  statusCache = { at: Date.now(), value };
  return value;
}

function refreshStatusInBackground(config) {
  if (statusPromise) return;
  const p = buildStatus(config).catch(() => null);
  statusPromise = p;
  p.finally(() => { if (statusPromise === p) statusPromise = null; });
}

async function collectStatus(config, force = false) {
  // 20261106: 有缓存就直接给缓存（哪怕过期），过期了后台异步刷新。
  // 原来缓存一过 60s 就要同步等 docker 探测 7~12s，页面整块卡住。
  if (!force && statusCache.value) {
    if (Date.now() - statusCache.at >= 30000) refreshStatusInBackground(config);
    return statusCache.value;
  }
  if (statusPromise) return statusPromise;
  const p = buildStatus(config);
  statusPromise = p;
  p.finally(() => { if (statusPromise === p) statusPromise = null; });
  return p;
}

function jsonResponse(response, statusCode, data) {
  const body = JSON.stringify(data);
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(body);
}

function readJsonBody(request, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
      if (body.length > maxBytes) {
        reject(new Error("Request body too large"));
        request.destroy();
      }
    });
    request.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(new Error("Invalid JSON"));
      }
    });
    request.on("error", reject);
  });
}

function requireActionHeader(request, response) {
  if (request.headers["x-console-action"] === "1") return true;
  jsonResponse(response, 403, { error: "Missing action header" });
  return false;
}

function parseEnvText(text) {
  const values = {};
  for (const line of String(text || "").split(/\r?\n/)) {
    const index = line.indexOf("=");
    if (index <= 0 || line.trimStart().startsWith("#")) continue;
    const key = line.slice(0, index).trim();
    const value = line.slice(index + 1).trim().replace(/^["']|["']$/g, "");
    values[key] = value;
  }
  return values;
}

async function readSecrets(config, force = false) {
  if (!force && Date.now() - credentialsCache.at < 15000 && credentialsCache.value) {
    return credentialsCache.value;
  }

  let text = "";
  if (config.runtime_mode === "server") {
    const secretsPath = config.secretsPath || path.join(config.server.remote_root, "secrets.env");
    try {
      text = fs.readFileSync(secretsPath, "utf8");
    } catch (error) {
      throw new Error(`Unable to read secrets: ${error.message}`);
    }
  } else {
    const result = await runSsh(
      config,
      `cat ${shellQuote(`${config.server.remote_root}/secrets.env`)} 2>/dev/null`,
      { timeoutMs: 12000 },
    );
    if (result.code !== 0) {
      throw new Error((result.stderr || result.stdout || "Secrets unavailable").trim());
    }
    text = result.stdout;
  }

  const value = parseEnvText(text);
  credentialsCache = { at: Date.now(), value };
  return value;
}

function astrbotBase(config) {
  return config.astrbot_api_base || serviceUrls(config).astrbot.replace(/\/$/, "");
}

async function getAstrbotToken(config, force = false) {
  if (!force && astrbotTokenCache.token && Date.now() - astrbotTokenCache.at < 20 * 60 * 1000) {
    return astrbotTokenCache.token;
  }

  const credentials = await readSecrets(config, force);
  const username = credentials.ASTRBOT_USERNAME;
  const password = credentials.ASTRBOT_PASSWORD;
  if (!username || !password) throw new Error("AstrBot credentials are missing");

  const response = await fetch(`${astrbotBase(config)}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
    signal: AbortSignal.timeout(20000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.status === "error" || !data.data?.token) {
    throw new Error(data.message || `AstrBot login failed (HTTP ${response.status})`);
  }
  astrbotTokenCache = { token: data.data.token, at: Date.now() };
  return astrbotTokenCache.token;
}

async function astrbotRequest(config, endpoint, options = {}) {
  const run = async (forceLogin) => {
    const token = await getAstrbotToken(config, forceLogin);
    const headers = {
      Authorization: `Bearer ${token}`,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    };
    const response = await fetch(`${astrbotBase(config)}${endpoint}`, {
      method: options.method || "GET",
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: AbortSignal.timeout(options.timeoutMs || 25000),
    });
    const data = await response.json().catch(() => ({}));
    return { response, data };
  };

  let result = await run(false);
  if (result.response.status === 401) {
    astrbotTokenCache = { token: "", at: 0 };
    result = await run(true);
  }
  if (!result.response.ok || result.data.status === "error") {
    throw new Error(result.data.message || `AstrBot API failed (HTTP ${result.response.status})`);
  }
  return result.data.data;
}

const modelsGetCache = { at: 0, value: null };
const personasGetCache = { at: 0, value: null };

function redactProvider(provider) {
  if (!provider || typeof provider !== "object") return provider;
  const copy = { ...provider };
  copy.key_count = Array.isArray(copy.key) ? copy.key.length : copy.key ? 1 : 0;
  if (Array.isArray(copy.key)) copy.key = copy.key.map(() => "••••••••");
  if (typeof copy.api_key === "string") copy.api_key = copy.api_key ? "••••••••" : "";
  if (typeof copy.dify_api_key === "string") {
    copy.dify_api_key = copy.dify_api_key ? "••••••••" : "";
  }
  return copy;
}

async function providerSchema(config) {
  if (Date.now() - providerSchemaCache.at < 5 * 60 * 1000 && providerSchemaCache.value) {
    return providerSchemaCache.value;
  }
  const schema = await astrbotRequest(config, "/api/v1/providers/schema");
  providerSchemaCache = { at: Date.now(), value: schema };
  return schema;
}

function providerTemplates(schema) {
  const templates = schema?.config_schema?.provider?.config_template || {};
  return Object.entries(templates)
    .filter(([, template]) => template?.provider_type === "chat_completion")
    .map(([name, template]) => ({
      name,
      id: template.id || "",
      provider: template.provider || "",
      type: template.type || "",
      api_base: template.api_base || "",
      has_default_key: Array.isArray(template.key) && template.key.length > 0,
      model: template.model || "",
    }))
    .sort((left, right) => left.name.localeCompare(right.name));
}

async function handleModels(config, request, url, response) {
  if (request.method === "GET" && url.pathname === "/api/models") {
    if (modelsGetCache.value && Date.now() - modelsGetCache.at < 60000) {
      jsonResponse(response, 200, modelsGetCache.value);
      return;
    }
    const [providerData, schema] = await Promise.all([
      astrbotRequest(config, "/api/v1/providers"),
      providerSchema(config),
    ]);
    const modelsPayload = {
      ok: true,
      providers: (providerData?.providers || []).map(redactProvider),
      templates: providerTemplates(schema),
    };
    jsonResponse(response, 200, modelsPayload);
    modelsGetCache.at = Date.now();
    modelsGetCache.value = modelsPayload;
    return;
  }

  if (!requireActionHeader(request, response)) return;
  // 模型改名/启停后立刻让列表缓存失效，别等 60 秒
  modelsGetCache.at = 0;
  modelsGetCache.value = null;
  const body = await readJsonBody(request);

  if (request.method === "POST" && url.pathname === "/api/models/query") {
    const providerId = String(body.provider_id || "").trim();
    if (!providerId) throw new Error("Provider ID is required");

    const result = await astrbotRequest(
      config,
      `/api/config/provider/model_list?provider_id=${encodeURIComponent(providerId)}`,
      { timeoutMs: 60000 },
    );
    const models = Array.from(
      new Set(
        (Array.isArray(result?.models) ? result.models : [])
          .map((item) => {
            if (typeof item === "string") return item.trim();
            if (item && typeof item === "object") {
              return String(item.id || item.name || item.model || "").trim();
            }
            return "";
          })
          .filter(Boolean),
      ),
    );
    const metadata =
      result?.model_metadata && typeof result.model_metadata === "object"
        ? result.model_metadata
        : {};
    jsonResponse(response, 200, {
      ok: true,
      provider_id: providerId,
      models,
      metadata,
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/models") {
    const schema = await providerSchema(config);
    const templates = schema?.config_schema?.provider?.config_template || {};
    const template = templates[body.template];
    if (!template) throw new Error("Unknown provider template");
    const providerId = String(body.provider_id || "").trim();
    if (!providerId) throw new Error("Provider ID is required");

    const providerConfig = JSON.parse(JSON.stringify(template));
    providerConfig.id = providerId;
    providerConfig.enable = body.enabled !== false;
    providerConfig.key = body.api_key ? [String(body.api_key).trim()] : providerConfig.key || [];
    if (body.api_base) providerConfig.api_base = String(body.api_base).trim();
    if (body.model) providerConfig.model = String(body.model).trim();
    if (body.timeout) providerConfig.timeout = Number(body.timeout) || 120;
    await astrbotRequest(config, "/api/v1/providers", {
      method: "POST",
      body: { config: providerConfig },
    });
    jsonResponse(response, 200, { ok: true, message: "模型接入已添加" });
    return;
  }

  if (request.method === "PUT" && url.pathname === "/api/models/by-id") {
    const providerId = String(body.provider_id || "").trim();
    if (!providerId) throw new Error("Provider ID is required");
    const existing = await astrbotRequest(
      config,
      `/api/v1/providers/by-id?provider_id=${encodeURIComponent(providerId)}&merged=true`,
    );
    const current = existing?.provider || existing || {};
    let providerConfig = { ...current, id: providerId };
    if (body.template) {
      const schema = await providerSchema(config);
      const templates = schema?.config_schema?.provider?.config_template || {};
      const template = templates[body.template];
      if (!template) throw new Error("Unknown provider template");
      providerConfig = {
        ...JSON.parse(JSON.stringify(template)),
        ...providerConfig,
        id: providerId,
        type: template.type || current.type,
        provider: template.provider || current.provider,
      };
    }
    if (body.api_base) providerConfig.api_base = String(body.api_base).trim();
    if (body.model) providerConfig.model = String(body.model).trim();
    if (body.api_key) providerConfig.key = [String(body.api_key).trim()];
    if (body.timeout) providerConfig.timeout = Number(body.timeout) || 120;
    if (typeof body.enabled === "boolean") providerConfig.enable = body.enabled;
    await astrbotRequest(config, "/api/v1/providers/by-id", {
      method: "PUT",
      body: { provider_id: providerId, config: providerConfig },
    });
    jsonResponse(response, 200, { ok: true, message: "模型接入已更新" });
    return;
  }

  if (request.method === "PATCH" && url.pathname === "/api/models/enabled") {
    const providerId = String(body.provider_id || "").trim();
    if (!providerId) throw new Error("Provider ID is required");
    await astrbotRequest(config, "/api/v1/providers/enabled", {
      method: "PATCH",
      body: { provider_id: providerId, enabled: Boolean(body.enabled) },
    });
    jsonResponse(response, 200, { ok: true });
    return;
  }

  if (request.method === "DELETE" && url.pathname === "/api/models/by-id") {
    const providerId = String(url.searchParams.get("provider_id") || "").trim();
    if (!providerId) throw new Error("Provider ID is required");
    await astrbotRequest(
      config,
      `/api/v1/providers/by-id?provider_id=${encodeURIComponent(providerId)}`,
      { method: "DELETE" },
    );
    jsonResponse(response, 200, { ok: true });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/models/test") {
    const providerId = String(body.provider_id || "").trim();
    if (!providerId) throw new Error("Provider ID is required");
    const result = await astrbotRequest(config, "/api/v1/providers/test", {
      method: "POST",
      body: { provider_id: providerId },
      timeoutMs: 60000,
    });
    jsonResponse(response, 200, { ok: true, result });
    return;
  }

  jsonResponse(response, 404, { error: "Not found" });
}

function personaDefaultId(fullConfig, personas) {
  const agentRunner = fullConfig?.agent_runner || {};
  const runnerConfig = agentRunner.config || {};
  const configuredId =
    agentRunner.runner_type === "local"
      ? runnerConfig.persona?.persona_id
      : runnerConfig.persona_id;
  return String(
    configuredId ||
      personas.find((persona) => persona.persona_id === "default")?.persona_id ||
      personas[0]?.persona_id ||
      "default",
  );
}

async function setDefaultPersona(config, personaId) {
  const configValue = await astrbotRequest(config, "/api/config/get?conf_id=default");
  const fullConfig = extractAstrbotConfig(configValue);
  const nextConfig = JSON.parse(JSON.stringify(fullConfig));
  nextConfig.agent_runner = nextConfig.agent_runner || {};
  nextConfig.agent_runner.config = nextConfig.agent_runner.config || {};
  if (nextConfig.agent_runner.runner_type === "local") {
    nextConfig.agent_runner.config.persona = {
      ...(nextConfig.agent_runner.config.persona || {}),
      persona_id: personaId,
    };
  } else {
    nextConfig.agent_runner.config.persona_id = personaId;
  }
  await astrbotRequest(config, "/api/config/astrbot/update", {
    method: "POST",
    body: { conf_id: "default", config: nextConfig },
  });
}

async function waitForAstrbot(config, attempts = 30) {
  let lastError = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      await astrbotRequest(config, "/api/v1/personas", { timeoutMs: 8000 });
      return;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  throw lastError || new Error("AstrBot did not become ready");
}

async function restartAstrbotCore(config) {
  // 只重启 AstrBot 核心（重新加载配置与人格管理器），不重建容器。
  // 失败要如实上报，避免"看起来成功但根本没重载"。
  try {
    await astrbotRequest(config, "/api/stat/restart-core", {
      method: "POST",
      timeoutMs: 20000,
    });
  } catch (error) {
    return `重启请求失败：${error.message}`;
  }
  try {
    await waitForAstrbot(config, 45);
    return "";
  } catch (error) {
    return `重启后未就绪：${error.message}`;
  }
}

async function runPythonOnServer(config, script, args = []) {
  const result =
    config.runtime_mode === "server"
      ? await runProcess("python3", ["-c", script, ...args], {
          cwd: config.server.remote_root,
          timeoutMs: 30000,
        })
      : await runSsh(
          config,
          `python3 -c ${shellQuote(script)} ${args.map(shellQuote).join(" ")}`,
          { timeoutMs: 30000 },
        );
  if (result.code !== 0) {
    throw new Error((result.stderr || result.stdout || "Remote Python failed").trim());
  }
  return result.stdout.trim();
}

async function deletePersonaRecord(config, personaId) {
  const dbPath = path.posix.join(
    config.server.remote_root || "/opt/qqai",
    "astrbot/data/data_v4.db",
  );
  const script = [
    "import json, sqlite3, sys",
    "db_path, persona_id = sys.argv[1], sys.argv[2]",
    "connection = sqlite3.connect(db_path)",
    "cursor = connection.execute('DELETE FROM personas WHERE persona_id = ?', (persona_id,))",
    "connection.execute('UPDATE conversations SET persona_id = NULL WHERE persona_id = ?', (persona_id,))",
    "connection.commit()",
    "connection.close()",
    "print(json.dumps({'deleted': cursor.rowcount}))",
  ].join("; ");
  const output = await runPythonOnServer(config, script, [dbPath, personaId]);
  const result = JSON.parse(output || "{}");
  if ((Number(result.deleted) || 0) < 1) {
    throw new Error("Persona record was not found");
  }
}

async function restartAstrbot(config) {
  const result =
    config.runtime_mode === "server"
      ? await runProcess("docker", ["restart", "astrbot"], {
          cwd: config.server.remote_root,
          timeoutMs: 45000,
        })
      : await runSsh(config, "docker restart astrbot", { timeoutMs: 45000 });
  if (result.code !== 0) {
    throw new Error((result.stderr || result.stdout || "AstrBot restart failed").trim());
  }
  statusCache = { at: 0, value: null };
  await waitForAstrbot(config);
}

async function personaRuntimeSnapshot(config, personas) {
  const [configResult, sessionsResult, conversationsResult, rulesResult] =
    await Promise.allSettled([
      astrbotRequest(config, "/api/config/get?conf_id=default"),
      astrbotRequest(config, "/api/v1/sessions?page=1&page_size=100"),
      astrbotRequest(
        config,
        "/api/v1/conversations?page=1&page_size=100&sort_by=updated_at&sort_order=desc&group_by_session=false&include_history=false",
      ),
      astrbotRequest(config, "/api/v1/sessions/rules?page=1&page_size=100"),
    ]);

  const configValue =
    configResult.status === "fulfilled" ? extractAstrbotConfig(configResult.value) : null;
  const defaultPersonaId = personaDefaultId(configValue, personas);
  const sessionItems =
    sessionsResult.status === "fulfilled" && Array.isArray(sessionsResult.value?.sessions)
      ? sessionsResult.value.sessions
      : [];
  const conversationItems =
    conversationsResult.status === "fulfilled" &&
    Array.isArray(conversationsResult.value?.conversations)
      ? conversationsResult.value.conversations
      : [];
  const ruleItems =
    rulesResult.status === "fulfilled" && Array.isArray(rulesResult.value?.rules)
      ? rulesResult.value.rules
      : [];

  const conversationByUmo = new Map(
    conversationItems
      .filter((item) => item?.user_id)
      .map((item) => [String(item.user_id), item]),
  );
  const ruleByUmo = new Map(
    ruleItems
      .filter((item) => item?.umo)
      .map((item) => [String(item.umo), item.rules || {}]),
  );
  const sessions = new Map();

  for (const session of sessionItems) {
    const umo = String(session?.umo || "");
    if (!umo) continue;
    sessions.set(umo, session);
  }
  for (const conversation of conversationItems) {
    const umo = String(conversation?.user_id || "");
    if (!umo || sessions.has(umo)) continue;
    sessions.set(umo, conversation.umo_info || { umo });
  }

  const runtimeSessions = Array.from(sessions.entries())
    .map(([umo, session]) => {
      const conversation = conversationByUmo.get(umo);
      const rules = ruleByUmo.get(umo) || {};
      const forcedPersonaId =
        rules?.session_service_config?.persona_id || null;
      const conversationPersonaId = conversation?.persona_id || null;
      const effectivePersonaId =
        forcedPersonaId || conversationPersonaId || defaultPersonaId;
      return {
        umo,
        display_name: session?.display_name || session?.auto_name || umo,
        message_type: session?.message_type || conversation?.umo_info?.message_type || "",
        conversation_persona_id: conversationPersonaId,
        forced_persona_id: forcedPersonaId,
        effective_persona_id: effectivePersonaId,
        follows_default:
          !forcedPersonaId &&
          !conversationPersonaId &&
          effectivePersonaId === defaultPersonaId,
        updated_at: Number(conversation?.updated_at) || 0,
      };
    })
    .sort((left, right) => right.updated_at - left.updated_at);

  const defaultPersona = personas.find(
    (persona) => persona.persona_id === defaultPersonaId,
  );
  return {
    default_persona_id: defaultPersonaId,
    default_persona_updated_at: defaultPersona?.updated_at || null,
    config_confirmed: configResult.status === "fulfilled",
    session_data_available:
      sessionsResult.status === "fulfilled" ||
      conversationsResult.status === "fulfilled",
    session_count: runtimeSessions.length,
    following_default_count: runtimeSessions.filter(
      (session) => session.follows_default,
    ).length,
    overridden_count: runtimeSessions.filter(
      (session) => !session.follows_default,
    ).length,
    latest_session: runtimeSessions[0] || null,
    checked_at: new Date().toISOString(),
  };
}

async function clearQqPersonaContexts(config) {
  let deletedCount = 0;
  let failedCount = 0;
  let deletedSessions = 0;

  for (let page = 0; page < 20; page += 1) {
    const data = await astrbotRequest(
      config,
      "/api/v1/conversations?page=1&page_size=100&platforms=snowluma&sort_by=updated_at&sort_order=desc&group_by_session=false&include_history=false",
    );
    const conversations = Array.isArray(data?.conversations)
      ? data.conversations
          .filter((item) => item?.user_id && item?.cid)
          .map((item) => ({ user_id: String(item.user_id), cid: String(item.cid) }))
      : [];
    if (!conversations.length) break;

    const result = await astrbotRequest(config, "/api/v1/conversations/batch-delete", {
      method: "POST",
      body: { conversations },
    });
    const deleted = Number(result?.deleted_count) || 0;
    deletedCount += deleted;
    failedCount += Number(result?.failed_count) || 0;
    deletedSessions += new Set(conversations.map((item) => item.user_id)).size;
    if (!deleted) break;
  }

  return { deleted_count: deletedCount, failed_count: failedCount, session_count: deletedSessions };
}

async function refreshPersonasCache(config) {
  if (personasRefreshPromise) return personasRefreshPromise;
  const p = (async () => {
    const personas = await astrbotRequest(config, "/api/v1/personas");
    const runtime = await personaRuntimeSnapshot(config, personas || []);
    const payload = { ok: true, personas: personas || [], runtime };
    personasGetCache.at = Date.now();
    personasGetCache.value = payload;
    return payload;
  })().catch(() => null).finally(() => { personasRefreshPromise = null; });
  personasRefreshPromise = p;
  return p;
}

async function handlePersonas(config, request, url, response) {
  if (request.method === "GET" && url.pathname === "/api/personas") {
    if (personasGetCache.value) {
      if (Date.now() - personasGetCache.at >= 60000) refreshPersonasCache(config);
      jsonResponse(response, 200, personasGetCache.value);
      return;
    }
    const personas = await astrbotRequest(config, "/api/v1/personas");
    const runtime = await personaRuntimeSnapshot(config, personas || []);
    const personasPayload = { ok: true, personas: personas || [], runtime };
    jsonResponse(response, 200, personasPayload);
    personasGetCache.at = Date.now();
    personasGetCache.value = personasPayload;
    return;
  }

  if (!requireActionHeader(request, response)) return;
  // 写操作一律让列表缓存失效，否则新建/改完要等 60 秒才看得见
  personasGetCache.at = 0;
  personasGetCache.value = null;
  const body = await readJsonBody(request);

  if (request.method === "POST" && url.pathname === "/api/personas") {
    const persona = {
      persona_id: String(body.persona_id || "").trim(),
      system_prompt: String(body.system_prompt || ""),
      begin_dialogs: Array.isArray(body.begin_dialogs) ? body.begin_dialogs : [],
      custom_error_message: body.custom_error_message || null,
      tools: null,
      skills: null,
      folder_id: null,
      sort_order: Number(body.sort_order) || 0,
    };
    if (!persona.persona_id) throw new Error("Persona ID is required");
    await astrbotRequest(config, "/api/v1/personas", { method: "POST", body: persona });
    const personas = await astrbotRequest(config, "/api/v1/personas");
    const runtime = await personaRuntimeSnapshot(config, personas || []);
    jsonResponse(response, 200, {
      ok: true,
      message: "人格已创建",
      persona: (personas || []).find(
        (item) => item.persona_id === persona.persona_id,
      ),
      runtime,
    });
    return;
  }

  if (request.method === "PUT" && url.pathname === "/api/personas/by-id") {
    const personaId = String(body.persona_id || "").trim();
    if (!personaId) throw new Error("Persona ID is required");
    const persona = {
      persona_id: personaId,
      system_prompt: String(body.system_prompt || ""),
      begin_dialogs: Array.isArray(body.begin_dialogs) ? body.begin_dialogs : [],
      custom_error_message: body.custom_error_message || null,
      sort_order: Number(body.sort_order) || 0,
    };
    await astrbotRequest(config, "/api/v1/personas/by-id", {
      method: "PUT",
      body: persona,
    });
    const personas = await astrbotRequest(config, "/api/v1/personas");
    const runtime = await personaRuntimeSnapshot(config, personas || []);
    jsonResponse(response, 200, {
      ok: true,
      message: "人格已更新",
      persona: (personas || []).find(
        (item) => item.persona_id === persona.persona_id,
      ),
      runtime,
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/personas/cache/clear") {
    const personas = await astrbotRequest(config, "/api/v1/personas");
    const configValue = await astrbotRequest(config, "/api/config/get?conf_id=default");
    const fullConfig = extractAstrbotConfig(configValue);
    const defaultPersonaId = personaDefaultId(fullConfig, personas || []);
    const defaultPersona = (personas || []).find(
      (persona) => persona.persona_id === defaultPersonaId,
    );
    if (!defaultPersona) throw new Error("Active persona does not exist");

    await astrbotRequest(config, "/api/v1/personas/by-id", {
      method: "PUT",
      body: {
        persona_id: defaultPersona.persona_id,
        system_prompt: defaultPersona.system_prompt || "",
        begin_dialogs: Array.isArray(defaultPersona.begin_dialogs)
          ? defaultPersona.begin_dialogs
          : [],
        custom_error_message: defaultPersona.custom_error_message || null,
        sort_order: Number(defaultPersona.sort_order) || 0,
      },
    });
    const cleared = await clearQqPersonaContexts(config);
    const restartError = await restartAstrbotCore(config);
    const refreshedPersonas = await astrbotRequest(config, "/api/v1/personas");
    const runtime = await personaRuntimeSnapshot(config, refreshedPersonas || []);
    jsonResponse(response, 200, {
      ok: true,
      message: restartError
        ? `人格缓存已清理，但重载失败：${restartError}`
        : "人格缓存已清理并已重载生效",
      restarted: !restartError,
      persona_id: defaultPersonaId,
      ...cleared,
      runtime,
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/personas/default") {
    const personaId = String(body.persona_id || "").trim();
    if (!personaId) throw new Error("Persona ID is required");
    const personas = await astrbotRequest(config, "/api/v1/personas");
    if (!(personas || []).some((persona) => persona.persona_id === personaId)) {
      throw new Error("Persona does not exist");
    }

    await setDefaultPersona(config, personaId);
    const restartError = await restartAstrbotCore(config);
    const refreshed = await astrbotRequest(config, "/api/v1/personas");
    const runtime = await personaRuntimeSnapshot(config, refreshed || []);
    jsonResponse(response, 200, {
      ok: true,
      message: restartError
        ? `默认人格已切换，但重载失败：${restartError}`
        : "默认人格已切换并已重载生效",
      restarted: !restartError,
      runtime,
    });
    return;
  }

  if (request.method === "DELETE" && url.pathname === "/api/personas/by-id") {
    const personaId = String(url.searchParams.get("persona_id") || "").trim();
    if (!personaId) throw new Error("Persona ID is required");
    const personas = await astrbotRequest(config, "/api/v1/personas");
    if (!(personas || []).some((persona) => persona.persona_id === personaId)) {
      throw new Error("Persona does not exist");
    }
    if ((personas || []).length <= 1) {
      throw new Error("至少保留一个人格");
    }

    const configValue = await astrbotRequest(config, "/api/config/get?conf_id=default");
    const currentDefaultId = personaDefaultId(
      extractAstrbotConfig(configValue),
      personas || [],
    );
    const fallback = (personas || []).find(
      (persona) => persona.persona_id !== personaId,
    );
    if (personaId === currentDefaultId) {
      if (!fallback) throw new Error("没有可切换的备用人格");
      await setDefaultPersona(config, fallback.persona_id);
    }

    if (personaId === "default") {
      await deletePersonaRecord(config, personaId);
      await restartAstrbot(config);
    } else {
      await astrbotRequest(
        config,
        `/api/v1/personas/by-id?persona_id=${encodeURIComponent(personaId)}`,
        { method: "DELETE" },
      );
    }
    const refreshedPersonas = await astrbotRequest(config, "/api/v1/personas");
    const runtime = await personaRuntimeSnapshot(config, refreshedPersonas || []);
    jsonResponse(response, 200, {
      ok: true,
      message: "人格已删除",
      deleted_persona_id: personaId,
      runtime,
    });
    return;
  }

  jsonResponse(response, 404, { error: "Not found" });
}

function normalizeAutoMemorySettings(value) {
  const auto = value && typeof value === "object" ? value : {};
  return {
    enabled: auto.enabled === true,
    provider_id: String(auto.provider_id || "").slice(0, 128),
    every_turns: Math.min(50, Math.max(2, Math.floor(Number(auto.every_turns) || 6))),
    cooldown_minutes: Math.min(
      1440,
      Math.max(1, Math.floor(Number(auto.cooldown_minutes) || 10)),
    ),
    max_items: Math.min(2000, Math.max(10, Math.floor(Number(auto.max_items) || 200))),
    prompt: String(auto.prompt || "").slice(0, 1000),
  };
}

function emptyMemoryStore() {
  return {
    version: 2,
    updated_at: new Date().toISOString(),
    settings: {
      auto: normalizeAutoMemorySettings(null),
      limits: normalizeMemoryLimits(null),
    },
    memories: [],
  };
}

// 记忆总量上限：0 表示不限制。超出时只裁掉临时记忆（auto / qzone），
// 手动记忆永远不自动删除。
function normalizeMemoryLimits(value) {
  const v = value && typeof value === "object" ? value : {};
  const raw = Number(v.max_items);
  return {
    max_items:
      Number.isInteger(raw) && raw >= 0 && raw <= 20000 ? raw : 300,
  };
}

function normalizeMemoryStore(value) {
  if (!value || typeof value !== "object") return emptyMemoryStore();
  const memories = Array.isArray(value.memories)
    ? value.memories
        .filter((item) => item && typeof item === "object")
        .map((item) => ({
          id: String(item.id || crypto.randomUUID()),
          title: String(item.title || "未命名记忆").slice(0, 120),
          content: String(item.content || ""),
          tags: Array.isArray(item.tags) ? item.tags.map(String).slice(0, 12) : [],
          enabled: item.enabled !== false,
          source: ["auto", "qzone", "house"].includes(item.source) ? item.source : "auto",
          reason: String(item.reason || "").slice(0, 500),
          source_session: String(item.source_session || "").slice(0, 200),
          source_user: String(item.source_user || "").slice(0, 64),
          source_user_name: String(item.source_user_name || "").slice(0, 64),
          created_at: item.created_at || new Date().toISOString(),
          updated_at: item.updated_at || new Date().toISOString(),
          // QQAI: 这几项是插件的检索/遗忘元数据。面板每次保存都会整库重写，
          // 早先这里没透传，导致 hits 全被抹成 0，遗忘曲线彻底失效（旧记忆永远淘汰不掉）。
          hits: Math.max(0, Math.trunc(Number(item.hits) || 0)),
          last_hit_at: item.last_hit_at ? String(item.last_hit_at).slice(0, 32) : "",
          topic: item.topic ? String(item.topic).slice(0, 24) : "",
          merged_from: Math.max(0, Math.trunc(Number(item.merged_from) || 0)),
          superseded_by: item.superseded_by ? String(item.superseded_by).slice(0, 32) : "",
        }))
    : [];
  return {
    version: 2,
    updated_at: value.updated_at || new Date().toISOString(),
    settings: {
      auto: normalizeAutoMemorySettings(value.settings?.auto),
      limits: normalizeMemoryLimits(value.settings?.limits),
    },
    memories,
  };
}

// 把已发布的空间说说记入「临时记忆」，便于后续保持文风与避免重复
async function rememberQzonePost(config, post) {
  try {
    const content = String(post?.content || "").trim();
    if (!content) return false;
    const store = await readMemoryStore(config);
    const postId = String(post?.id || "");
    if (postId && store.memories.some((memory) => memory.source_session === postId)) {
      return false;
    }
    if (store.memories.some((memory) => memory.source === "qzone" && memory.content === content)) {
      return false;
    }
    const now = new Date().toISOString();
    const when = post.published_at || post.created_at || now;
    let stamp = when;
    try {
      stamp = new Date(when).toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        hour12: false,
      });
    } catch {}
    store.memories.unshift({
      id: crypto.randomUUID(),
      title: `空间说说 · ${stamp}`.slice(0, 120),
      content: content.slice(0, 1200),
      tags: ["空间说说", "临时记忆"],
      enabled: true,
      source: "qzone",
      reason: "QQ空间发布成功自动记录",
      source_session: postId,
      created_at: now,
      updated_at: now,
    });
    await writeMemoryStore(config, store);
    return true;
  } catch {
    return false;
  }
}

async function readMemoryStore(config) {
  if (config.runtime_mode === "server") {
    const filePath = config.memoryPath || path.join(config.server.remote_root, "astrbot/data/qqai_control/memory.json");
    try {
      return normalizeMemoryStore(JSON.parse(fs.readFileSync(filePath, "utf8")));
    } catch (error) {
      if (error.code === "ENOENT") return emptyMemoryStore();
      throw new Error(`Unable to read memory store: ${error.message}`);
    }
  }

  const remotePath =
    config.memory_file || `${config.server.remote_root}/astrbot/data/qqai_control/memory.json`;
  const result = await runSsh(config, `cat ${shellQuote(remotePath)} 2>/dev/null || true`, {
    timeoutMs: 12000,
  });
  if (result.code !== 0) throw new Error((result.stderr || "Memory store unavailable").trim());
  if (!result.stdout.trim()) return emptyMemoryStore();
  return normalizeMemoryStore(JSON.parse(result.stdout));
}

// 读取插件写入的「上次自动提炼」状态，供面板显示是否真的产出记忆
function readAutoMemoryStatus(config) {
  if (config.runtime_mode !== "server") return null;
  try {
    const memoryPath =
      config.memoryPath ||
      path.join(config.server.remote_root, "astrbot/data/qqai_control/memory.json");
    const statusPath = path.join(path.dirname(memoryPath), "memory_auto_status.json");
    return JSON.parse(fs.readFileSync(statusPath, "utf8"));
  } catch {
    return null;
  }
}

async function writeMemoryStore(config, store) {  const normalized = normalizeMemoryStore(store);
  normalized.updated_at = new Date().toISOString();
  const text = `${JSON.stringify(normalized, null, 2)}\n`;

  if (config.runtime_mode === "server") {
    const filePath = config.memoryPath || path.join(config.server.remote_root, "astrbot/data/qqai_control/memory.json");
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tempPath = `${filePath}.tmp`;
    fs.writeFileSync(tempPath, text, { mode: 0o600 });
    fs.renameSync(tempPath, filePath);
    return normalized;
  }

  const remotePath =
    config.memory_file || `${config.server.remote_root}/astrbot/data/qqai_control/memory.json`;
  const result = await runSsh(
    config,
    `mkdir -p ${shellQuote(path.posix.dirname(remotePath))} && cat > ${shellQuote(remotePath)} && chmod 600 ${shellQuote(remotePath)}`,
    { input: text, timeoutMs: 15000 },
  );
  if (result.code !== 0) throw new Error((result.stderr || "Unable to write memory store").trim());
  return normalized;
}

async function handleMemories(config, request, url, response) {
  if (request.method === "GET" && url.pathname === "/api/memories") {
    const store = await readMemoryStore(config);
    jsonResponse(response, 200, {
      ok: true,
      memories: store.memories,
      settings: store.settings,
      auto_status: readAutoMemoryStatus(config),
    });
    return;
  }

  if (!requireActionHeader(request, response)) return;
  const body = await readJsonBody(request);
  const store = await readMemoryStore(config);

  if (request.method === "POST" && url.pathname === "/api/memories/clear-context") {
    // 记忆删除后，AstrBot 的对话历史里仍会残留旧内容（模型据此继续沿用），
    // 因此提供「清除对话缓存」：清空所有 QQ 会话的对话上下文。
    const result = await clearQqPersonaContexts(config);
    jsonResponse(response, 200, {
      ok: true,
      message: `已清除 ${result.deleted_count || 0} 条对话记录（${result.session_count || 0} 个会话）`,
      ...result,
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/memories/purge") {
    const source = String(body.source || "").trim();
    if (!["auto", "qzone"].includes(source)) {
      throw new Error("只支持清除 auto（临时记忆）或 qzone（空间说说）");
    }
    const before = store.memories.length;
    store.memories = store.memories.filter((memory) => memory.source !== source);
    const removed = before - store.memories.length;
    const saved = await writeMemoryStore(config, store);
    jsonResponse(response, 200, {
      ok: true,
      message:
        source === "auto"
          ? `已清除 ${removed} 条临时记忆`
          : `已清除 ${removed} 条空间说说记忆`,
      removed,
      memories: saved.memories,
      settings: saved.settings,
    });
    return;
  }

  if (request.method === "PUT" && url.pathname === "/api/memories/auto-settings") {
    store.settings = {
      ...(store.settings || {}),
      auto: normalizeAutoMemorySettings(body.auto),
    };
    const saved = await writeMemoryStore(config, store);
    jsonResponse(response, 200, {
      ok: true,
      message: saved.settings.auto.enabled ? "自动记忆已开启" : "自动记忆已关闭",
      settings: saved.settings,
      memories: saved.memories,
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/memories/backfill-qzone") {
    const qzone = await readQzoneStore(config);
    const published = (qzone.posts || []).filter(
      (item) => item.status === "published",
    );
    let added = 0;
    for (const post of published) {
      if (await rememberQzonePost(config, post)) added += 1;
    }
    const saved = await readMemoryStore(config);
    jsonResponse(response, 200, {
      ok: true,
      message: `已补录 ${added} 条空间说说到临时记忆`,
      added,
      total_published: published.length,
      memories: saved.memories,
      settings: saved.settings,
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/memories") {
    jsonResponse(response, 410, {
      ok: false,
      message: "手动添加记忆已经取消，记忆只从对话里自动提炼",
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/memories/bulk-enabled") {
    const ids = Array.from(
      new Set(
        (Array.isArray(body.ids) ? body.ids : [])
          .map((item) => String(item || "").trim())
          .filter(Boolean),
      ),
    );
    if (!ids.length) throw new Error("至少选择一条记忆");
    const enabled = Boolean(body.enabled);
    const selected = new Set(ids);
    const now = new Date().toISOString();
    let changedCount = 0;
    for (const memory of store.memories) {
      if (!selected.has(memory.id)) continue;
      if (memory.enabled !== enabled) changedCount += 1;
      memory.enabled = enabled;
      memory.updated_at = now;
    }
    if (!changedCount) {
      jsonResponse(response, 200, {
        ok: true,
        message: enabled ? "所选记忆已启用" : "所选记忆已停用",
        changed_count: 0,
        memories: store.memories,
      });
      return;
    }
    const savedStore = await writeMemoryStore(config, store);
    jsonResponse(response, 200, {
      ok: true,
      message: enabled ? "所选记忆已启用" : "所选记忆已停用",
      changed_count: changedCount,
      memories: savedStore.memories,
    });
    return;
  }

  if (request.method === "PUT" && url.pathname === "/api/memories/by-id") {
    const memoryId = String(body.id || "").trim();
    const memory = store.memories.find((item) => item.id === memoryId);
    if (!memory) throw new Error("Memory not found");
    if (body.title !== undefined) memory.title = String(body.title).slice(0, 120);
    if (body.content !== undefined) memory.content = String(body.content).trim();
    if (body.tags !== undefined) {
      memory.tags = Array.isArray(body.tags)
        ? body.tags.map((item) => String(item).trim()).filter(Boolean).slice(0, 12)
        : [];
    }
    if (body.enabled !== undefined) memory.enabled = Boolean(body.enabled);
    if (body.source !== undefined) {
      const next = ["auto", "qzone", "house"].includes(body.source) ? body.source : "";
      if (next) memory.source = next;
    }
    memory.updated_at = new Date().toISOString();
    await writeMemoryStore(config, store);
    jsonResponse(response, 200, { ok: true, message: "记忆已更新" });
    return;
  }

  if (request.method === "DELETE" && url.pathname === "/api/memories/by-id") {
    const memoryId = String(url.searchParams.get("id") || "").trim();
    const nextMemories = store.memories.filter((item) => item.id !== memoryId);
    if (nextMemories.length === store.memories.length) throw new Error("Memory not found");
    store.memories = nextMemories;
    await writeMemoryStore(config, store);
    jsonResponse(response, 200, { ok: true });
    return;
  }

  jsonResponse(response, 404, { error: "Not found" });
}

const DEFAULT_ATTACHMENT_EXTENSIONS = [
  ".txt",
  ".md",
  ".markdown",
  ".csv",
  ".tsv",
  ".json",
  ".jsonl",
  ".xml",
  ".yaml",
  ".yml",
  ".html",
  ".log",
  ".ini",
  ".cfg",
  ".conf",
  ".toml",
  ".sql",
  ".py",
  ".js",
  ".ts",
  ".jsx",
  ".tsx",
  ".css",
  ".java",
  ".c",
  ".cpp",
  ".h",
  ".hpp",
  ".cs",
  ".go",
  ".rs",
  ".php",
  ".rb",
  ".sh",
  ".ps1",
  ".bat",
  ".pdf",
  ".docx",
  ".xlsx",
];

function normalizeAttachmentExtensions(value) {
  const raw = Array.isArray(value)
    ? value
    : String(value || "").split(/[\s,，;；]+/);
  const extensions = [];
  for (const item of raw) {
    let extension = String(item || "").trim().toLowerCase();
    if (!extension) continue;
    if (extension === "*") {
      extensions.push("*");
      continue;
    }
    if (!extension.startsWith(".")) extension = `.${extension}`;
    if (/^\.[a-z0-9][a-z0-9._-]{0,15}$/.test(extension)) {
      extensions.push(extension);
    }
  }
  const unique = Array.from(new Set(extensions));
  return unique.length ? unique.slice(0, 64) : [...DEFAULT_ATTACHMENT_EXTENSIONS];
}

let _personaOptionsCache = { at: 0, items: [] };

function readPersonaOptions() {
  const now = Date.now();
  if (now - _personaOptionsCache.at < 3000) return _personaOptionsCache.items;
  try {
    const file =
      process.env.QQAI_PERSONAS_FILE ||
      "/opt/qqai/astrbot/data/qqai_control/personas.json";
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    const items = Array.isArray(data.items) ? data.items.map(String).filter(Boolean) : [];
    _personaOptionsCache = { at: now, items };
  } catch {
    _personaOptionsCache = { at: now, items: [] };
  }
  return _personaOptionsCache.items;
}

function normalizeAutoSpeak(raw) {
  const v = raw && typeof raw === "object" ? raw : {};
  const clamp = (n, lo, hi, d) => {
    const x = Math.floor(Number(n));
    return Number.isFinite(x) ? Math.max(lo, Math.min(hi, x)) : d;
  };
  const hhmm = (t, d) => (/^\d{1,2}:\d{2}$/.test(String(t || "")) ? String(t) : d);
  const groupList = Array.from(
    new Set(
      (Array.isArray(v.groups) ? v.groups : [])
        .map((g) => String(g || "").replace(/\D/g, ""))
        .filter(Boolean),
    ),
  ).slice(0, 50);
  return {
    // 已改为按群设置：有勾选群就是开启，全空即关闭
    enabled: groupList.length > 0,
    groups: groupList,
    daily_limit: clamp(v.daily_limit, 1, 200, 40),
    min_interval_minutes: clamp(v.min_interval_minutes, 1, 600, 1),
    chat_probability: clamp(v.chat_probability, 0, 100, 55),
    idle_minutes: clamp(v.idle_minutes, 1, 120, 5),
    session_minutes: clamp(v.session_minutes, 1, 30, 5),
    session_max_turns: clamp(v.session_max_turns, 2, 20, 8),
    question_cooldown_seconds: clamp(v.question_cooldown_seconds, 5, 600, 8),
    answer_questions: v.answer_questions !== false,
    skip_sticker: v.skip_sticker !== false,
    window_start: hhmm(v.window_start, "08:00"),
    window_end: hhmm(v.window_end, "23:30"),
    personas:
      v.personas && typeof v.personas === "object" && !Array.isArray(v.personas)
        ? Object.fromEntries(
            Object.entries(v.personas)
              .map(([key, val]) => [
                String(key || "").replace(/\D/g, ""),
                String(val || "").trim().slice(0, 64),
              ])
              .filter(([key, val]) => key && val),
          )
        : {},
  };
}

function defaultReplyStore() {
  return {
    version: 1,
    updated_at: new Date().toISOString(),
    context: {
      enabled: false,
      read_files: true,
      read_web_pages: true,
      allowed_file_extensions: [...DEFAULT_ATTACHMENT_EXTENSIONS],
      max_file_size_mb: 8,
      max_files: 3,
    },
    name_trigger: {
      enabled: false,
      aliases: ["大肥鱼", "肥鱼"],
      match_mode: "contains",
    },
    auto_speak: normalizeAutoSpeak(null),
    poke: normalizePokeConfig(null),
  };
}

function normalizePokeConfig(value) {
  const v = value && typeof value === "object" ? value : {};
  const replies = Array.from(
    new Set(
      (Array.isArray(v.replies) ? v.replies : [])
        .map((item) => String(item || "").trim().slice(0, 80))
        .filter(Boolean),
    ),
  ).slice(0, 20);
  const delayRaw = Number(v.poke_back_delay_ms);
  const delay = Number.isFinite(delayRaw) && delayRaw >= 0 ? delayRaw : 800;
  const cooldownRaw = Number(v.cooldown_seconds);
  const cooldown =
    Number.isFinite(cooldownRaw) && cooldownRaw >= 0 ? cooldownRaw : 45;
  return {
    enabled: v.enabled !== false,
    replies,
    poke_back: v.poke_back === true,
    poke_back_delay_ms: Math.min(5000, Math.floor(delay)),
    cooldown_seconds: Math.min(3600, Math.floor(cooldown)),
  };
}

function normalizeReplyStore(value) {
  const defaults = defaultReplyStore();
  if (!value || typeof value !== "object") return defaults;
  const source =
    value.name_trigger && typeof value.name_trigger === "object"
      ? value.name_trigger
      : value;
  const context =
    value.context && typeof value.context === "object" ? value.context : {};
  const aliases = Array.from(
    new Set(
      (Array.isArray(source.aliases) ? source.aliases : defaults.name_trigger.aliases)
        .map((item) => String(item || "").trim().slice(0, 40))
        .filter(Boolean),
    ),
  ).slice(0, 24);
  // 面板不认识的段落原样留着：other_bots 这类是插件直接读的，
  // 以前一保存就被整个文件重写冲掉。
  const knownKeys = new Set([
    "version",
    "updated_at",
    "context",
    "name_trigger",
    "auto_speak",
    "poke",
    "image", // 图片理解的真相在 astrbot 配置里，别在 reply.json 留副本
  ]);
  const extra = {};
  for (const [key, item] of Object.entries(value)) {
    if (!knownKeys.has(key)) extra[key] = item;
  }
  return {
    version: 1,
    updated_at: value.updated_at || new Date().toISOString(),
    context: {
      enabled: context.enabled === true,
      read_files: context.read_files !== false,
      read_web_pages: context.read_web_pages !== false,
      allowed_file_extensions: normalizeAttachmentExtensions(
        context.allowed_file_extensions,
      ),
      max_file_size_mb: Math.max(
        1,
        Math.min(50, Math.floor(Number(context.max_file_size_mb) || 8)),
      ),
      max_files: Math.max(
        1,
        Math.min(10, Math.floor(Number(context.max_files) || 3)),
      ),
      empty_mention_context: context.empty_mention_context !== false,
    },
    name_trigger: {
      enabled: source.enabled === true,
      aliases,
      match_mode: source.match_mode === "startswith" ? "startswith" : "contains",
    },
    auto_speak: normalizeAutoSpeak(value.auto_speak),
    poke: normalizePokeConfig(value.poke),
    ...extra,
  };
}

async function readReplyStore(config) {
  const filePath =
    config.replyPath || `${config.server.remote_root}/astrbot/data/qqai_control/reply.json`;
  if (config.runtime_mode === "server") {
    try {
      return normalizeReplyStore(JSON.parse(fs.readFileSync(filePath, "utf8")));
    } catch (error) {
      if (error.code === "ENOENT") return defaultReplyStore();
      throw new Error(`Unable to read reply settings: ${error.message}`);
    }
  }

  const result = await runSsh(config, `cat ${shellQuote(filePath)} 2>/dev/null || true`, {
    timeoutMs: 12000,
  });
  if (result.code !== 0) {
    throw new Error((result.stderr || "Reply settings unavailable").trim());
  }
  if (!result.stdout.trim()) return defaultReplyStore();
  try {
    return normalizeReplyStore(JSON.parse(result.stdout));
  } catch (error) {
    throw new Error(`Unable to parse reply settings: ${error.message}`);
  }
}

async function writeReplyStore(config, store) {
  const normalized = normalizeReplyStore(store);
  normalized.updated_at = new Date().toISOString();
  const text = `${JSON.stringify(normalized, null, 2)}\n`;
  const filePath =
    config.replyPath || `${config.server.remote_root}/astrbot/data/qqai_control/reply.json`;

  if (config.runtime_mode === "server") {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tempPath = `${filePath}.tmp`;
    fs.writeFileSync(tempPath, text, { mode: 0o600 });
    fs.renameSync(tempPath, filePath);
    return normalized;
  }

  const result = await runSsh(
    config,
    `mkdir -p ${shellQuote(path.posix.dirname(filePath))} && cat > ${shellQuote(filePath)} && chmod 600 ${shellQuote(filePath)}`,
    { input: text, timeoutMs: 15000 },
  );
  if (result.code !== 0) {
    throw new Error((result.stderr || "Unable to write reply settings").trim());
  }
  return normalized;
}

function extractAstrbotConfig(value) {
  if (value?.config && typeof value.config === "object") return value.config;
  if (value && typeof value === "object") return value;
  throw new Error("AstrBot returned an invalid configuration");
}

function capabilityStorePath(config) {
  return (
    config.capabilitiesPath ||
    `${config.server.remote_root}/astrbot/data/qqai_control/capabilities.json`
  );
}

function defaultCapabilityStore() {
  return {
    version: 1,
    updated_at: new Date().toISOString(),
    web_page_reader: {
      enabled: false,
    },
    identity_injection: {
      enabled: true,
    },
    friend_list_tool: {
      enabled: true,
    },
    web_search_tool: {
      enabled: true,
    },
    memory_retrieval: {
      enabled: true,
    },
    memory_smart_write: {
      enabled: true,
    },
    memory_forgetting: {
      enabled: true,
    },
    image_gen: {
      enabled: true,
    },
  };
}

function normalizeCapabilityStore(value) {
  const source = value && typeof value === "object" ? value : {};
  const webPageReader =
    source.web_page_reader && typeof source.web_page_reader === "object"
      ? source.web_page_reader
      : {};
  const identityInjection =
    source.identity_injection && typeof source.identity_injection === "object"
      ? source.identity_injection
      : {};
  const friendListTool =
    source.friend_list_tool && typeof source.friend_list_tool === "object"
      ? source.friend_list_tool
      : {};
  const webSearchTool =
    source.web_search_tool && typeof source.web_search_tool === "object"
      ? source.web_search_tool
      : {};
  const memoryRetrieval =
    source.memory_retrieval && typeof source.memory_retrieval === "object"
      ? source.memory_retrieval
      : {};
  const memorySmartWrite =
    source.memory_smart_write && typeof source.memory_smart_write === "object"
      ? source.memory_smart_write
      : {};
  const memoryForgetting =
    source.memory_forgetting && typeof source.memory_forgetting === "object"
      ? source.memory_forgetting
      : {};
  const imageGen =
    source.image_gen && typeof source.image_gen === "object"
      ? source.image_gen
      : {};
  return {
    version: 1,
    updated_at: source.updated_at || new Date().toISOString(),
    web_page_reader: {
      enabled: webPageReader.enabled === true,
    },
    identity_injection: {
      enabled: identityInjection.enabled !== false,
    },
    friend_list_tool: {
      enabled: friendListTool.enabled !== false,
    },
    web_search_tool: {
      enabled: webSearchTool.enabled !== false,
    },
    memory_retrieval: {
      enabled: memoryRetrieval.enabled !== false,
    },
    memory_smart_write: {
      enabled: memorySmartWrite.enabled !== false,
    },
    memory_forgetting: {
      enabled: memoryForgetting.enabled !== false,
    },
    image_gen: {
      enabled: imageGen.enabled !== false,
    },
  };
}

async function readCapabilityStore(config) {
  const filePath = capabilityStorePath(config);
  if (config.runtime_mode === "server") {
    try {
      return normalizeCapabilityStore(JSON.parse(fs.readFileSync(filePath, "utf8")));
    } catch (error) {
      if (error.code === "ENOENT") return defaultCapabilityStore();
      throw new Error(`Unable to read capability settings: ${error.message}`);
    }
  }

  const result = await runSsh(config, `cat ${shellQuote(filePath)} 2>/dev/null || true`, {
    timeoutMs: 12000,
  });
  if (result.code !== 0) {
    throw new Error((result.stderr || "Capability settings unavailable").trim());
  }
  if (!result.stdout.trim()) return defaultCapabilityStore();
  try {
    return normalizeCapabilityStore(JSON.parse(result.stdout));
  } catch (error) {
    throw new Error(`Unable to parse capability settings: ${error.message}`);
  }
}

async function writeCapabilityStore(config, store) {
  const normalized = normalizeCapabilityStore(store);
  normalized.updated_at = new Date().toISOString();
  const text = `${JSON.stringify(normalized, null, 2)}\n`;
  const filePath = capabilityStorePath(config);

  if (config.runtime_mode === "server") {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tempPath = `${filePath}.tmp`;
    fs.writeFileSync(tempPath, text, { mode: 0o600 });
    fs.renameSync(tempPath, filePath);
    return normalized;
  }

  const result = await runSsh(
    config,
    `mkdir -p ${shellQuote(path.posix.dirname(filePath))} && cat > ${shellQuote(filePath)} && chmod 600 ${shellQuote(filePath)}`,
    { input: text, timeoutMs: 15000 },
  );
  if (result.code !== 0) {
    throw new Error((result.stderr || "Unable to write capability settings").trim());
  }
  return normalized;
}

const COMPUTER_USE_RUNTIMES = new Set(["none", "local", "sandbox"]);
const COMPUTER_USE_FILESYSTEM_SCOPES = new Set(["none", "workspace", "host"]);

function readCapabilityPolicy(value, defaults) {
  const policy = value && typeof value === "object" ? value : {};
  return {
    allow_execution:
      typeof policy.allow_execution === "boolean"
        ? policy.allow_execution
        : defaults.allow_execution,
    allow_network:
      typeof policy.allow_network === "boolean"
        ? policy.allow_network
        : defaults.allow_network,
    filesystem_scope: COMPUTER_USE_FILESYSTEM_SCOPES.has(policy.filesystem_scope)
      ? policy.filesystem_scope
      : defaults.filesystem_scope,
  };
}

function sanitizedCapabilityConfig(fullConfig) {
  const providerSettings =
    fullConfig?.provider_settings && typeof fullConfig.provider_settings === "object"
      ? fullConfig.provider_settings
      : {};
  const permissions =
    providerSettings.computer_use_local_permissions &&
    typeof providerSettings.computer_use_local_permissions === "object"
      ? providerSettings.computer_use_local_permissions
      : {};
  return {
    runtime: COMPUTER_USE_RUNTIMES.has(providerSettings.computer_use_runtime)
      ? providerSettings.computer_use_runtime
      : "none",
    require_admin: providerSettings.computer_use_require_admin !== false,
    admin: readCapabilityPolicy(permissions.admin, {
      allow_execution: true,
      allow_network: true,
      filesystem_scope: "host",
    }),
    member: readCapabilityPolicy(permissions.member, {
      allow_execution: false,
      allow_network: false,
      filesystem_scope: "workspace",
    }),
  };
}

function normalizeCapabilityPolicy(value, label) {
  if (!value || typeof value !== "object") {
    throw new Error(`${label}权限设置无效`);
  }
  const filesystemScope = String(value.filesystem_scope || "");
  if (!COMPUTER_USE_FILESYSTEM_SCOPES.has(filesystemScope)) {
    throw new Error(`${label}文件范围无效`);
  }
  if (typeof value.allow_execution !== "boolean" || typeof value.allow_network !== "boolean") {
    throw new Error(`${label}执行或联网设置无效`);
  }
  return {
    allow_execution: value.allow_execution,
    allow_network: value.allow_network,
    filesystem_scope: filesystemScope,
  };
}

function normalizeCapabilityInput(body) {
  const runtime = String(body?.runtime || "");
  if (!COMPUTER_USE_RUNTIMES.has(runtime)) {
    throw new Error("电脑能力运行模式无效");
  }
  if (typeof body.require_admin !== "boolean") {
    throw new Error("管理员限制设置无效");
  }
  const webPageReader =
    body?.web_page_reader && typeof body.web_page_reader === "object"
      ? body.web_page_reader
      : {};
  if (typeof webPageReader.enabled !== "boolean") {
    throw new Error("网页链接读取设置无效");
  }
  const identityInjection =
    body?.identity_injection && typeof body.identity_injection === "object"
      ? body.identity_injection
      : {};
  if (typeof identityInjection.enabled !== "boolean") {
    throw new Error("身份信息注入设置无效");
  }
  const friendListTool =
    body?.friend_list_tool && typeof body.friend_list_tool === "object"
      ? body.friend_list_tool
      : {};
  if (typeof friendListTool.enabled !== "boolean") {
    throw new Error("好友列表查询设置无效");
  }
  const webSearchTool =
    body?.web_search_tool && typeof body.web_search_tool === "object"
      ? body.web_search_tool
      : {};
  if (typeof webSearchTool.enabled !== "boolean") {
    throw new Error("全网搜索设置无效");
  }
  const memoryRetrieval =
    body?.memory_retrieval && typeof body.memory_retrieval === "object"
      ? body.memory_retrieval
      : {};
  if (typeof memoryRetrieval.enabled !== "boolean") {
    throw new Error("记忆智能检索设置无效");
  }
  const memorySmartWrite =
    body?.memory_smart_write && typeof body.memory_smart_write === "object"
      ? body.memory_smart_write
      : {};
  if (typeof memorySmartWrite.enabled !== "boolean") {
    throw new Error("记忆智能写入设置无效");
  }
  const memoryForgetting =
    body?.memory_forgetting && typeof body.memory_forgetting === "object"
      ? body.memory_forgetting
      : {};
  if (typeof memoryForgetting.enabled !== "boolean") {
    throw new Error("记忆遗忘曲线设置无效");
  }
  const imageGen =
    body?.image_gen && typeof body.image_gen === "object" ? body.image_gen : {};
  if (typeof imageGen.enabled !== "boolean") {
    throw new Error("AI 生图设置无效");
  }
  return {
    runtime,
    require_admin: body.require_admin,
    admin: normalizeCapabilityPolicy(body.admin, "管理员"),
    member: normalizeCapabilityPolicy(body.member, "普通成员"),
    web_page_reader: {
      enabled: webPageReader.enabled,
    },
    identity_injection: {
      enabled: identityInjection.enabled,
    },
    friend_list_tool: {
      enabled: friendListTool.enabled,
    },
    web_search_tool: {
      enabled: webSearchTool.enabled,
    },
    memory_retrieval: {
      enabled: memoryRetrieval.enabled,
    },
    memory_smart_write: {
      enabled: memorySmartWrite.enabled,
    },
    memory_forgetting: {
      enabled: memoryForgetting.enabled,
    },
    image_gen: {
      enabled: imageGen.enabled,
    },
  };
}

async function handleCapabilities(config, request, url, response) {
  if (request.method === "GET" && url.pathname === "/api/capabilities") {
    const [configValue, capabilityStore] = await Promise.all([
      astrbotRequest(config, "/api/config/get?conf_id=default"),
      readCapabilityStore(config),
    ]);
    const fullConfig = extractAstrbotConfig(configValue);
    jsonResponse(response, 200, {
      ok: true,
      ...sanitizedCapabilityConfig(fullConfig),
      web_page_reader: capabilityStore.web_page_reader,
      identity_injection: capabilityStore.identity_injection,
      friend_list_tool: capabilityStore.friend_list_tool,
      web_search_tool: capabilityStore.web_search_tool,
      memory_retrieval: capabilityStore.memory_retrieval,
      memory_smart_write: capabilityStore.memory_smart_write,
      memory_forgetting: capabilityStore.memory_forgetting,
      image_gen: capabilityStore.image_gen,
    });
    return;
  }

  if (!requireActionHeader(request, response)) return;
  const body = await readJsonBody(request);

  if (request.method === "PUT" && url.pathname === "/api/capabilities") {
    const input = normalizeCapabilityInput(body);
    const [configValue, capabilityStore] = await Promise.all([
      astrbotRequest(config, "/api/config/get?conf_id=default"),
      readCapabilityStore(config),
    ]);
    const fullConfig = extractAstrbotConfig(configValue);
    const nextConfig = JSON.parse(JSON.stringify(fullConfig));
    const providerSettings =
      nextConfig.provider_settings && typeof nextConfig.provider_settings === "object"
        ? nextConfig.provider_settings
        : {};
    const currentPermissions =
      providerSettings.computer_use_local_permissions &&
      typeof providerSettings.computer_use_local_permissions === "object"
        ? providerSettings.computer_use_local_permissions
        : {};
    nextConfig.provider_settings = {
      ...providerSettings,
      computer_use_runtime: input.runtime,
      computer_use_require_admin: input.require_admin,
      computer_use_local_permissions: {
        ...currentPermissions,
        admin: {
          ...(currentPermissions.admin || {}),
          ...input.admin,
        },
        member: {
          ...(currentPermissions.member || {}),
          ...input.member,
        },
      },
    };
    await astrbotRequest(config, "/api/config/astrbot/update", {
      method: "POST",
      body: { conf_id: "default", config: nextConfig },
    });
    const savedCapabilityStore = await writeCapabilityStore(config, {
      ...capabilityStore,
      web_page_reader: input.web_page_reader,
      identity_injection: input.identity_injection,
      friend_list_tool: input.friend_list_tool,
      web_search_tool: input.web_search_tool,
      memory_retrieval: input.memory_retrieval,
      memory_smart_write: input.memory_smart_write,
      memory_forgetting: input.memory_forgetting,
      image_gen: input.image_gen,
    });
    jsonResponse(response, 200, {
      ok: true,
      message: "能力开关已保存",
      ...sanitizedCapabilityConfig(nextConfig),
      web_page_reader: savedCapabilityStore.web_page_reader,
      identity_injection: savedCapabilityStore.identity_injection,
    });
    return;
  }

  jsonResponse(response, 404, { error: "Not found" });
}

function sanitizedAdminIds(fullConfig) {
  const ids = Array.isArray(fullConfig?.admins_id) ? fullConfig.admins_id : [];
  return Array.from(
    new Set(
      ids
        .map((value) => String(value || "").trim())
        .filter(Boolean),
    ),
  );
}

function normalizeAdminId(value) {
  const id = String(value || "").trim();
  if (!id) throw new Error("管理员 ID 不能为空");
  if (id.length > 128 || /[\r\n\t]/.test(id)) {
    throw new Error("管理员 ID 格式无效");
  }
  return id;
}

async function saveAdminIds(config, fullConfig, adminIds) {
  const nextConfig = JSON.parse(JSON.stringify(fullConfig));
  nextConfig.admins_id = adminIds;
  await astrbotRequest(config, "/api/config/astrbot/update", {
    method: "POST",
    body: { conf_id: "default", config: nextConfig },
  });
  return nextConfig;
}

async function handleAdmins(config, request, url, response) {
  if (request.method === "GET" && url.pathname === "/api/admins") {
    const configValue = await astrbotRequest(config, "/api/config/get?conf_id=default");
    const fullConfig = extractAstrbotConfig(configValue);
    jsonResponse(response, 200, {
      ok: true,
      admins: sanitizedAdminIds(fullConfig),
    });
    return;
  }

  if (!requireActionHeader(request, response)) return;

  if (request.method === "POST" && url.pathname === "/api/admins") {
    const body = await readJsonBody(request);
    let adminId;
    try {
      adminId = normalizeAdminId(body.id);
    } catch (error) {
      jsonResponse(response, 400, { error: error.message });
      return;
    }
    const configValue = await astrbotRequest(config, "/api/config/get?conf_id=default");
    const fullConfig = extractAstrbotConfig(configValue);
    const current = sanitizedAdminIds(fullConfig);
    if (current.includes(adminId)) {
      jsonResponse(response, 400, { error: "该管理员已经存在" });
      return;
    }
    const nextConfig = await saveAdminIds(config, fullConfig, [...current, adminId]);
    jsonResponse(response, 200, {
      ok: true,
      message: "管理员已添加",
      admins: sanitizedAdminIds(nextConfig),
    });
    return;
  }

  if (request.method === "DELETE" && url.pathname === "/api/admins") {
    let adminId;
    try {
      adminId = normalizeAdminId(url.searchParams.get("id"));
    } catch (error) {
      jsonResponse(response, 400, { error: error.message });
      return;
    }
    const configValue = await astrbotRequest(config, "/api/config/get?conf_id=default");
    const fullConfig = extractAstrbotConfig(configValue);
    const current = sanitizedAdminIds(fullConfig);
    if (!current.includes(adminId)) {
      jsonResponse(response, 404, { error: "管理员不存在" });
      return;
    }
    if (current.length <= 1) {
      jsonResponse(response, 400, { error: "至少需要保留一个管理员" });
      return;
    }
    const nextConfig = await saveAdminIds(
      config,
      fullConfig,
      current.filter((id) => id !== adminId),
    );
    jsonResponse(response, 200, {
      ok: true,
      message: "管理员已删除",
      admins: sanitizedAdminIds(nextConfig),
    });
    return;
  }

  jsonResponse(response, 404, { error: "Not found" });
}

function sanitizedReplyConfig(fullConfig, replyStore) {
  const platform = fullConfig?.platform_settings || {};
  const providerLtmSettings =
    fullConfig?.provider_ltm_settings && typeof fullConfig.provider_ltm_settings === "object"
      ? fullConfig.provider_ltm_settings
      : {};
  const rawContextCount = Number(providerLtmSettings.group_message_max_cnt);
  const imageCaptionProviderId =
    String(providerLtmSettings.image_caption_provider_id || "").trim() ||
    String(fullConfig?.provider_settings?.default_image_caption_provider_id || "").trim();
  return {
    native: {
      wake_prefix: Array.isArray(fullConfig?.wake_prefix) ? fullConfig.wake_prefix : ["/"],
      friend_message_needs_wake_prefix: platform.friend_message_needs_wake_prefix === true,
      reply_with_mention: platform.reply_with_mention === true,
      reply_with_quote: platform.reply_with_quote === true,
      reply_prefix: typeof platform.reply_prefix === "string" ? platform.reply_prefix : "",
      empty_mention_waiting: platform.empty_mention_waiting !== false,
      empty_mention_waiting_need_reply: platform.empty_mention_waiting_need_reply !== false,
      ignore_at_all: platform.ignore_at_all === true,
    },
    context: {
      enabled: providerLtmSettings.group_icl_enable === true,
      max_messages:
        Number.isFinite(rawContextCount) && rawContextCount >= 1
          ? Math.min(2000, Math.floor(rawContextCount))
          : 1000,
      read_files: replyStore.context?.read_files !== false,
      empty_mention_context: providerLtmSettings.group_message_history_enable === true,
      read_web_pages: replyStore.context?.read_web_pages !== false,
      allowed_file_extensions: normalizeAttachmentExtensions(
        replyStore.context?.allowed_file_extensions,
      ),
      max_file_size_mb: Math.max(
        1,
        Math.min(
          50,
          Math.floor(Number(replyStore.context?.max_file_size_mb) || 8),
        ),
      ),
      max_files: Math.max(
        1,
        Math.min(10, Math.floor(Number(replyStore.context?.max_files) || 3)),
      ),
    },
    name_trigger: replyStore.name_trigger,
    autoSpeak: {
      ...normalizeAutoSpeak(replyStore.auto_speak),
      personaOptions: readPersonaOptions(),
    },
    poke: normalizePokeConfig(replyStore.poke),
    image: {
      enabled:
        providerLtmSettings.image_caption === true ||
        Boolean(String(fullConfig?.provider_settings?.default_image_caption_provider_id || "").trim()),
      provider_id: imageCaptionProviderId,
      prompt:
        typeof fullConfig?.provider_settings?.image_caption_prompt === "string" &&
        fullConfig.provider_settings.image_caption_prompt.trim()
          ? fullConfig.provider_settings.image_caption_prompt
          : "Please describe the image using Chinese.",
    },
  };
}

function normalizeReplyInput(body) {
  const native = body?.native && typeof body.native === "object" ? body.native : {};
  const nameTrigger =
    body?.name_trigger && typeof body.name_trigger === "object"
      ? body.name_trigger
      : {};
  const wakePrefix = Array.from(
    new Set(
      (Array.isArray(native.wake_prefix) ? native.wake_prefix : [])
        .map((item) => String(item || "").trim().slice(0, 40))
        .filter(Boolean),
    ),
  ).slice(0, 12);
  if (!wakePrefix.length) {
    throw new Error("至少保留一个唤醒词");
  }
  const aliases = Array.from(
    new Set(
      (Array.isArray(nameTrigger.aliases) ? nameTrigger.aliases : [])
        .map((item) => String(item || "").trim().slice(0, 40))
        .filter(Boolean),
    ),
  ).slice(0, 24);
  if (nameTrigger.enabled === true && !aliases.length) {
    throw new Error("启用名称触发时至少填写一个名称");
  }
  const context =
    body?.context && typeof body.context === "object" ? body.context : {};
  const image = body?.image && typeof body.image === "object" ? body.image : {};
  const contextMaxMessages = Number(context.max_messages);
  if (
    !Number.isInteger(contextMaxMessages) ||
    contextMaxMessages < 1 ||
    contextMaxMessages > 2000
  ) {
    throw new Error("上下文读取条数必须在 1 到 2000 之间");
  }
  const maxFileSizeMb = Number(context.max_file_size_mb ?? 8);
  if (!Number.isInteger(maxFileSizeMb) || maxFileSizeMb < 1 || maxFileSizeMb > 50) {
    throw new Error("单个附件大小必须在 1 到 50 MB 之间");
  }
  const maxFiles = Number(context.max_files ?? 3);
  if (!Number.isInteger(maxFiles) || maxFiles < 1 || maxFiles > 10) {
    throw new Error("每次读取附件数必须在 1 到 10 个之间");
  }
  return {
    native: {
      wake_prefix: wakePrefix,
      platform_settings: {
        friend_message_needs_wake_prefix: native.friend_message_needs_wake_prefix === true,
        reply_with_mention: native.reply_with_mention === true,
        reply_with_quote: native.reply_with_quote === true,
        reply_prefix: String(native.reply_prefix || "").slice(0, 200),
        empty_mention_waiting: native.empty_mention_waiting !== false,
        empty_mention_waiting_need_reply:
          native.empty_mention_waiting_need_reply !== false,
        ignore_at_all: native.ignore_at_all === true,
      },
    },
    context: {
      enabled: context.enabled === true,
      max_messages: contextMaxMessages,
      read_files: context.read_files !== false,
      read_web_pages: context.read_web_pages !== false,
      allowed_file_extensions: normalizeAttachmentExtensions(
        context.allowed_file_extensions,
      ),
      max_file_size_mb: maxFileSizeMb,
      max_files: maxFiles,
      empty_mention_context: context.empty_mention_context === true,
    },
    name_trigger: {
      enabled: nameTrigger.enabled === true,
      aliases,
      match_mode: nameTrigger.match_mode === "startswith" ? "startswith" : "contains",
    },
    auto_speak: normalizeAutoSpeak(body?.auto_speak),
    // 老客户端不带 poke，别把已配好的文案冲回默认
    poke: body?.poke === undefined ? null : normalizePokeConfig(body.poke),
    image: {
      enabled: image.enabled === true,
      provider_id: String(image.provider_id || "").trim().slice(0, 128),
      prompt:
        String(image.prompt || "").trim().slice(0, 500) ||
        "Please describe the image using Chinese.",
    },
  };
}

async function handleReplies(config, request, url, response) {
  if (request.method === "GET" && url.pathname === "/api/replies") {
    const [configValue, replyStore] = await Promise.all([
      astrbotRequest(config, "/api/config/get?conf_id=default"),
      readReplyStore(config),
    ]);
    const fullConfig = extractAstrbotConfig(configValue);
    jsonResponse(response, 200, {
      ok: true,
      ...sanitizedReplyConfig(fullConfig, replyStore),
    });
    return;
  }

  if (!requireActionHeader(request, response)) return;
  const body = await readJsonBody(request);

  if (request.method === "PUT" && url.pathname === "/api/replies") {
    const input = normalizeReplyInput(body);
    const configValue = await astrbotRequest(config, "/api/config/get?conf_id=default");
    const fullConfig = extractAstrbotConfig(configValue);
    const nextConfig = JSON.parse(JSON.stringify(fullConfig));
    nextConfig.wake_prefix = input.native.wake_prefix;
    nextConfig.platform_settings = {
      ...(nextConfig.platform_settings || {}),
      ...input.native.platform_settings,
    };
    nextConfig.provider_ltm_settings = {
      ...(nextConfig.provider_ltm_settings || {}),
      group_icl_enable: input.context.enabled,
      group_message_max_cnt: input.context.max_messages,
      image_caption: input.image.enabled,
      image_caption_provider_id: input.image.enabled ? input.image.provider_id : "",
      // 空 @ 读上下文依赖群消息历史落库
      group_message_history_enable: input.context.empty_mention_context,
    };
    // 图片理解：主流程与群聊上下文两处都要同步，否则关掉后仍会走描述。
    nextConfig.provider_settings = {
      ...(nextConfig.provider_settings || {}),
      default_image_caption_provider_id: input.image.enabled ? input.image.provider_id : "",
      image_caption_prompt: input.image.prompt,
    };
    await astrbotRequest(config, "/api/config/astrbot/update", {
      method: "POST",
      body: { conf_id: "default", config: nextConfig },
    });
    // 保留面板没有表单的字段（如 context_budget_chars），否则保存一次就被抹掉
    const prevStore = await readReplyStore(config);
    const extras = {};
    for (const [key, value] of Object.entries(prevStore || {})) {
      if (["version", "context", "name_trigger", "image", "auto_speak", "poke", "updated_at"].includes(key)) continue;
      extras[key] = value;
    }
    const savedStore = await writeReplyStore(config, {
      ...extras,
      version: 1,
      context: input.context,
      name_trigger: input.name_trigger,
      image: input.image,
      auto_speak: input.auto_speak,
      poke: input.poke || prevStore.poke,
    });
    jsonResponse(response, 200, {
      ok: true,
      message: "回复设置已保存",
      ...sanitizedReplyConfig(nextConfig, savedStore),
    });
    return;
  }

  jsonResponse(response, 404, { error: "Not found" });
}

function qzoneStorePath(config) {
  return (
    config.qzonePath ||
    path.posix.join(
      config.server.remote_root || "/opt/qqai",
      "astrbot/data/qqai_control/qzone.json",
    )
  );
}

/* ---------- 说说配图：本地存一份，发布时再上传到空间图床 ---------- */
const QZONE_MEDIA_MAX_FILES = 9;
const QZONE_MEDIA_MAX_BYTES = 8 * 1024 * 1024;
const QZONE_MEDIA_TYPES = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
};

function qzoneMediaDir(config) {
  return path.join(path.dirname(qzoneStorePath(config)), "qzone_media");
}

function qzoneMediaPublicUrl(file) {
  return `/api/qzone/media/${encodeURIComponent(file)}`;
}

function qzonePostImages(post) {
  return (Array.isArray(post && post.images) ? post.images : []).map((img) => ({
    ...img,
    url: qzoneMediaPublicUrl(img.file),
  }));
}

/* 只接受 data URL：面板在浏览器里已经压过一次，这里只做落盘和校验 */
async function saveQzoneMedia(config, dataUrl, name) {
  if (config.runtime_mode !== "server") {
    throw new Error("配图目前只在服务器直连模式可用");
  }
  const match = /^data:([\w/+.-]+);base64,([\s\S]+)$/.exec(String(dataUrl || "").trim());
  if (!match) throw new Error("图片数据格式不正确");
  const mime = match[1].toLowerCase();
  const ext = QZONE_MEDIA_TYPES[mime];
  if (!ext) throw new Error("只支持 JPG / PNG / WebP / GIF 图片");
  const buffer = Buffer.from(match[2], "base64");
  if (!buffer.length) throw new Error("图片内容为空");
  if (buffer.length > QZONE_MEDIA_MAX_BYTES) throw new Error("单张图片不能超过 8MB");
  const dir = qzoneMediaDir(config);
  await fs.promises.mkdir(dir, { recursive: true });
  const file = `q_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}.${ext}`;
  await fs.promises.writeFile(path.join(dir, file), buffer);
  return {
    id: crypto.randomUUID(),
    file,
    name: String(name || file).slice(0, 120),
    size: buffer.length,
  };
}

function qzoneMediaMime(file) {
  const ext = path.extname(String(file || "")).toLowerCase();
  return {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".gif": "image/gif",
  }[ext] || "application/octet-stream";
}

/* 把本地图片传到空间图床，拿回 publish 需要的 pic_bo 与 richval。
   返回格式按网页版真实抓包解析：url 里 &bo= 之后那段就是 pic_bo。 */
async function uploadQzoneImage(store, absPath, gTk, uin, pSkey) {
  const raw = await fs.promises.readFile(absPath);
  const form = new URLSearchParams({
    filename: "filename",
    uploadtype: "1",
    albumtype: "7",
    exttype: "0",
    refer: "shuoshuo",
    skey: qzoneCookieValue(store.settings.cookie, "skey"),
    uin,
    p_uin: uin,
    zzpaneluin: uin,
    zzpanelkey: "",
    p_skey: pSkey,
    output_type: "json",
    charset: "utf-8",
    output_charset: "utf-8",
    upload_hd: "1",
    hd_width: "2048",
    hd_height: "10000",
    hd_quality: "96",
    base64: "1",
    picfile: raw.toString("base64"),
  });
  const url =
    process.env.QZONE_UPLOAD_URL ||
    `https://up.qzone.qq.com/cgi-bin/upload/cgi_upload_image?g_tk=${gTk}`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36",
      Cookie: store.settings.cookie,
      Origin: "https://user.qzone.qq.com",
      Referer: `https://user.qzone.qq.com/${uin}`,
      "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
    },
    body: form,
    signal: AbortSignal.timeout(60000),
  });
  const text = await response.text();
  const parsed = parseQzonePublishResponse(text);
  const data = parsed && typeof parsed.data === "object" && parsed.data ? parsed.data : null;
  const ret = Number(parsed && (parsed.ret ?? parsed.code ?? parsed.retcode));
  if (!data) {
    throw new Error(
      `空间图床返回异常（HTTP ${response.status}，ret=${Number.isNaN(ret) ? "?" : ret}）：${String(text)
        .replace(/\s+/g, " ")
        .slice(0, 120)}`,
    );
  }
  if (Number.isFinite(ret) && ret !== 0) {
    throw new Error(`空间图床拒绝上传（ret=${ret}）：${String(parsed.msg || "").slice(0, 80)}`);
  }
  const picUrl = String(data.url || "");
  if (!picUrl.includes("&bo=")) {
    throw new Error(`空间图床返回的图片地址异常：${picUrl.slice(0, 100)}`);
  }
  const picBo = picUrl.split("&bo=")[1];
  /* richval 格式（网页版抓包）：,albumid,lloc,sloc,type,height,width,,height,width */
  const parts = [
    data.albumid,
    data.lloc,
    data.sloc,
    data.type,
    data.height,
    data.width,
    data.height,
    data.width,
  ].map((v) => (v === undefined || v === null ? "" : String(v)));
  const rich = `,${parts[0]},${parts[1]},${parts[2]},${parts[3]},${parts[4]},${parts[5]},,${parts[6]},${parts[7]}`;
  return { picBo, richval: rich };
}

function defaultQzoneSettings() {
  return {
    enabled: false,
    approval_mode: "review",
    uin: "",
    cookie: "",
    notify_qq: "0",
    provider_id: "",
    persona_mode: "active",
    persona_id: "",
    memory_ids: [],
    daily_limit: 1,
    min_interval_minutes: 360,
    window_start: "10:00",
    window_end: "22:00",
    max_chars: 280,
    style_prompt: "",
    next_run_at: "",
  };
}

function defaultQzoneStore() {
  return {
    version: 1,
    updated_at: new Date().toISOString(),
    settings: defaultQzoneSettings(),
    posts: [],
    events: [],
  };
}

function normalizeQzoneTime(value, fallback) {
  const text = String(value || "").trim();
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text);
  return match ? text : fallback;
}

function normalizeQzoneSettings(value) {
  const defaults = defaultQzoneSettings();
  const source = value && typeof value === "object" ? value : {};
  const start = normalizeQzoneTime(source.window_start, defaults.window_start);
  const end = normalizeQzoneTime(source.window_end, defaults.window_end);
  return {
    enabled: source.enabled === true,
    approval_mode: source.approval_mode === "auto" ? "auto" : "review",
    uin: String(source.uin || "").replace(/\D/g, "").slice(0, 12),
    cookie: String(source.cookie || "").trim().slice(0, 30000),
    notify_qq: String(source.notify_qq || "")
      .replace(/\D/g, "")
      .slice(0, 12),
    provider_id: String(source.provider_id || "").trim().slice(0, 120),
    persona_mode: source.persona_mode === "fixed" ? "fixed" : "active",
    persona_id: String(source.persona_id || "").trim().slice(0, 120),
    memory_ids: Array.from(
      new Set(
        (Array.isArray(source.memory_ids) ? source.memory_ids : [])
          .map((item) => String(item || "").trim())
          .filter(Boolean),
      ),
    ).slice(0, 200),
    use_temporary_memory: source.use_temporary_memory === true,
    limits: normalizeQzoneLimits(source.limits),
    daily_limit: Math.max(1, Math.min(3, Number(source.daily_limit) || 1)),
    min_interval_minutes: Math.max(
      60,
      Math.min(1440, Number(source.min_interval_minutes) || 360),
    ),
    window_start: start < end ? start : defaults.window_start,
    window_end: start < end ? end : defaults.window_end,
    max_chars: Math.max(40, Math.min(1000, Number(source.max_chars) || 280)),
    style_prompt: String(source.style_prompt || "").trim().slice(0, 4000),
    next_run_at: String(source.next_run_at || "").trim().slice(0, 80),
  };
}

function normalizeQzoneStore(value) {
  const defaults = defaultQzoneStore();
  if (!value || typeof value !== "object") return defaults;
  const allowedStatuses = new Set([
    "draft",
    "pending_review",
    "publishing",
    "published",
    "failed",
    "uncertain",
    "rejected",
    "skipped",
  ]);
  const posts = (Array.isArray(value.posts) ? value.posts : [])
    .filter((item) => item && typeof item === "object")
    .map((item) => ({
      id: String(item.id || crypto.randomUUID()),
      source: ["automatic", "immediate"].includes(item.source)
        ? item.source
        : "manual",
      status: allowedStatuses.has(item.status) ? item.status : "draft",
      content: String(item.content || "").slice(0, 12000),
      topic: String(item.topic || "").slice(0, 300),
      reason: String(item.reason || "").slice(0, 1000),
      risk_flags: Array.isArray(item.risk_flags)
        ? item.risk_flags.map(String).slice(0, 20)
        : [],
      provider_id: String(item.provider_id || "").slice(0, 120),
      persona_id: String(item.persona_id || "").slice(0, 120),
      created_at: item.created_at || new Date().toISOString(),
      updated_at: item.updated_at || item.created_at || new Date().toISOString(),
      published_at: item.published_at || "",
      attempts: Math.max(0, Number(item.attempts) || 0),
      qzone_tid: String(item.qzone_tid || "").slice(0, 200),
      error: String(item.error || "").slice(0, 2000),
      images: (Array.isArray(item.images) ? item.images : [])
        .filter((img) => img && typeof img === "object" && img.file)
        .map((img) => ({
          id: String(img.id || img.file),
          file: path.basename(String(img.file)).replace(/[^A-Za-z0-9._-]/g, "").slice(0, 90),
          name: String(img.name || "").slice(0, 120),
          size: Math.max(0, Number(img.size) || 0),
          w: Math.max(0, Number(img.w) || 0),
          h: Math.max(0, Number(img.h) || 0),
        }))
        .filter((img) => img.file)
        .slice(0, 9),
    }))
    .slice(0, 120);
  const events = (Array.isArray(value.events) ? value.events : [])
    .filter((item) => item && typeof item === "object")
    .map((item) => ({
      id: String(item.id || crypto.randomUUID()),
      time: item.time || new Date().toISOString(),
      level: ["info", "warn", "error"].includes(item.level)
        ? item.level
        : "info",
      message: String(item.message || "").slice(0, 2000),
    }))
    .slice(0, 240);
  return {
    version: 1,
    updated_at: value.updated_at || new Date().toISOString(),
    settings: normalizeQzoneSettings(value.settings),
    posts,
    events,
  };
}

async function readQzoneStore(config) {
  const filePath = qzoneStorePath(config);
  if (config.runtime_mode === "server") {
    try {
      return normalizeQzoneStore(JSON.parse(fs.readFileSync(filePath, "utf8")));
    } catch (error) {
      if (error.code === "ENOENT") return defaultQzoneStore();
      throw new Error(`Unable to read QQ Zone store: ${error.message}`);
    }
  }

  const result = await runSsh(
    config,
    `cat ${shellQuote(filePath)} 2>/dev/null || true`,
    { timeoutMs: 15000 },
  );
  if (result.code !== 0) {
    throw new Error((result.stderr || "QQ Zone store unavailable").trim());
  }
  if (!result.stdout.trim()) return defaultQzoneStore();
  try {
    return normalizeQzoneStore(JSON.parse(result.stdout));
  } catch (error) {
    throw new Error(`Unable to parse QQ Zone store: ${error.message}`);
  }
}

async function writeQzoneStore(config, store) {
  const normalized = normalizeQzoneStore(store);
  normalized.updated_at = new Date().toISOString();
  const text = `${JSON.stringify(normalized, null, 2)}\n`;
  const filePath = qzoneStorePath(config);

  if (config.runtime_mode === "server") {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tempPath = `${filePath}.tmp`;
    fs.writeFileSync(tempPath, text, { mode: 0o600 });
    fs.renameSync(tempPath, filePath);
    return normalized;
  }

  const result = await runSsh(
    config,
    `mkdir -p ${shellQuote(path.posix.dirname(filePath))} && cat > ${shellQuote(filePath)} && chmod 600 ${shellQuote(filePath)}`,
    { input: text, timeoutMs: 20000 },
  );
  if (result.code !== 0) {
    throw new Error((result.stderr || "Unable to write QQ Zone store").trim());
  }
  return normalized;
}

function addQzoneEvent(store, message, level = "info") {
  store.events.unshift({
    id: crypto.randomUUID(),
    time: new Date().toISOString(),
    level,
    message: String(message || "").slice(0, 2000),
  });
  const configured = Number(store.settings?.limits?.events_max);
  const cap = Number.isInteger(configured) ? configured : 200;
  // 0 表示不限制；否则只保留最新的 N 条（events 是 unshift 写入，头部最新）
  if (cap > 0 && store.events.length > cap) {
    store.events = store.events.slice(0, cap);
  }
}

function chinaDateKey(value = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(value);
  const map = Object.fromEntries(parts.map((item) => [item.type, item.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

function chinaDateKeyOffset(offsetDays) {
  return chinaDateKey(new Date(Date.now() + offsetDays * 86400000));
}

function qzoneTimeMinutes(value) {
  const [hours, minutes] = normalizeQzoneTime(value, "00:00")
    .split(":")
    .map(Number);
  return hours * 60 + minutes;
}

// 在发布时间窗口内为「最早可行时刻」定位。jitter 为 true 时在剩余区间内随机取点
// （自动调度沿用原行为），为 false 时直接取最早可行时刻（手动执行后的结算）。
function computeQzoneRunAfter(settings, afterMs, options = {}) {
  const forceNextDay = options.forceNextDay === true;
  const jitter = options.jitter !== false;
  const anchor = Number.isFinite(afterMs) ? afterMs : Date.now();
  const minimum = Math.max(60000, anchor + 60000);
  for (let offset = forceNextDay ? 1 : 0; offset <= 8; offset += 1) {
    const date = chinaDateKeyOffset(offset);
    const startMs = Date.parse(`${date}T${settings.window_start}:00+08:00`);
    const endMs = Date.parse(`${date}T${settings.window_end}:00+08:00`);
    const lower = Math.max(startMs, minimum);
    if (endMs - lower < 120000) continue;
    if (!jitter) {
      return new Date(Math.min(lower, endMs - 60000)).toISOString();
    }
    const span = Math.max(60000, endMs - lower - 60000);
    const candidate = lower + Math.floor(Math.random() * span);
    return new Date(candidate).toISOString();
  }
  return new Date(Date.now() + 86400000).toISOString();
}

function computeNextQzoneRun(settings, afterMs = Date.now(), forceNextDay = false) {
  return computeQzoneRunAfter(settings, afterMs, { forceNextDay, jitter: true });
}

function qzoneCookieValue(cookie, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|;\\s*)${escaped}=([^;]*)`, "i").exec(
    String(cookie || ""),
  );
  return match ? decodeURIComponent(match[1].trim()) : "";
}

function qzoneUin(settings) {
  const explicit = String(settings.uin || "").replace(/\D/g, "");
  if (explicit) return explicit;
  const cookieUin = qzoneCookieValue(settings.cookie, "uin").replace(/\D/g, "");
  return cookieUin.replace(/^0+/, "");
}

function qzoneConfigured(settings) {
  return Boolean(qzoneUin(settings) && qzoneCookieValue(settings.cookie, "p_skey"));
}

// 临时记忆：对话自动提炼（auto）与空间说说回写（qzone）。
// 固定记忆（manual）仍由记忆列表逐条勾选；临时记忆只用一个开关整体启用。
// 开关打开即全部纳入，100 条只是防止记忆库无限增长后的极端情况的硬上限。
const QZONE_TEMP_MEMORY_LIMIT = 100;

function isTemporaryMemory(memory) {
  const source = String(memory?.source || "manual");
  return source === "auto" || source === "qzone";
}

// 空间数据上限：0 表示不限制。
// pending_max 只约束待审核/草稿，已发布和已拒绝的历史不受影响。
function normalizeQzoneLimits(value) {
  const v = value && typeof value === "object" ? value : {};
  const pending = Number(v.pending_max);
  const events = Number(v.events_max);
  return {
    pending_max:
      Number.isInteger(pending) && pending >= 0 && pending <= 500 ? pending : 20,
    events_max:
      Number.isInteger(events) && events >= 0 && events <= 5000 ? events : 200,
  };
}

function sanitizeQzoneSettings(settings) {
  return {
    enabled: settings.enabled,
    approval_mode: settings.approval_mode,
    uin: settings.uin,
    cookie_configured: Boolean(settings.cookie),
    cookie_ready: qzoneConfigured(settings),
    notify_qq: settings.notify_qq,
    provider_id: settings.provider_id,
    persona_mode: settings.persona_mode,
    persona_id: settings.persona_id,
    memory_ids: settings.memory_ids,
    use_temporary_memory: settings.use_temporary_memory === true,
    limits: settings.limits,
    daily_limit: settings.daily_limit,
    min_interval_minutes: settings.min_interval_minutes,
    window_start: settings.window_start,
    window_end: settings.window_end,
    max_chars: settings.max_chars,
    style_prompt: settings.style_prompt,
    next_run_at: settings.next_run_at,
  };
}

// ===== QQ空间主页点赞 =====
function likeStorePath(config) {
  return path.join(
    config.server?.remote_root || "/opt/qqai",
    "astrbot/data/qqai_control/qq_likes.json",
  );
}

function normalizeLikeStore(value) {
  const v = value && typeof value === "object" ? value : {};
  const history = {};
  if (v.history && typeof v.history === "object") {
    for (const [day, items] of Object.entries(v.history)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Array.isArray(items)) continue;
      history[day] = items
        .map((item) => String(item).replace(/\D/g, ""))
        .filter(Boolean)
        .slice(0, 2000);
    }
  }
  const rawSeconds = Number(v.interval_seconds);
  return {
    enabled: v.enabled === true,
    daily_limit: Math.min(2000, Math.max(1, Math.floor(Number(v.daily_limit) || 20))),
    times_per_friend: Math.min(
      10,
      Math.max(1, Math.floor(Number(v.times_per_friend) || 1)),
    ),
    interval_seconds: Math.min(
      86400,
      Math.max(1, Math.floor(Number.isFinite(rawSeconds) && rawSeconds > 0 ? rawSeconds : 30)),
    ),
    window_start: normalizeQzoneTime(v.window_start, "09:00"),
    window_end: normalizeQzoneTime(v.window_end, "23:00"),
    reply_enabled: v.reply_enabled !== false,
    reply_times: Math.min(10, Math.max(1, Math.floor(Number(v.reply_times) || 1))),
    history,
    last_run_at: String(v.last_run_at || ""),
    last_result: String(v.last_result || "").slice(0, 200),
  };
}

function readLikeStore(config) {
  try {
    return normalizeLikeStore(
      JSON.parse(fs.readFileSync(likeStorePath(config), "utf8")),
    );
  } catch {
    return normalizeLikeStore(null);
  }
}

function writeLikeStore(config, store) {
  const filePath = likeStorePath(config);
  const normalized = normalizeLikeStore(store);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.tmp`;
  fs.writeFileSync(tempPath, `${JSON.stringify(normalized, null, 2)}\n`, {
    mode: 0o600,
  });
  fs.renameSync(tempPath, filePath);
  return normalized;
}

function shanghaiMinutes(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Shanghai",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return Number(values.hour) * 60 + Number(values.minute);
}

const PERIOD_NAMES = [
  [0, 5, "深夜"], [5, 8, "清晨"], [8, 11, "上午"], [11, 13, "中午"],
  [13, 17, "下午"], [17, 19, "傍晚"], [19, 23, "晚上"], [23, 24, "深夜"],
];

function shanghaiNowText(date = new Date()) {
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false, weekday: "long",
  }).formatToParts(date);
  const v = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const hh = Number(v.hour) % 24;
  const period = (PERIOD_NAMES.find(([a, b]) => hh >= a && hh < b) || [0, 0, ""])[2];
  return `${v.year}年${v.month}月${v.day}日 ${v.weekday} ${String(hh).padStart(2, "0")}:${v.minute}（北京时间，${period}）`;
}

const CN_HOURS = {
  一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6,
  七: 7, 八: 8, 九: 9, 十: 10, 十一: 11, 十二: 12,
};
const HOUR_CLAIM_RE =
  /(现在|已经|都|快|才|差不多)[^。，！？；]{0,4}?(\d{1,2}|十[一二]?|[一二两三四五六七八九])\s*点/g;

const PERIOD_SPAN = {
  凌晨: [0, 5], 半夜: [0, 4], 早上: [5, 9], 上午: [8, 11],
  中午: [11, 13], 下午: [13, 17], 傍晚: [17, 19],
  晚上: [19, 23], 夜里: [21, 24],
};
const PERIOD_CLAIM_RE =
  /(凌晨|半夜|早上|上午|中午|下午|傍晚|晚上|夜里)[^。，！？；]{0,6}?(\d{1,2}|十[一二]?|[一二两三四五六七八九])\s*点/g;

function hourValue(raw) {
  return /^\d+$/.test(raw) ? Number(raw) : CN_HOURS[raw] || 0;
}

function periodClaimMismatch(text) {
  const s = String(text || "");
  const now = shanghaiHour();
  PERIOD_CLAIM_RE.lastIndex = 0;
  let m;
  while ((m = PERIOD_CLAIM_RE.exec(s))) {
    const period = m[1];
    const h = hourValue(m[2]);
    if (!h) continue;
    const span = PERIOD_SPAN[period];
    if (!span) continue;
    // 12 小时制换算成 24 小时
    let h24 = h;
    if (h < 12 && span[0] >= 13) h24 = h + 12;
    if (h === 12 && span[0] >= 13) h24 = 12;
    const inSpan = h24 >= span[0] - 1 && h24 <= span[1] + 1;
    const rawGap = (((h24 - now) % 24) + 24) % 24;
    const nearNow = Math.min(rawGap, 24 - rawGap) <= 1;
    if (!inSpan || !nearNow) return m[0];
  }
  return "";
}

function shanghaiHour(date = new Date()) {
  const hh = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Shanghai", hour: "2-digit", hour12: false,
  }).format(date);
  return Number(hh) % 24;
}

const QUOTE_HINT =
  /(说|讲|提|约|定|记得|上次|之前|那天|改天|周会|会议|开会|安排|上班|上课|课|班|集合|答应|聊)/;
const ANY_HOUR_RE =
  /(?<![有一差这那么])(凌晨|半夜|早上|上午|中午|下午|傍晚|晚上|夜里)?(\d{1,2}|十[一二]?|[一二两三四五六七八九])\s*点[多半钟整了]/g;

// 主动开场白里不许出现钟点：要么是在替对方回忆旧约定（有引用标记，放行），
// 要么就是在陈述/想象当下的时间（一律判错，重写或删句）。
function timeClaimMismatch(text) {
  const s = String(text || "");
  if (QUOTE_HINT.test(s)) return "";
  ANY_HOUR_RE.lastIndex = 0;
  const m = ANY_HOUR_RE.exec(s);
  return m ? m[0] : "";
}

function stripTimeClaim(text) {
  const parts = String(text || "").split(/(?<=[。！？；])/);
  const kept = parts.filter((sentence) => !timeClaimMismatch(sentence));
  return kept.join("").trim();
}

async function likeProfile(config, targetUin, times = 1) {
  const target = String(targetUin || "").replace(/\D/g, "");
  if (!target) throw new Error("目标 QQ 号无效");
  const qzoneStore = await readQzoneStore(config);
  const myUin = qzoneUin(qzoneStore.settings);
  if (myUin && target === myUin) throw new Error("不能给自己点赞");
  const count = Math.min(10, Math.max(1, Math.floor(Number(times) || 1)));
  const credentials = await readSecrets(config);
  const token = credentials.ONEBOT_TOKEN;
  if (!token) throw new Error("secrets.env 中缺少 ONEBOT_TOKEN");
  const response = await fetch("http://127.0.0.1:3000/send_like", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ user_id: Number(target), times: count }),
    signal: AbortSignal.timeout(15000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.status !== "ok") {
    throw new Error(
      data.wording || data.message || `点赞失败 (HTTP ${response.status})`,
    );
  }
  return { ok: true, message: `已给 ${target} 点了 ${count} 个赞` };
}

let friendCache = { at: 0, list: [] };

async function fetchFriendList(config, force = false) {
  if (
    !force &&
    friendCache.list.length &&
    Date.now() - friendCache.at < 5 * 60 * 1000
  ) {
    return friendCache.list;
  }
  const credentials = await readSecrets(config);
  const token = credentials.ONEBOT_TOKEN;
  if (!token) throw new Error("secrets.env 中缺少 ONEBOT_TOKEN");
  const response = await fetch("http://127.0.0.1:3000/get_friend_list", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: "{}",
    signal: AbortSignal.timeout(20000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.status !== "ok") {
    throw new Error(data.wording || "获取好友列表失败");
  }
  const qzoneStore = await readQzoneStore(config);
  const myUin = qzoneUin(qzoneStore.settings);
  const list = (Array.isArray(data.data) ? data.data : [])
    .map((item) => ({
      uin: String(item?.user_id || "").replace(/\D/g, ""),
      nickname: String(item?.nickname || "").slice(0, 40),
      remark: String(item?.remark || "").slice(0, 40),
    }))
    .filter((item) => item.uin && item.uin !== myUin);
  friendCache = { at: Date.now(), list };
  return list;
}

async function runLikeTick(config, options = {}) {
  if (likeRunning) return;
  likeRunning = true;
  try {
    const store = readLikeStore(config);
    if (!store.enabled) return;
    const today = chinaDateKey();
    const done = Array.isArray(store.history[today]) ? store.history[today] : [];
    if (done.length >= store.daily_limit) return;
    const minutes = shanghaiMinutes();
    if (
      minutes < qzoneTimeMinutes(store.window_start) ||
      minutes > qzoneTimeMinutes(store.window_end)
    ) {
      return;
    }
    if (store.last_run_at && options.skipInterval !== true) {
      const last = Date.parse(store.last_run_at);
      if (
        Number.isFinite(last) &&
        Date.now() - last < store.interval_seconds * 1000
      ) {
        return;
      }
    }

    const friends = await fetchFriendList(config);
    if (!friends.length) return;
    const target = friends.find((item) => !done.includes(item.uin));
    if (!target) return;

    store.last_run_at = new Date().toISOString();
    try {
      const result = await likeProfile(config, target.uin, store.times_per_friend);
      store.history[today] = Array.from(new Set([...done, target.uin]));
      store.history = Object.fromEntries(
        Object.entries(store.history).sort().slice(-14),
      );
      store.last_result = `${result.message}（${target.remark || target.nickname || target.uin}）`;
    } catch (error) {
      store.last_result = `点赞 ${target.uin} 失败：${error.message}`;
    }
    writeLikeStore(config, store);
  } catch (error) {
    console.warn(`[profile-like] ${error.message}`);
  } finally {
    likeRunning = false;
  }
}

// ===== 主动找好友聊天 =====
let autoChatTimer = null;
let autoChatRunning = false;

function proactiveSentPath(config) {
  return path.join(
    config.server?.remote_root || "/opt/qqai",
    "astrbot/data/qqai_control/proactive_sent.json",
  );
}

// 记下「我说过什么」。AstrBot 的插件 qqai_proactive_memory 会读这个文件，
// 在对方下次开口时把这些消息回放给模型，避免它否认自己说过的话。
function recordProactiveSent(config, uin, text) {
  const id = String(uin || "").trim();
  const body = String(text || "").replace(/[\r\n]+/g, " ").trim();
  if (!id || !body) return;
  const filePath = proactiveSentPath(config);
  const keepMs = 7 * 24 * 3600 * 1000;
  const now = Date.now();
  let items = [];
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (Array.isArray(raw?.items)) items = raw.items;
  } catch (error) {
    if (error.code !== "ENOENT") {
      console.warn(`[auto-chat] proactive log read: ${error.message}`);
    }
  }
  items = items
    .filter((item) => item && item.text && now - Date.parse(item.at || "") < keepMs)
    .slice(-49);
  items.push({
    umo: `snowluma:FriendMessage:${id}`,
    uin: id,
    text: body.slice(0, 500),
    at: new Date(now).toISOString(),
  });
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.tmp`;
  fs.writeFileSync(tempPath, `${JSON.stringify({ items }, null, 2)}\n`, {
    mode: 0o600,
  });
  fs.renameSync(tempPath, filePath);
}

function autoChatStorePath(config) {
  return path.join(
    config.server?.remote_root || "/opt/qqai",
    "astrbot/data/qqai_control/auto_chat.json",
  );
}

function normalizeAutoChatStore(value) {
  const v = value && typeof value === "object" ? value : {};
  return {
    version: 1,
    enabled: v.enabled === true,
    daily_limit: Math.min(50, Math.max(1, Math.floor(Number(v.daily_limit) || 3))),
    min_interval_minutes: Math.min(
      1440,
      Math.max(10, Math.floor(Number(v.min_interval_minutes) || 60)),
    ),
    window_start: /^\d{2}:\d{2}$/.test(String(v.window_start || ""))
      ? v.window_start
      : "09:00",
    window_end: /^\d{2}:\d{2}$/.test(String(v.window_end || ""))
      ? v.window_end
      : "23:00",
    idle_threshold_minutes: Math.min(
      10080,
      Math.max(0, Math.floor(Number(v.idle_threshold_minutes) || 120)),
    ),
    provider_id: String(v.provider_id || "").trim().slice(0, 128),
    prompt_template: String(v.prompt_template || "").trim().slice(0, 2000),
    history: v.history && typeof v.history === "object" ? v.history : {},
    last_chat_at: String(v.last_chat_at || ""),
    next_chat_at: String(v.next_chat_at || ""),
    last_result: String(v.last_result || ""),
  };
}

function readAutoChatStore(config) {
  const filePath = autoChatStorePath(config);
  try {
    return normalizeAutoChatStore(JSON.parse(fs.readFileSync(filePath, "utf8")));
  } catch (error) {
    if (error.code === "ENOENT") return normalizeAutoChatStore({});
    throw new Error(`Unable to read auto-chat settings: ${error.message}`);
  }
}

function writeAutoChatStore(config, store) {
  const normalized = normalizeAutoChatStore(store);
  normalized.updated_at = new Date().toISOString();
  const filePath = autoChatStorePath(config);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.tmp`;
  fs.writeFileSync(tempPath, `${JSON.stringify(normalized, null, 2)}\n`, {
    mode: 0o600,
  });
  fs.renameSync(tempPath, filePath);
  return normalized;
}

function autoChatNextAt(store, nowMs = Date.now()) {
  const base = store.min_interval_minutes * 60000;
  const jitter = Math.floor(Math.random() * base);
  const anchor = nowMs + base + jitter;
  // 落在「开始时间~结束时间」窗口内：超出当天窗口则顺延到下一天窗口
  return computeQzoneRunAfter(
    { window_start: store.window_start, window_end: store.window_end },
    anchor,
    { jitter: true },
  );
}

let friendLastSeenCache = { at: 0, map: new Map() };

async function fetchFriendLastSeen(config) {
  if (
    friendLastSeenCache.map.size &&
    Date.now() - friendLastSeenCache.at < 5 * 60 * 1000
  ) {
    return friendLastSeenCache.map;
  }
  const data = await astrbotRequest(
    config,
    "/api/v1/conversations?page=1&page_size=200&group_by_session=true&include_history=false",
  );
  const items = Array.isArray(data?.conversations)
    ? data.conversations
    : Array.isArray(data?.items)
      ? data.items
      : [];
  const map = new Map();
  for (const item of items) {
    const uid = String(item?.user_id || item?.session_id || "");
    const match = uid.match(/FriendMessage:(\d+)/);
    if (!match) continue;
    const ts = Number(item?.updated_at || 0);
    if (Number.isFinite(ts) && ts > 0) map.set(match[1], ts * 1000);
  }
  friendLastSeenCache = { at: Date.now(), map };
  return map;
}

async function generateAutoChatMessage(config, store, friend) {
  const [personas, configValue] = await Promise.all([
    astrbotRequest(config, "/api/v1/personas"),
    astrbotRequest(config, "/api/config/get?conf_id=default"),
  ]);
  const fullConfig = extractAstrbotConfig(configValue);
  const personaId = personaDefaultId(fullConfig, personas || []);
  const persona = (personas || []).find((item) => item.persona_id === personaId);
  const nickname = friend.remark || friend.nickname || friend.uin;
  const uin = String(friend.uin || "");
  let memoryText = "无";
  if (store.memory_enabled !== false) {
    const memoryStore = await readMemoryStore(config);
    const sessionKey = `FriendMessage:${uin}`;
    const scoped = memoryStore.memories
      .filter((memory) => memory.enabled !== false)
      .map((memory) => {
        const source = String(memory.source || "");
        const session = String(memory.source_session || "");
        // 只注入全局记忆与这位好友自己的私聊记忆；群记忆、别人的私聊记忆一律剔除，避免认错人
        if (source === "manual") return { memory, scope: "[全局·固定记忆]" };
        if (source === "qzone") return { memory, scope: "[全局·QQ空间]" };
        if (session === sessionKey) return { memory, scope: "[与TA的私聊记忆]" };
        return null;
      })
      .filter(Boolean)
      .slice(0, 15);
    memoryText = scoped.length
      ? scoped
          .map(
            (item) =>
              `- ${item.scope} ${item.memory.title}: ${String(item.memory.content || "").slice(0, 300)}`,
          )
          .join("\n")
      : "无";
  }
  const promptItems = [
    `当前时间：${shanghaiNowText()}`,
    `对方：${nickname}（QQ号 ${uin}）`,
    `人格名称：${persona?.persona_id || "未指定"}`,
    `人格设定：\n${String(persona?.system_prompt || "自然、克制、真诚").slice(0, 8000)}`,
    `可用记忆（已按对方筛选）：\n${memoryText}`,
  ];
  if (store.memory_enabled !== false) {
    promptItems.push(
      `称呼与记忆规则：`,
      `- 对方的称呼一律用「${nickname}」，除非[全局·固定记忆]中明确写明该 QQ 号对应的特殊关系（如主人、爸爸），才对那个 QQ 号使用特殊称呼。`,
      `- [与TA的私聊记忆]只属于对方本人；其他人和其他群的记忆已被剔除，绝不能套用在对方头上。`,
      `- 记忆里没有的信息不要编造。`,
    );
  }
  if (store.prompt_template) {
    promptItems.push(`自定义框架（务必遵循，优先级最高）：\n${store.prompt_template}`);
  }
  promptItems.push(
    `时间与事实规则：`,
    `- 上面「当前时间」是唯一可信的时间，禁止自行推算、改写或编造钟点。`,
    `- 消息里不要陈述具体几点；如必须提及，只能与「当前时间」完全一致。`,
    `- 不要描写天色、太阳位置、天气、窗外这类你无法观测的现实细节。`,
    `- 不要编造对方此刻正在做什么；只能基于记忆里已写明的事来问。`,
  );
  promptItems.push(
    `要求：`,
    `1. 一条 20 到 60 字的中文私聊消息，自然、口语化，像朋友随手发来的一句话。`,
    `2. 不要自我介绍、不要说"我是 AI/机器人"、不要营销、不要一次问一串问题。`,
    `3. 内容贴合人格口吻，可以关心、分享小事、闲聊，但不要编造具体的现实经历。`,
    `4. 直接输出正文，一行即可。`,
  );
  const messages = [
    {
      role: "system",
      content:
        "你是 QQAI 的主动聊天模块。你要以机器人的人格，给一位好友发一条自然、不突兀的私聊开场白。只输出开场白正文，不要任何解释、引号或前缀，内容必须像真人随手发的消息。",
    },
    {
      role: "user",
      content: promptItems.join("\n\n"),
    },
  ];
  let providerId = store.provider_id;
  if (!providerId) {
    const providers = Array.isArray(fullConfig?.provider) ? fullConfig.provider : [];
    const main = providers.find((item) => item.enable !== false) || providers[0];
    providerId = String(main?.id || "").trim();
  }
  if (!providerId) throw new Error("没有可用的聊天模型");
  const clean = (raw) =>
    String(raw || "")
      .trim()
      .replace(/[\r\n]+/g, " ")
      .replace(/^["'“”\s]+|["'“”\s]+$/g, "")
      .slice(0, 120);

  const text = await callQzoneModel(config, providerId, messages, 90);
  let content = clean(text);
  if (!content) throw new Error("模型没有生成开场白");

  const bad = timeClaimMismatch(content);
  if (bad) {
    const retryMessages = messages.concat([
      {
        role: "user",
        content: `你上一条里的时间说错了：现在是${shanghaiNowText()}，你写成了「${bad}」。重写一条，不要出现任何钟点，也不要提天色或天气。`,
      },
    ]);
    let retried = "";
    try {
      retried = clean(await callQzoneModel(config, providerId, retryMessages, 90));
    } catch (err) {
      retried = "";
    }
    if (retried && !timeClaimMismatch(retried)) {
      content = retried;
    } else {
      content = stripTimeClaim(content);
    }
    if (!content) {
      try {
        const plain = clean(
          await callQzoneModel(
            config,
            providerId,
            messages.concat([
              {
                role: "user",
                content:
                  "换一条：只说你自己的日常小事，二十到三十字，不要出现任何时间、钟点、天气或天色。",
              },
            ]),
            90,
          ),
        );
        content = plain && !timeClaimMismatch(plain) ? plain : "";
      } catch (err) {
        content = "";
      }
    }
  }
  if (!content) {
    console.warn("[auto-chat] 生成内容不含合规时间，跳过本次");
  }
  return content;
}

async function runAutoChatTick(config, options = {}) {
  if (autoChatRunning) return;
  autoChatRunning = true;
  try {
    const store = readAutoChatStore(config);
    if (!store.enabled) return;
    const today = chinaDateKey();
    const done = Array.isArray(store.history[today]) ? store.history[today] : [];
    if (done.length >= store.daily_limit) {
      // 今日名额已用完：把「下次联系时间」顺延到明天的时间窗口，避免一直卡在今天
      const next = Date.parse(store.next_chat_at || "");
      const tomorrowStart = Date.parse(
        `${chinaDateKeyOffset(1)}T${store.window_start || "09:00"}:00+08:00`,
      );
      if (!Number.isFinite(next) || next < tomorrowStart) {
        store.next_chat_at = computeQzoneRunAfter(store, tomorrowStart, {
          jitter: true,
        });
        writeAutoChatStore(config, store);
      }
      return;
    }
    const minutes = shanghaiMinutes();
    if (
      minutes < qzoneTimeMinutes(store.window_start) ||
      minutes > qzoneTimeMinutes(store.window_end)
    ) {
      return;
    }
    if (!options.manual && store.next_chat_at) {
      const next = Date.parse(store.next_chat_at);
      if (Number.isFinite(next) && Date.now() < next) return;
    }
    if (!options.manual && store.last_chat_at) {
      const last = Date.parse(store.last_chat_at);
      if (
        Number.isFinite(last) &&
        Date.now() - last < store.min_interval_minutes * 60000
      ) {
        return;
      }
    }
    const friends = await fetchFriendList(config);
    if (!friends.length) return;
    // 查每个好友的最后对话时间，找出「今天还没联系过」且「沉默够久」的候选
    let lastSeen = new Map();
    try {
      lastSeen = await fetchFriendLastSeen(config);
    } catch {
      // 查不到会话历史时退化为不筛选，保持功能可用
    }
    const idleThreshold = store.idle_threshold_minutes * 60000;
    const candidates = [];
    for (const item of friends) {
      if (done.includes(item.uin)) continue;
      const seen = lastSeen.get(item.uin);
      if (store.idle_threshold_minutes <= 0) {
        candidates.push({ friend: item, weight: seen == null ? 3 : 1 });
        continue;
      }
      if (seen == null) {
        // 从未聊过，优先级更高
        candidates.push({ friend: item, weight: 3 });
      } else if (Date.now() - seen >= idleThreshold) {
        // 聊过但已超过沉默阈值
        candidates.push({ friend: item, weight: 1 });
      }
    }
    if (!candidates.length) return;
    // 在满足条件的好友中加权随机：未聊过权重 3，聊过但沉默够久权重 1
    const totalWeight = candidates.reduce((sum, item) => sum + item.weight, 0);
    let pick = Math.random() * totalWeight;
    let target = candidates[candidates.length - 1].friend;
    for (const item of candidates) {
      pick -= item.weight;
      if (pick <= 0) {
        target = item.friend;
        break;
      }
    }
    const message = await generateAutoChatMessage(config, store, target);
    if (!message) return;
    await oneBotCall(config, "send_private_msg", {
      user_id: Number(target.uin),
      message,
    });
    try {
      recordProactiveSent(config, target.uin, message);
    } catch (error) {
      console.warn(`[auto-chat] proactive log write: ${error.message}`);
    }
    store.history[today] = Array.from(new Set([...done, target.uin]));
    store.history = Object.fromEntries(
      Object.entries(store.history).sort().slice(-30),
    );
    store.last_chat_at = new Date().toISOString();
    store.next_chat_at = autoChatNextAt(store);
    store.last_result = `已主动联系 ${target.remark || target.nickname || target.uin}：${message}`;
    writeAutoChatStore(config, store);
    console.log(`[auto-chat] sent to ${target.uin}: ${message}`);
  } catch (error) {
    console.warn(`[auto-chat] ${error.message}`);
  } finally {
    autoChatRunning = false;
  }
}

function startAutoChatScheduler(config) {
  if (config.runtime_mode !== "server") return;
  clearInterval(autoChatTimer);
  setTimeout(() => runAutoChatTick(config), 30000);
  autoChatTimer = setInterval(() => runAutoChatTick(config), 60 * 1000);
}

function autoChatSnapshot(config, store = readAutoChatStore(config)) {
  const today = chinaDateKey();
  const done = Array.isArray(store.history[today]) ? store.history[today] : [];
  return {
    ok: true,
    settings: store,
    today: { date: today, count: done.length, daily_limit: store.daily_limit },
    next_chat_at: store.next_chat_at,
    last_result: store.last_result,
  };
}

async function handleAutoChat(config, request, url, response) {
  if (request.method === "GET" && url.pathname === "/api/auto-chat") {
    jsonResponse(response, 200, autoChatSnapshot(config));
    return;
  }
  if (!requireActionHeader(request, response)) return;
  const body = await readJsonBody(request);
  if (request.method === "PUT" && url.pathname === "/api/auto-chat/settings") {
    const settings =
      body?.settings && typeof body.settings === "object" ? body.settings : {};
    const store = writeAutoChatStore(config, {
      ...readAutoChatStore(config),
      ...settings,
    });
    jsonResponse(response, 200, {
      ok: true,
      message: store.enabled ? "主动聊天已开启" : "主动聊天已关闭",
      ...autoChatSnapshot(config, store),
    });
    return;
  }
  if (request.method === "POST" && url.pathname === "/api/auto-chat/run") {
    await runAutoChatTick(config, { manual: true });
    jsonResponse(response, 200, {
      ok: true,
      message: "已尝试主动联系一位好友",
      ...autoChatSnapshot(config),
    });
    return;
  }
  if (request.method === "POST" && url.pathname === "/api/auto-chat/refresh-time") {
    const store = readAutoChatStore(config);
    const todayKey = chinaDateKey();
    const todayDone = Array.isArray(store.history[todayKey])
      ? store.history[todayKey].length
      : 0;
    if (todayDone >= store.daily_limit) {
      // 今日名额已满：直接排到明天窗口内
      const tomorrowStart = Date.parse(
        `${chinaDateKeyOffset(1)}T${store.window_start || "09:00"}:00+08:00`,
      );
      store.next_chat_at = computeQzoneRunAfter(store, tomorrowStart, {
        jitter: true,
      });
    } else {
      store.next_chat_at = autoChatNextAt(store);
    }
    writeAutoChatStore(config, store);
    jsonResponse(response, 200, {
      ok: true,
      message: "下次主动联系时间已刷新",
      ...autoChatSnapshot(config, store),
    });
    return;
  }
  jsonResponse(response, 404, { error: "Not found" });
}

// ===== 一键群发（好友 / 群） =====
let groupListCache = { at: 0, list: [] };

async function fetchGroupList(config, force = false) {
  if (
    !force &&
    groupListCache.list.length &&
    Date.now() - groupListCache.at < 5 * 60 * 1000
  ) {
    return groupListCache.list;
  }
  const data = await oneBotCall(config, "get_group_list", {});
  const list = (Array.isArray(data) ? data : [])
    .map((item) => ({
      group_id: String(item?.group_id || "").replace(/\D/g, ""),
      group_name: String(item?.group_name || "").slice(0, 40),
    }))
    .filter((item) => item.group_id);
  groupListCache = { at: Date.now(), list };
  return list;
}

async function handleBroadcast(config, request, url, response) {
  if (!requireActionHeader(request, response)) return;
  const body = await readJsonBody(request);
  if (request.method === "POST" && url.pathname === "/api/broadcast") {
    const target = String(body.target || "").trim();
    const message = String(body.message || "").trim().slice(0, 2000);
    const intervalSeconds = Math.min(
      60,
      Math.max(0.2, Number(body.interval_seconds) || 1.5),
    );
    if (!message) throw new Error("请填写要发送的内容");
    if (!["friends", "groups"].includes(target)) throw new Error("目标类型无效");

    const list =
      target === "friends"
        ? await fetchFriendList(config)
        : await fetchGroupList(config, true);
    if (!list.length) {
      throw new Error(target === "friends" ? "当前没有好友" : "机器人当前不在任何群");
    }

    let success = 0;
    let failed = 0;
    const errors = [];
    for (const item of list) {
      try {
        if (target === "friends") {
          await oneBotCall(config, "send_private_msg", {
            user_id: Number(item.uin),
            message,
          });
        } else {
          await oneBotCall(config, "send_group_msg", {
            group_id: Number(item.group_id),
            message,
          });
        }
        success += 1;
      } catch (error) {
        failed += 1;
        if (errors.length < 5) {
          errors.push(`${item.uin || item.group_id}: ${error.message}`);
        }
      }
      // 逐条间隔，降低风控，间隔可自定义
      await new Promise((resolve) =>
        setTimeout(resolve, intervalSeconds * 1000),
      );
    }
    const label = target === "friends" ? "好友" : "群";
    jsonResponse(response, 200, {
      ok: true,
      message: `已发送 ${success} 个${label}${failed ? `，失败 ${failed} 个` : ""}`,
      total: list.length,
      success,
      failed,
      errors,
    });
    return;
  }
  jsonResponse(response, 404, { error: "Not found" });
}

// ===== 群入群自动通过 =====
function groupApprovePath(config) {
  return path.join(
    config.server?.remote_root || "/opt/qqai",
    "astrbot/data/qqai_control/group_approve.json",
  );
}

function normalizeGroupApprove(value) {
  const v = value && typeof value === "object" ? value : {};
  const groups = Array.isArray(v.groups)
    ? Array.from(
        new Set(
          v.groups
            .map((item) => String(item).replace(/\D/g, ""))
            .filter(Boolean),
        ),
      ).slice(0, 200)
    : [];
  return {
    enabled: v.enabled === true,
    groups,
    delay_seconds: Math.min(
      86400,
      Math.max(0, Math.floor(Number(v.delay_seconds) || 0)),
    ),
  };
}

function readGroupApprove(config) {
  try {
    return normalizeGroupApprove(
      JSON.parse(fs.readFileSync(groupApprovePath(config), "utf8")),
    );
  } catch {
    return normalizeGroupApprove(null);
  }
}

function writeGroupApprove(config, store) {
  const filePath = groupApprovePath(config);
  const normalized = normalizeGroupApprove(store);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(`${filePath}.tmp`, `${JSON.stringify(normalized, null, 2)}\n`, {
    mode: 0o600,
  });
  fs.renameSync(`${filePath}.tmp`, filePath);
  return normalized;
}

// 记录每个加群申请「第一次被看到」的时间，延迟通过必须以它为准，
// 否则每轮轮询都重新计时，延迟永远等不到头。
function groupApproveSeenPath(config) {
  return path.join(
    config.server?.remote_root || "/opt/qqai",
    "astrbot/data/qqai_control/group_approve_seen.json",
  );
}

function approveRequestKey(item) {
  return `${item.group_id}:${item.request_id || item.flag}`;
}

function readApproveSeen(config) {
  try {
    const value = JSON.parse(
      fs.readFileSync(groupApproveSeenPath(config), "utf8"),
    );
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

function writeApproveSeen(config, seen) {
  const filePath = groupApproveSeenPath(config);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(`${filePath}.tmp`, `${JSON.stringify(seen, null, 2)}\n`, {
    mode: 0o600,
  });
  fs.renameSync(`${filePath}.tmp`, filePath);
}

async function oneBotCall(config, action, payload = {}) {
  const credentials = await readSecrets(config);
  const token = credentials.ONEBOT_TOKEN;
  if (!token) throw new Error("secrets.env 中缺少 ONEBOT_TOKEN");
  const response = await fetch(`http://127.0.0.1:3000/${action}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.status !== "ok") {
    throw new Error(data.wording || `${action} 调用失败`);
  }
  return data.data;
}

let adminGroupCache = { at: 0, list: [] };

let allGroupCache = { at: 0, list: [] };

/* 群名持久化：get_group_list 给的是协议端缓存名，群改名后长期不变。
   这里把每次 get_group_info 拿到的最新名字落盘，之后即使列表缓存过期也不会退回旧名。 */
const GROUP_NAMES_PATH = path.join(APP_DIR, "group-names.json");

function readGroupNames() {
  try {
    const raw = JSON.parse(fs.readFileSync(GROUP_NAMES_PATH, "utf8"));
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

function saveGroupName(groupId, name, count) {
  if (!groupId || !name) return;
  try {
    const all = readGroupNames();
    all[groupId] = { name: String(name).slice(0, 40), count: Number(count) || 0, at: Date.now() };
    fs.writeFileSync(GROUP_NAMES_PATH, JSON.stringify(all, null, 2), "utf8");
  } catch {}
}

/* 全量群列表（不限机器人身份），供「群自动说话」勾选。
   force 时逐群调 get_group_info?no_cache=1，群改名立刻可见。 */
async function fetchAllGroups(config, force = false) {
  if (!force && allGroupCache.list.length && Date.now() - allGroupCache.at < 10 * 60 * 1000) {
    return allGroupCache.list;
  }
  const groups = await oneBotCall(config, "get_group_list", {});
  const list = [];
  for (const group of Array.isArray(groups) ? groups : []) {
    const groupId = String(group?.group_id || "");
    if (!groupId) continue;
    let name = String(group?.group_name || "").slice(0, 40);
    let count = Number(group?.member_count || 0);
    const remembered = readGroupNames()[groupId];
    if (remembered && remembered.name) {
      name = String(remembered.name).slice(0, 40);
      if (Number(remembered.count)) count = Number(remembered.count);
    }
    if (force) {
      try {
        const fresh = await oneBotCall(config, "get_group_info", {
          group_id: Number(groupId),
          no_cache: true,
        });
        if (fresh && fresh.group_name) {
          name = String(fresh.group_name).slice(0, 40);
          if (Number(fresh.member_count)) count = Number(fresh.member_count);
          saveGroupName(groupId, name, count);
        }
      } catch {}
    }
    list.push({ group_id: groupId, group_name: name, member_count: count });
  }
  allGroupCache = { at: Date.now(), list };
  return list;
}

async function fetchAdminGroups(config, force = false) {
  if (
    !force &&
    adminGroupCache.list.length &&
    Date.now() - adminGroupCache.at < 10 * 60 * 1000
  ) {
    return adminGroupCache.list;
  }
  const info = await oneBotCall(config, "get_login_info", {});
  const selfId = String(info?.user_id || "");
  if (!selfId) throw new Error("无法识别机器人 QQ 号");
  const groups = await oneBotCall(config, "get_group_list", {});
  const list = [];
  for (const group of Array.isArray(groups) ? groups : []) {
    const groupId = String(group?.group_id || "");
    if (!groupId) continue;
    let groupName = String(group?.group_name || "").slice(0, 40);
    let memberCount = Number(group?.member_count || 0);
    const remembered = readGroupNames()[groupId];
    if (remembered && remembered.name) {
      groupName = String(remembered.name).slice(0, 40);
      if (Number(remembered.count)) memberCount = Number(remembered.count);
    }
    if (force) {
      // get_group_list 的群名是协议端缓存，改名后不会变；强制时单独问一次
      try {
        const fresh = await oneBotCall(config, "get_group_info", {
          group_id: Number(groupId),
          no_cache: true,
        });
        if (fresh && fresh.group_name) {
          groupName = String(fresh.group_name).slice(0, 40);
          if (Number(fresh.member_count)) memberCount = Number(fresh.member_count);
          saveGroupName(groupId, groupName, memberCount);
        }
      } catch {}
    }
    try {
      const member = await oneBotCall(config, "get_group_member_info", {
        group_id: Number(groupId),
        user_id: Number(selfId),
      });
      const role = String(member?.role || "");
      if (role === "admin" || role === "owner") {
        list.push({
          group_id: groupId,
          group_name: groupName,
          role,
          member_count: memberCount,
        });
      }
    } catch {}
  }
  adminGroupCache = { at: Date.now(), list };
  return list;
}

async function fetchPendingGroupRequests(config) {
  const data = await oneBotCall(config, "get_group_system_msg", {});
  const list = Array.isArray(data) ? data : [];
  return list
    .filter((item) => item && item.checked !== true && item.flag)
    .map((item) => {
      const flag = String(item.flag || "");
      // flag 格式: slreq:1:seq:group:eventType:filtered；eventType 2/22 为邀请入群，其余按主动申请处理
      const parts = flag.split(":");
      const eventType = parts.length >= 6 ? parts[4] : "";
      const requestType = eventType === "2" || eventType === "22" ? "invite" : "add";
      return {
        group_id: String(item.group_id || ""),
        group_name: String(item.group_name || ""),
        flag,
        message: String(item.message || "").slice(0, 120),
        request_id: String(item.request_id || ""),
        request_type: requestType,
      };
    });
}

async function approveGroupRequests(config, settings) {
  const pending = await fetchPendingGroupRequests(config);
  const allowed = new Set(settings.groups || []);
  const targets = pending.filter((item) => allowed.has(item.group_id));
  let approved = 0;
  const failed = [];
  for (const item of targets) {
    try {
      await oneBotCall(config, "set_group_add_request", {
        flag: item.flag,
        sub_type: item.request_type || "add",
        approve: true,
      });
      approved += 1;
    } catch (error) {
      failed.push(`${item.group_id}: ${error.message}`);
    }
  }
  return {
    approved,
    failed,
    skipped: pending.length - targets.length,
    pending_total: pending.length,
  };
}

async function runGroupApproveTick(config) {
  if (groupApproveRunning) return;
  groupApproveRunning = true;
  try {
    const settings = readGroupApprove(config);
    if (!settings.enabled || !settings.groups.length) return;
    const pending = await fetchPendingGroupRequests(config);
    const delayMs = Math.max(0, Number(settings.delay_seconds) || 0) * 1000;
    const previous = readApproveSeen(config);
    const allowed = new Set(settings.groups.map(String));
    const alive = {};
    const now = Date.now();
    for (const item of pending) {
      if (!allowed.has(item.group_id)) continue;
      const key = approveRequestKey(item);
      const firstSeen = Number(previous[key]) > 0 ? Number(previous[key]) : now;
      alive[key] = firstSeen;
      const waited = now - firstSeen;
      if (waited < delayMs) continue;
      try {
        await oneBotCall(config, "set_group_add_request", {
          flag: item.flag,
          sub_type: item.request_type || "add",
          approve: true,
        });
        console.log(
          `[group-approve] approved group=${item.group_id} request=${item.request_id} waited=${Math.round(
            waited / 1000,
          )}s`,
        );
      } catch (error) {
        console.warn(
          `[group-approve] failed group=${item.group_id}: ${error.message}`,
        );
      }
    }
    // 只保留仍在待审核里的记录，已处理/已过期的自动清掉
    if (delayMs > 0 || Object.keys(previous).length) {
      writeApproveSeen(config, alive);
    }
  } catch (error) {
    // 协议端临时不可用时静默，下一轮再试
  } finally {
    groupApproveRunning = false;
  }
}

// ===== 协议端掉线守护：检测 SnowLuma 在线状态，长时间离线自动重启 =====
let protocolGuardTimer = null;
let protocolOfflineStreak = 0;
let protocolOfflineSince = 0;
let protocolRestarted = false;
let protocolLastRestartAt = 0;

async function readMasterUin(config) {
  try {
    const root = config.server?.remote_root || "/opt/qqai";
    const raw = fs
      .readFileSync(`${root}/astrbot/data/cmd_config.json`, "utf8")
      .replace(/^\uFEFF/, "");
    const cfg = JSON.parse(raw);
    const admins = Array.isArray(cfg.admins_id) ? cfg.admins_id : [];
    return String(admins[0] || "").replace(/\D/g, "");
  } catch {
    return "";
  }
}

async function runProtocolGuard(config) {
  let online = false;
  try {
    // oneBotCall 已解包 data 层，这里直接拿 user_id，勿再判 status/data
    const info = await oneBotCall(config, "get_login_info", {});
    online = !!info && !!(info.user_id || info.uin);
  } catch (error) {
    online = false;
  }

  if (online) {
    if (protocolOfflineStreak >= 3) {
      const mins = Math.max(
        1,
        Math.round((Date.now() - protocolOfflineSince) / 60000),
      );
      console.log(
        `[protocol-guard] recovered after ~${mins}min (restarted=${protocolRestarted})`,
      );
      const master = await readMasterUin(config);
      if (master) {
        try {
          await oneBotCall(config, "send_private_msg", {
            user_id: Number(master),
            message: `【QQAI · 掉线恢复】协议端已恢复在线，离线约 ${mins} 分钟${
              protocolRestarted ? "（期间已自动重启协议端）" : ""
            }。`,
          });
        } catch {}
      }
    } else {
      protocolOfflineStreak = 0;
      protocolOfflineSince = 0;
    }
    protocolOfflineStreak = 0;
    protocolOfflineSince = 0;
    protocolRestarted = false;
    return;
  }

  protocolOfflineStreak += 1;
  if (!protocolOfflineSince) protocolOfflineSince = Date.now();
  if (protocolOfflineStreak <= 3 || protocolOfflineStreak % 30 === 0) {
    console.warn(
      `[protocol-guard] protocol offline (${protocolOfflineStreak})`,
    );
  }
  // 真掉线时才重启；30 分钟冷却，避免反复重启把 QQ 弄成频繁重登
  if (
    protocolOfflineStreak >= 3 &&
    Date.now() - protocolLastRestartAt > 30 * 60 * 1000
  ) {
    protocolRestarted = true;
    protocolLastRestartAt = Date.now();
    console.warn("[protocol-guard] restarting snowluma ...");
    const res = await runProcess("docker", ["restart", "snowluma"], {
      timeoutMs: 180000,
    });
    console.log(`[protocol-guard] restart done code=${res.code}`);
    protocolOfflineStreak = 0;
  }
}

function startProtocolGuard(config) {
  if (config.runtime_mode !== "server") return;
  clearInterval(protocolGuardTimer);
  protocolGuardTimer = setInterval(() => {
    runProtocolGuard(config).catch(() => {});
  }, 120000);
  console.log("[protocol-guard] watchdog started (every 120s)");
}

function startGroupApproveScheduler(config) {
  if (config.runtime_mode !== "server") return;
  clearTimeout(groupApproveTimer);
  const loop = async () => {
    try {
      await runGroupApproveTick(config);
    } catch {}
    try {
      await runFriendApproveTick(config);
    } catch {}
    // 设了延迟时把检查间隔压到延迟本身（下限 5 秒），否则延迟精度会被 20 秒轮询吃掉
    let wait = 20000;
    try {
      const candidates = [];
      const groupSettings = readGroupApprove(config);
      const groupDelay = Math.max(0, Number(groupSettings.delay_seconds) || 0) * 1000;
      if (groupSettings.enabled && groupDelay > 0) candidates.push(groupDelay);
      const friendSettings = readFriendApprove(config);
      const friendDelay = Math.max(0, Number(friendSettings.delay_seconds) || 0) * 1000;
      if (friendSettings.enabled && friendDelay > 0) candidates.push(friendDelay);
      if (candidates.length) {
        wait = Math.min(20000, Math.max(5000, Math.min(...candidates)));
      }
    } catch {}
    groupApproveTimer = setTimeout(loop, wait);
  };
  groupApproveTimer = setTimeout(loop, 15000);
}

async function handleGroupApprove(config, request, url, response) {
  if (request.method === "GET" && url.pathname === "/api/group-approve") {
    const settings = readGroupApprove(config);
    const force = url.searchParams.get("force") === "1";
    let groups = [];
    let error = "";
    try {
      groups = await fetchAdminGroups(config, force);
    } catch (err) {
      error = err.message;
    }
    let allGroups = [];
    try {
      allGroups = await fetchAllGroups(config, force);
    } catch {}
    let pending = [];
    try {
      pending = await fetchPendingGroupRequests(config);
    } catch {}
    const pendingByGroup = {};
    for (const item of pending) {
      pendingByGroup[item.group_id] = (pendingByGroup[item.group_id] || 0) + 1;
    }
    const seen = readApproveSeen(config);
    const now = Date.now();
    const delayMs = Math.max(0, Number(settings.delay_seconds) || 0) * 1000;
    const selected = new Set(settings.groups || []);
    const requests = pending.map((item) => {
      const firstSeen = Number(seen[approveRequestKey(item)]) || 0;
      return {
        group_id: item.group_id,
        group_name: item.group_name,
        request_id: item.request_id,
        allowed: selected.has(item.group_id),
        remaining_seconds:
          delayMs > 0 && firstSeen
            ? Math.max(0, Math.ceil((firstSeen + delayMs - now) / 1000))
            : 0,
      };
    });
    jsonResponse(response, 200, {
      ok: true,
      settings,
      groups,
      all_groups: allGroups,
      groups_at: allGroupCache.at || 0,
      error,
      pending: {
        total: pending.length,
        by_group: pendingByGroup,
        requests,
      },
    });
    return;
  }

  if (!requireActionHeader(request, response)) return;
  const body = await readJsonBody(request);

  if (request.method === "POST" && url.pathname === "/api/group-approve/approve-all") {
    const settings = readGroupApprove(config);
    if (!settings.groups.length) {
      throw new Error("还没有勾选任何群");
    }
    const result = await approveGroupRequests(config, settings);
    const parts = [`已通过 ${result.approved} 个申请`];
    if (result.skipped) parts.push(`跳过 ${result.skipped} 个未勾选群`);
    if (result.failed.length) parts.push(`失败 ${result.failed.length} 个`);
    jsonResponse(response, 200, {
      ok: true,
      message: parts.join("，"),
      result,
    });
    return;
  }

  if (request.method === "PUT" && url.pathname === "/api/group-approve/settings") {
    const saved = writeGroupApprove(config, body.settings || {});
    let groups = [];
    let error = "";
    try {
      groups = await fetchAdminGroups(config);
    } catch (err) {
      error = err.message;
    }
    const delayLabel = saved.delay_seconds
      ? `，延迟 ${saved.delay_seconds} 秒通过`
      : "，立即通过";
    jsonResponse(response, 200, {
      ok: true,
      message: (saved.enabled ? "入群自动通过已开启" : "入群自动通过已关闭") + delayLabel,
      settings: saved,
      groups,
      error,
    });
    return;
  }

  jsonResponse(response, 404, { error: "Not found" });
}

// ===== 群管理员操作权限 =====
// 机器人已在若干群里是管理员，但插件默认不开放管理动作。这里给一个总开关：
// 开了以后，只有 AstrBot 管理员名单里的 QQ 能命令它禁言/踢人/撤回等。
function groupAdminPath(config) {
  return path.join(
    config.server?.remote_root || "/opt/qqai",
    "astrbot/data/qqai_control/group_admin.json",
  );
}

const GROUP_ADMIN_ACTIONS = ["mute", "kick", "recall", "card", "whole_ban", "admin"];

function normalizeGroupAdmin(value) {
  const v = value && typeof value === "object" ? value : {};
  const raw = v.actions && typeof v.actions === "object" ? v.actions : {};
  const actions = {};
  for (const key of GROUP_ADMIN_ACTIONS) actions[key] = raw[key] !== false;
  return {
    enabled: v.enabled !== false,
    actions,
    updated_at: typeof v.updated_at === "string" ? v.updated_at : "",
  };
}

function readGroupAdmin(config) {
  try {
    return normalizeGroupAdmin(
      JSON.parse(fs.readFileSync(groupAdminPath(config), "utf8")),
    );
  } catch {
    return normalizeGroupAdmin(null);
  }
}

function writeGroupAdmin(config, store) {
  const filePath = groupAdminPath(config);
  const normalized = normalizeGroupAdmin(store);
  normalized.updated_at = new Date().toISOString();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(`${filePath}.tmp`, `${JSON.stringify(normalized, null, 2)}\n`, {
    mode: 0o600,
  });
  fs.renameSync(`${filePath}.tmp`, filePath);
  return normalized;
}

async function handleGroupAdmin(config, request, url, response) {
  if (request.method === "GET" && url.pathname === "/api/group-admin") {
    jsonResponse(response, 200, { ok: true, settings: readGroupAdmin(config) });
    return;
  }
  if (!requireActionHeader(request, response)) return;
  const body = await readJsonBody(request);
  if (request.method === "PUT" && url.pathname === "/api/group-admin/settings") {
    const saved = writeGroupAdmin(config, body.settings || {});
    jsonResponse(response, 200, {
      ok: true,
      message: saved.enabled ? "群管理员权限已开启" : "群管理员权限已关闭",
      settings: saved,
    });
    return;
  }
  jsonResponse(response, 404, { error: "Not found" });
}

// ===== 好友申请自动通过 =====
function friendApprovePath(config) {
  return path.join(
    config.server?.remote_root || "/opt/qqai",
    "astrbot/data/qqai_control/friend_approve.json",
  );
}

function normalizeFriendApprove(value) {
  const v = value && typeof value === "object" ? value : {};
  return {
    enabled: v.enabled === true,
    delay_seconds: Math.min(
      86400,
      Math.max(0, Math.floor(Number(v.delay_seconds) || 0)),
    ),
  };
}

function readFriendApprove(config) {
  try {
    return normalizeFriendApprove(
      JSON.parse(fs.readFileSync(friendApprovePath(config), "utf8")),
    );
  } catch {
    return normalizeFriendApprove(null);
  }
}

function writeFriendApprove(config, store) {
  const filePath = friendApprovePath(config);
  const normalized = normalizeFriendApprove(store);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(
    `${filePath}.tmp`,
    `${JSON.stringify(normalized, null, 2)}\n`,
    { mode: 0o600 },
  );
  fs.renameSync(`${filePath}.tmp`, filePath);
  return normalized;
}

function friendApproveStatusPath(config) {
  return path.join(
    config.server?.remote_root || "/opt/qqai",
    "astrbot/data/qqai_control/friend_approve_status.json",
  );
}

function readFriendApproveStatus(config) {
  try {
    const value = JSON.parse(
      fs.readFileSync(friendApproveStatusPath(config), "utf8"),
    );
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

function friendApproveSeenPath(config) {
  return path.join(
    config.server?.remote_root || "/opt/qqai",
    "astrbot/data/qqai_control/friend_approve_seen.json",
  );
}

function readFriendApproveSeen(config) {
  try {
    const value = JSON.parse(
      fs.readFileSync(friendApproveSeenPath(config), "utf8"),
    );
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

function writeFriendApproveSeen(config, seen) {
  const filePath = friendApproveSeenPath(config);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(`${filePath}.tmp`, `${JSON.stringify(seen, null, 2)}\n`, {
    mode: 0o600,
  });
  fs.renameSync(`${filePath}.tmp`, filePath);
}

async function fetchPendingFriendRequests(config) {
  const data = await oneBotCall(config, "get_doubt_friends_add_request", {
    count: 50,
  });
  const list = Array.isArray(data) ? data : [];
  return list
    .map((item) => ({
      uid: String(item?.uid || ""),
      user_id: String(item?.user_id || ""),
      nick: String(item?.nick || "").slice(0, 40),
      source: String(item?.source || "").slice(0, 40),
      message: String(item?.msg || "").slice(0, 120),
      group_code: String(item?.group_code || ""),
      request_time: Number(item?.reqTime || 0),
    }))
    .filter((item) => item.uid);
}

async function approveFriendRequests(config) {
  const pending = await fetchPendingFriendRequests(config);
  let approved = 0;
  const failed = [];
  for (const item of pending) {
    try {
      await oneBotCall(config, "set_doubt_friends_add_request", {
        flag: item.uid,
        approve: true,
      });
      approved += 1;
    } catch (error) {
      failed.push(`${item.user_id}: ${error.message}`);
    }
  }
  return { approved, failed, pending_total: pending.length };
}

async function runFriendApproveTick(config) {
  if (friendApproveRunning) return;
  friendApproveRunning = true;
  try {
    const settings = readFriendApprove(config);
    if (!settings.enabled) return;
    const pending = await fetchPendingFriendRequests(config);
    const delayMs = Math.max(0, Number(settings.delay_seconds) || 0) * 1000;
    const previous = readFriendApproveSeen(config);
    const alive = {};
    const now = Date.now();
    for (const item of pending) {
      const key = item.uid;
      const firstSeen = Number(previous[key]) > 0 ? Number(previous[key]) : now;
      alive[key] = firstSeen;
      const waited = now - firstSeen;
      if (waited < delayMs) continue;
      try {
        await oneBotCall(config, "set_doubt_friends_add_request", {
          flag: item.uid,
          approve: true,
        });
        console.log(
          `[friend-approve] approved user=${item.user_id} nick=${item.nick} waited=${Math.round(
            waited / 1000,
          )}s`,
        );
      } catch (error) {
        console.warn(
          `[friend-approve] failed user=${item.user_id}: ${error.message}`,
        );
      }
    }
    if (delayMs > 0 || Object.keys(previous).length) {
      writeFriendApproveSeen(config, alive);
    }
  } catch (error) {
    // 协议端临时不可用时静默，下一轮再试
  } finally {
    friendApproveRunning = false;
  }
}

async function handleFriendApprove(config, request, url, response) {
  if (request.method === "GET" && url.pathname === "/api/friend-approve") {
    const settings = readFriendApprove(config);
    let pending = [];
    let error = "";
    try {
      pending = await fetchPendingFriendRequests(config);
    } catch (err) {
      error = err.message;
    }
    const seen = readFriendApproveSeen(config);
    const now = Date.now();
    const delayMs = Math.max(0, Number(settings.delay_seconds) || 0) * 1000;
    const requests = pending.map((item) => {
      const firstSeen = Number(seen[item.uid]) || 0;
      return {
        user_id: item.user_id,
        nick: item.nick,
        source: item.source,
        message: item.message,
        group_code: item.group_code,
        remaining_seconds:
          delayMs > 0 && firstSeen
            ? Math.max(0, Math.ceil((firstSeen + delayMs - now) / 1000))
            : 0,
      };
    });
    jsonResponse(response, 200, {
      ok: true,
      settings,
      error,
      last: readFriendApproveStatus(config),
      pending: { total: pending.length, requests },
    });
    return;
  }

  if (!requireActionHeader(request, response)) return;
  const body = await readJsonBody(request);

  if (
    request.method === "POST" &&
    url.pathname === "/api/friend-approve/approve-all"
  ) {
    const result = await approveFriendRequests(config);
    const parts = [`已通过 ${result.approved} 个好友申请`];
    if (result.failed.length) parts.push(`失败 ${result.failed.length} 个`);
    jsonResponse(response, 200, {
      ok: true,
      message: parts.join("，"),
      result,
    });
    return;
  }

  if (
    request.method === "PUT" &&
    url.pathname === "/api/friend-approve/settings"
  ) {
    const saved = writeFriendApprove(config, body.settings || {});
    const delayLabel = saved.delay_seconds
      ? `，延迟 ${saved.delay_seconds} 秒通过`
      : "，立即通过";
    jsonResponse(response, 200, {
      ok: true,
      message:
        (saved.enabled ? "好友自动通过已开启" : "好友自动通过已关闭") +
        delayLabel,
      settings: saved,
    });
    return;
  }

  jsonResponse(response, 404, { error: "Not found" });
}

async function writeOneBotBridge(config) {
  try {
    const credentials = await readSecrets(config);
    const filePath = path.join(
      config.server?.remote_root || "/opt/qqai",
      "astrbot/data/qqai_control/onebot.json",
    );
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(
      filePath,
      `${JSON.stringify(
        { base_url: "http://snowluma:3000", token: credentials.ONEBOT_TOKEN || "" },
        null,
        2,
      )}\n`,
      { mode: 0o600 },
    );
  } catch {}
}

function startLikeScheduler(config) {
  if (config.runtime_mode !== "server") return;
  clearInterval(likeSchedulerTimer);
  writeOneBotBridge(config).catch(() => {});
  setTimeout(() => runLikeTick(config), 12000);
  // 秒级间隔需要更密的检查频率
  likeSchedulerTimer = setInterval(() => runLikeTick(config), 15 * 1000);
}

function qzoneStats(store) {  const today = chinaDateKey();
  const published = store.posts.filter((item) => item.status === "published");
  const todayPublished = published.filter(
    (item) => item.published_at && chinaDateKey(new Date(item.published_at)) === today,
  );
  return {
    configured: qzoneConfigured(store.settings),
    pending_count: store.posts.filter((item) => item.status === "pending_review")
      .length,
    draft_count: store.posts.filter((item) => item.status === "draft").length,
    failed_count: store.posts.filter((item) => item.status === "failed").length,
    uncertain_count: store.posts.filter((item) => item.status === "uncertain")
      .length,
    published_count: published.length,
    today_published: todayPublished.length,
    last_published_at: published
      .map((item) => item.published_at)
      .filter(Boolean)
      .sort()
      .at(-1) || "",
  };
}

function qzoneRunBlockReason(store, nowMs = Date.now(), options = {}) {
  const stats = qzoneStats(store);
  if (stats.pending_count > 0 || stats.uncertain_count > 0) {
    return "还有待审核或待确认的说说，请先处理后再立即执行";
  }
  if (stats.today_published >= store.settings.daily_limit) {
    return `今天已达到发布上限 ${store.settings.daily_limit} 条`;
  }
  // 手动点「AI 生成并执行」时跳过最小间隔限制，其余场景照旧。
  if (options.skipInterval !== true) {
    const lastPublishedMs = Date.parse(stats.last_published_at || "");
    if (Number.isFinite(lastPublishedMs)) {
      const minimumMs = store.settings.min_interval_minutes * 60000;
      const elapsedMs = Math.max(0, nowMs - lastPublishedMs);
      if (elapsedMs < minimumMs) {
        const remainingMinutes = Math.ceil((minimumMs - elapsedMs) / 60000);
        return `距离上次发布不足最小间隔，至少还需等待 ${remainingMinutes} 分钟`;
      }
    }
  }
  return "";
}

async function loadQzoneOptions(config) {
  const [providerResult, personaResult, configResult, memoryResult] =
    await Promise.allSettled([
      astrbotRequest(config, "/api/v1/providers"),
      astrbotRequest(config, "/api/v1/personas"),
      astrbotRequest(config, "/api/config/get?conf_id=default"),
      readMemoryStore(config),
    ]);

  const providers =
    providerResult.status === "fulfilled"
      ? (providerResult.value?.providers || [])
          .filter(
            (provider) =>
              !provider.provider_type ||
              provider.provider_type === "chat_completion",
          )
          .map((provider) => ({
            id: String(provider.id || ""),
            model: String(provider.model || ""),
            provider: String(provider.provider || ""),
            type: String(provider.type || ""),
            enabled: provider.enable !== false,
          }))
          .filter((provider) => provider.id)
      : [];

  const personas =
    personaResult.status === "fulfilled" && Array.isArray(personaResult.value)
      ? personaResult.value.map((persona) => ({
          id: String(persona.persona_id || ""),
          updated_at: persona.updated_at || "",
        }))
      : [];
  const activePersonaId =
    configResult.status === "fulfilled"
      ? personaDefaultId(extractAstrbotConfig(configResult.value), personas.map((item) => ({ persona_id: item.id })))
      : "";
  const memories =
    memoryResult.status === "fulfilled"
      ? memoryResult.value.memories.map((memory) => ({
          id: memory.id,
          title: memory.title,
          enabled: memory.enabled !== false,
          source: isTemporaryMemory(memory) ? memory.source : "manual",
        }))
      : [];
  return { providers, personas, active_persona_id: activePersonaId, memories };
}

async function qzoneSnapshot(config, store) {
  const options = await loadQzoneOptions(config);
  return {
    ok: true,
    settings: sanitizeQzoneSettings(store.settings),
    stats: qzoneStats(store),
    posts: store.posts.slice(0, 80).map((post) => ({
      ...post,
      images: qzonePostImages(post),
    })),
    events: store.events.slice(0, 80),
    options,
  };
}

function qzoneRiskFlags(content) {
  const text = String(content || "");
  const flags = [];
  const hardChecks = [
    [/(?:api[\s_-]*key|access[\s_-]*token|secret|password|密码|密钥)\s*[:：=]/i, "疑似密钥或密码"],
    [/\b(?:\d{1,3}\.){3}\d{1,3}\b/, "包含 IP 地址"],
    [/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i, "包含邮箱地址"],
    [/(?:QQ|微信|手机号|手机|电话)\s*[:：]?\s*\d{5,}/i, "包含联系方式"],
  ];
  for (const [pattern, label] of hardChecks) {
    if (pattern.test(text)) flags.push(`阻止:${label}`);
  }
  const reviewMarkers = [
    "你",
    "您",
    "我们",
    "一起",
    "朋友",
    "同学",
    "同事",
    "家人",
    "男朋友",
    "女朋友",
    "对象",
    "老公",
    "老婆",
  ];
  if (reviewMarkers.some((marker) => text.includes(marker))) {
    flags.push("审核:涉及他人或关系");
  }
  return flags;
}

function qzoneNormalizedText(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

function qzoneSimilarity(left, right) {
  const a = qzoneNormalizedText(left);
  const b = qzoneNormalizedText(right);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const grams = (value) => {
    const result = new Set();
    for (let index = 0; index < Math.max(1, value.length - 1); index += 1) {
      result.add(value.slice(index, index + 2));
    }
    return result;
  };
  const setA = grams(a);
  const setB = grams(b);
  let overlap = 0;
  for (const item of setA) if (setB.has(item)) overlap += 1;
  return (2 * overlap) / Math.max(1, setA.size + setB.size);
}

function parseQzoneModelJson(text) {
  const raw = String(text || "").trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  const body = fenced ? fenced[1].trim() : raw;
  try {
    return JSON.parse(body);
  } catch {
    const start = body.indexOf("{");
    const end = body.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(body.slice(start, end + 1));
    }
    throw new Error("模型没有返回有效的 JSON");
  }
}

async function callQzoneModel(config, providerId, messages, timeoutSeconds = 120) {
  const result = await astrbotRequest(
    config,
    `/api/v1/providers/by-id?provider_id=${encodeURIComponent(providerId)}&merged=true`,
  );
  const provider = result?.provider || result;
  if (!provider || typeof provider !== "object") {
    throw new Error("模型接入不存在");
  }
  if (provider.enable === false) throw new Error("所选模型接入已停用");
  const apiBase = String(provider.api_base || "").replace(/\/+$/, "");
  const model = String(provider.model || "").trim();
  const key = Array.isArray(provider.key)
    ? String(provider.key[0] || "")
    : String(provider.key || "");
  if (!apiBase || !model) throw new Error("模型接入缺少 API Base 或模型名称");
  const endpoint = /\/chat\/completions$/i.test(apiBase)
    ? apiBase
    : `${apiBase}/chat/completions`;
  const headers = {
    "Content-Type": "application/json",
    ...(provider.custom_headers && typeof provider.custom_headers === "object"
      ? provider.custom_headers
      : {}),
  };
  if (key) headers.Authorization = `Bearer ${key}`;
  const response = await fetch(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model,
      messages,
      temperature: 0.85,
      max_tokens: 700,
    }),
    signal: AbortSignal.timeout(
      Math.max(20, Math.min(300, Number(timeoutSeconds) || 120)) * 1000,
    ),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      data.error?.message || data.message || `模型请求失败 (HTTP ${response.status})`,
    );
  }
  const content = data.choices?.[0]?.message?.content ?? data.output_text ?? "";
  if (Array.isArray(content)) {
    return content
      .map((item) => (typeof item === "string" ? item : item?.text || ""))
      .join("");
  }
  if (typeof content !== "string" || !content.trim()) {
    throw new Error("模型没有返回内容");
  }
  return content;
}

function qzoneGenerationPrompt(
  settings,
  persona,
  memories,
  recentPosts,
  temporaryPrompt = "",
) {
  const memoryText = memories.length
    ? memories
        .map((memory) => {
          const prefix = isTemporaryMemory(memory) ? "[临时记忆] " : "";
          return `- ${prefix}${memory.title}: ${String(memory.content || "").slice(0, 1200)}`;
        })
        .join("\n")
    : "无";
  const recentText = recentPosts.length
    ? recentPosts
        .slice(0, 20)
        .map((item, index) => `${index + 1}. ${String(item.content || "").slice(0, 500)}`)
        .join("\n")
    : "无";
  const temporaryDirection = temporaryPrompt
    ? [
        `本次用户临时创作方向：\n${temporaryPrompt}`,
        "请以此方向为核心自然展开，并加入你自己的观察与表达。不要照抄提示词，不要编造提示词未说明的具体现实经历。临时方向不能覆盖安全限制、人格设定、空间风格和正文长度要求。",
        "只要该方向可以安全、自然地写成空间说说，should_post 必须为 true。",
      ].join("\n")
    : "本次没有临时创作方向，请根据人格、记忆、近期内容和当前情境自主判断是否发布。";
  return [
    {
      role: "system",
      content:
        "你是 QQAI 的 QQ 空间自主发布模块。你要判断此刻是否值得发一条公开说说，并在值得时生成最终正文。只输出 JSON，不要输出 Markdown。不得泄露聊天隐私、账号、密钥、服务器信息或他人信息。宁可跳过，也不要为了发布而编造现实经历。",
    },
    {
      role: "user",
      content: [
        `当前时间：${shanghaiNowText()}`,
        `人格名称：${persona?.persona_id || "未指定"}`,
        `人格设定：\n${String(persona?.system_prompt || "保持自然、克制、真诚").slice(0, 12000)}`,
        `允许用于空间发布的记忆：\n${memoryText}`,
        `最近已发布或待发布的内容：\n${recentText}`,
        "时间规则：上面「当前时间」是唯一可信的时间，正文里禁止出现与它不符的钟点，也不要描写天色、太阳位置或天气。",
        temporaryDirection,
        `空间专用要求：\n${settings.style_prompt || "内容简短自然，像真实的人发空间，不写营销文案，不主动提 AI。"}`,
        `正文长度：40 到 ${settings.max_chars} 个字符。`,
        temporaryPrompt
          ? "临时方向可安全执行时，不要以“今天没有值得发布的内容”为由跳过。"
          : "如果今天没有值得公开发布的内容，should_post 必须为 false。",
        '返回格式：{"should_post":true,"topic":"主题","content":"正文","reason":"内部理由","risk_flags":[]}',
      ].join("\n\n"),
    },
  ];
}

async function generateQzoneDraft(config, options = {}) {
  const store = await readQzoneStore(config);
  const settings = store.settings;
  const temporaryPrompt = String(options.temporaryPrompt || "").trim().slice(0, 4000);
  const providerId = String(options.providerId || settings.provider_id || "").trim();
  if (!providerId) throw new Error("请先在 QQ 空间设置中选择生成模型");
  const optionsData = await loadQzoneOptions(config);
  const provider = optionsData.providers.find((item) => item.id === providerId);
  if (!provider) throw new Error("所选模型接入不存在或未启用");

  const requestedPersonaId =
    settings.persona_mode === "fixed" ? settings.persona_id : "";
  const personaId = requestedPersonaId || optionsData.active_persona_id;
  const personaList = await astrbotRequest(config, "/api/v1/personas");
  const persona = (personaList || []).find(
    (item) => item.persona_id === personaId,
  );
  const memoryStore = await readMemoryStore(config);
  const selectedMemoryIds = new Set(settings.memory_ids);
  const fixedMemories = memoryStore.memories.filter(
    (memory) =>
      memory.enabled !== false &&
      (selectedMemoryIds.size > 0
        ? selectedMemoryIds.has(memory.id)
        : !isTemporaryMemory(memory)),
  );
  const temporaryMemories = settings.use_temporary_memory
    ? memoryStore.memories
        .filter(
          (memory) => memory.enabled !== false && isTemporaryMemory(memory),
        )
        .sort((a, b) =>
          String(b.created_at || "").localeCompare(String(a.created_at || "")),
        )
        .slice(0, QZONE_TEMP_MEMORY_LIMIT)
    : [];
  const memories = [
    ...fixedMemories,
    ...temporaryMemories.filter(
      (item) => !fixedMemories.some((picked) => picked.id === item.id),
    ),
  ];
  const recentPosts = store.posts
    .filter((item) => item.content && item.status !== "rejected")
    .slice(0, 20);
  const modelText = await callQzoneModel(
    config,
    providerId,
    qzoneGenerationPrompt(
      settings,
      persona,
      memories,
      recentPosts,
      temporaryPrompt,
    ),
  );
  const generated = parseQzoneModelJson(modelText);
  const content = String(generated.content || "").trim().slice(0, settings.max_chars);
  const riskFlags = Array.isArray(generated.risk_flags)
    ? generated.risk_flags.map(String).slice(0, 20)
    : [];
  riskFlags.push(...qzoneRiskFlags(content));
  const duplicate = recentPosts.find(
    (item) => item.content && qzoneSimilarity(item.content, content) >= 0.72,
  );
  const now = new Date().toISOString();
  const post = {
    id: crypto.randomUUID(),
    source:
      options.source === "immediate"
        ? "immediate"
        : options.automatic
          ? "automatic"
          : "manual",
    status: "draft",
    content,
    topic: String(generated.topic || "").slice(0, 300),
    reason: String(generated.reason || "").slice(0, 1000),
    risk_flags: Array.from(new Set(riskFlags)),
    provider_id: providerId,
    persona_id: personaId || "",
    created_at: now,
    updated_at: now,
    published_at: "",
    attempts: 0,
    qzone_tid: "",
    error: "",
  };

  if (generated.should_post === false) {
    post.status = "skipped";
    post.reason = post.reason || "模型判断本次不发布";
  } else if (!content) {
    post.status = "skipped";
    post.error = "模型返回了空正文";
  } else if (duplicate) {
    post.status = "skipped";
    post.error = "与近期内容过于相似";
  } else if (!options.automatic) {
    post.status = "draft";
  } else if (
    settings.approval_mode === "review" ||
    post.risk_flags.some((flag) => flag.startsWith("阻止:") || flag.startsWith("审核:"))
  ) {
    post.status = "pending_review";
  }

  // 自动调度（含审核待确认）由这里预排下一次；「立即执行」的统一由 runQzoneNow 结算，
  // 避免同一次点击里反复随机、把下次发布时间越推越晚。
  if (options.automatic && options.source !== "immediate") {
    settings.next_run_at = computeNextQzoneRun(
      settings,
      Date.now() + settings.min_interval_minutes * 60000,
      post.status === "pending_review",
    );
  }
  store.posts.unshift(post);
  addQzoneEvent(
    store,
    post.status === "skipped"
      ? `自动生成跳过：${post.error || post.reason || "无合适内容"}`
      : `已生成空间草稿：${post.topic || post.id}`,
    post.status === "skipped" ? "warn" : "info",
  );
  await writeQzoneStore(config, store);

  if (options.automatic && post.status === "draft") {
    return publishQzonePost(config, post.id);
  }
  if (post.status === "pending_review") {
    await sendQzoneNotification(
      config,
      `【QQAI · QQ空间待审核】\n${post.content}\n\n请进入管理面板审核。`,
    ).catch(() => {});
  }
  return { post, skipped: post.status === "skipped" };
}

function qzoneGtk(pSkey) {
  let hash = 5381;
  for (const char of String(pSkey || "")) {
    hash += (hash << 5) + char.charCodeAt(0);
    hash &= 0x7fffffff;
  }
  return hash;
}

function parseQzonePublishResponse(text) {
  const raw = String(text || "").replace(/^\uFEFF/, "").trim();
  const wrapped = /^[^(]*\(([\s\S]*)\)\s*;?\s*$/.exec(raw);
  const body = wrapped ? wrapped[1] : raw;
  try {
    return JSON.parse(body);
  } catch {
    const start = body.indexOf("{");
    const end = body.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(body.slice(start, end + 1));
      } catch {}
    }
    return {};
  }
}

async function requestQzoneFeed(store, options = {}) {
  const uin = qzoneUin(store.settings);
  const pSkey = qzoneCookieValue(store.settings.cookie, "p_skey");
  const gTk = qzoneGtk(pSkey);
  const feedUrl =
    process.env.QZONE_FEED_URL ||
    "https://user.qzone.qq.com/proxy/domain/taotao.qq.com/cgi-bin/emotion_cgi_msglist_v6";
  const separator = feedUrl.includes("?") ? "&" : "?";
  const query = new URLSearchParams({
    uin,
    ftype: "0",
    sort: "0",
    pos: "0",
    num: "20",
    replynum: "0",
    g_tk: String(gTk),
    callback: options.callback || "",
    code_version: "1",
    format: options.format || "json",
    need_private_comment: "1",
  });
  const response = await fetch(`${feedUrl}${separator}${query}`, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36",
      Cookie: store.settings.cookie,
      Referer: `https://user.qzone.qq.com/${uin}`,
    },
    signal: AbortSignal.timeout(15000),
  });
  const text = await response.text();
  return {
    response,
    text,
    parsed: parseQzonePublishResponse(text),
  };
}

function qzoneResponseMessage(parsed, fallback = "") {
  return String(
    parsed?.message || parsed?.msg || parsed?.error || fallback || "",
  ).trim();
}

function qzoneSessionFailure(parsed, text, status = 200) {
  const code = Number(
    parsed?.code ?? parsed?.retcode ?? parsed?.ret ?? parsed?.errno,
  );
  const message = qzoneResponseMessage(parsed);
  const raw = String(text || "");
  const looksLikeHtml = /<html|<!doctype|<body/i.test(raw);
  if (Number.isFinite(code) && code === 0) {
    // code=0 即接口确认成功：响应可能是 HTML 包装（frameElement.callback 等），
    // 不能因包装文本里的关键词误判为登录失效。
    if (!status || status < 200 || status >= 400) {
      return `QQ空间接口请求失败 (HTTP ${status})`;
    }
    return "";
  }
  if (
    code === -3000 ||
    /请先登录空间|登录空间|请先登录|登录已失效|ptlogin/i.test(
      `${message}\n${raw}`,
    ) ||
    (looksLikeHtml && Object.keys(parsed || {}).length === 0)
  ) {
    return "QQ空间登录已失效，请重新获取 Cookie 后再试";
  }
  if (!status || status < 200 || status >= 400) {
    return `QQ空间接口请求失败 (HTTP ${status})`;
  }
  if (Number.isFinite(code) && code !== 0) {
    return `QQ空间接口返回错误：${message || `code=${code}`}`;
  }
  return "";
}

async function checkQzoneSession(store) {
  try {
    const { response, text, parsed } = await requestQzoneFeed(store, {
      format: "json",
    });
    const failure = qzoneSessionFailure(parsed, text, response.status);
    if (failure) {
      return { valid: false, message: failure };
    }
    const code = Number(
      parsed?.code ?? parsed?.retcode ?? parsed?.ret ?? parsed?.errno,
    );
    if (!Number.isFinite(code) || code === 0) {
      return {
        valid: true,
        message: "QQ空间登录有效，空间会话正常",
      };
    }
    return {
      valid: false,
      message: `QQ空间接口返回错误：${qzoneResponseMessage(parsed, `code=${code}`)}`,
    };
  } catch (error) {
    return {
      valid: false,
      message: `QQ空间登录检测失败：${error.message}`,
    };
  }
}

async function verifyQzonePublished(store, post) {
  const { response, text, parsed } = await requestQzoneFeed(store);
  if (!response.ok) {
    return { found: false, error: `空间列表核对失败 (HTTP ${response.status})` };
  }
  const sessionFailure = qzoneSessionFailure(parsed, text, response.status);
  if (sessionFailure) {
    return {
      found: false,
      error: sessionFailure,
      auth_error: true,
    };
  }
  const haystack = qzoneNormalizedText(`${text}\n${JSON.stringify(parsed)}`);
  const needle = qzoneNormalizedText(post.content);
  return {
    found: needle.length >= 8 && haystack.includes(needle),
    error: "",
  };
}

function markQzonePostPublished(store, post, publishedAt = new Date().toISOString()) {
  post.status = "published";
  post.published_at = post.published_at || publishedAt;
  post.updated_at = publishedAt;
  post.error = "";
  const stats = qzoneStats(store);
  const publishedMs = Date.parse(post.published_at);
  store.settings.next_run_at = computeNextQzoneRun(
    store.settings,
    (Number.isFinite(publishedMs) ? publishedMs : Date.now()) +
      store.settings.min_interval_minutes * 60000,
    stats.today_published >= store.settings.daily_limit,
  );
}

async function publishQzonePost(config, postId) {
  const store = await readQzoneStore(config);
  const post = store.posts.find((item) => item.id === postId);
  if (!post) throw new Error("空间说说不存在");
  if (post.status === "publishing") throw new Error("该说说正在发布");
  if (!["draft", "pending_review", "failed"].includes(post.status)) {
    throw new Error("当前状态不能发布");
  }
  if (!qzoneConfigured(store.settings)) {
    throw new Error("请先配置有效的 QQ 空间 Cookie 和 QQ 号");
  }
  const hardFlag = post.risk_flags.find((flag) => flag.startsWith("阻止:"));
  if (hardFlag) throw new Error(`内容被安全规则阻止：${hardFlag.slice(3)}`);

  const session = await checkQzoneSession(store);
  if (!session.valid) {
    post.status = "failed";
    post.error = session.message;
    post.updated_at = new Date().toISOString();
    addQzoneEvent(store, `空间说说发布失败：${session.message}`, "error");
    await writeQzoneStore(config, store);
    await sendQzoneNotification(
      config,
      `【QQAI · QQ空间登录失效】\n${session.message}\n\n请在管理面板重新粘贴 Cookie，并先点击“检测空间登录”。`,
    ).catch(() => {});
    return post;
  }

  post.status = "publishing";
  post.attempts += 1;
  post.updated_at = new Date().toISOString();
  post.error = "";
  await writeQzoneStore(config, store);

  const uin = qzoneUin(store.settings);
  const pSkey = qzoneCookieValue(store.settings.cookie, "p_skey");
  const gTk = qzoneGtk(pSkey);
  const publishUrl =
    process.env.QZONE_PUBLISH_URL ||
    "https://user.qzone.qq.com/proxy/domain/taotao.qzone.qq.com/cgi-bin/emotion_cgi_publish_v6";
  const referer = `https://user.qzone.qq.com/${uin}`;
  const body = new URLSearchParams({
    syn_tweet_verson: "1",
    paramstr: "1",
    who: "1",
    con: post.content,
    feedversion: "1",
    ver: "1",
    ugc_right: "1",
    to_sign: "0",
    hostuin: uin,
    code_version: "1",
    format: "fs",
    qzreferrer: referer,
    rand: `${Date.now()}${Math.floor(Math.random() * 1000)}`,
  });

  /* 配图：先逐张传到空间图床换 pic_bo / richval，再随说说一起提交。
     任何一张失败都整体降级为纯文字——宁可少图，也不能整条发不出去。 */
  const imageFiles = (Array.isArray(post.images) ? post.images : []).slice(0, 9);
  const picBos = [];
  const richVals = [];
  if (imageFiles.length) {
    try {
      const mediaDir = qzoneMediaDir(config);
      for (const img of imageFiles) {
        const abs = path.join(mediaDir, path.basename(String(img.file || "")));
        if (!fs.existsSync(abs)) throw new Error(`配图「${img.name || img.file}」文件已丢失`);
        const uploaded = await uploadQzoneImage(store, abs, gTk, uin, pSkey);
        picBos.push(uploaded.picBo);
        richVals.push(uploaded.richval);
      }
      addQzoneEvent(store, `已上传 ${picBos.length} 张配图到空间图床`, "info");
    } catch (error) {
      picBos.length = 0;
      richVals.length = 0;
      addQzoneEvent(store, `配图上传失败，改为纯文字发布：${error.message}`, "warn");
    }
  }
  if (picBos.length) {
    body.set("pic_bo", picBos.join(","));
    body.set("richtype", "1");
    body.set("richval", richVals.join("\t"));
  }

  let publishResponseHead = "";
  try {
    const response = await fetch(`${publishUrl}?g_tk=${gTk}&uin=${uin}`, {
      method: "POST",
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36",
        Cookie: store.settings.cookie,
        Origin: "https://user.qzone.qq.com",
        Referer: referer,
        "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
      },
      body,
      signal: AbortSignal.timeout(20000),
    });
    const responseText = await response.text();
    publishResponseHead = String(responseText || "").replace(/\s+/g, " ").slice(0, 200);
    const result = parseQzonePublishResponse(responseText);
    const code = Number(
      result.code ?? result.retcode ?? result.ret ?? result.errno,
    );
    const loginFailure = qzoneSessionFailure(
      result,
      responseText,
      response.status,
    );
    if (loginFailure) {
      throw new Error(loginFailure);
    }
    const explicitFailure =
      !response.ok ||
      result.success === false ||
      result.ok === false ||
      (Number.isFinite(code) && code !== 0);
    if (explicitFailure) {
      throw new Error(
        result.message ||
          result.msg ||
          `QQ空间接口失败 (HTTP ${response.status}, code=${Number.isNaN(code) ? "unknown" : code})`,
      );
    }
    let verifiedByFeed = false;
    const verified =
      (Number.isFinite(code) && code === 0) ||
      result.success === true ||
      result.ok === true;
    if (!verified) {
      const feedCheck = await verifyQzonePublished(store, post).catch((error) => ({
        found: false,
        error: error.message,
      }));
      verifiedByFeed = feedCheck.found;
      if (!verifiedByFeed) {
        post.status = "uncertain";
        post.error =
          "QQ空间接口返回无法识别，自动核对暂未确认到正文。请到空间检查，不要直接重试。";
        post.updated_at = new Date().toISOString();
        addQzoneEvent(
          store,
          `空间说说发布状态待确认：${feedCheck.error || "接口响应格式未知"}`,
          "warn",
        );
        await writeQzoneStore(config, store);
        await sendQzoneNotification(
          config,
          `【QQAI · QQ空间发布待确认】\n接口返回无法识别，内容可能已经发布。\n请先到空间检查，不要直接重试。`,
        ).catch(() => {});
        return post;
      }
    }
    markQzonePostPublished(store, post);
    post.qzone_tid = String(
      result.tid || result.feedid || result.data?.tid || result.data?.feedid || "",
    );
    if (verifiedByFeed) {
      addQzoneEvent(
        store,
        "接口响应无法识别，已通过空间列表核对确认发布成功",
        "warn",
      );
    }
    addQzoneEvent(store, `空间说说发布成功：${post.topic || post.id}`, "info");
    await writeQzoneStore(config, store);
    await rememberQzonePost(config, post);
    await sendQzoneNotification(
      config,
      `【QQAI · QQ空间已发布】\n${post.content}`,
    ).catch(() => {});
    return post;
  } catch (error) {
    // 发布接口报错不代表一定失败（响应可能被 HTML 包装或格式异常导致误判），
    // 先用空间列表核对正文，核对到就按发布成功处理。
    const feedCheck = await verifyQzonePublished(store, post).catch(() => ({
      found: false,
      error: error.message,
    }));
    if (!feedCheck.found) {
      // 空间列表可能有短暂延迟，稍候重试一次
      await new Promise((resolve) => setTimeout(resolve, 4000));
      const retryCheck = await verifyQzonePublished(store, post).catch(() => ({
        found: false,
        error: "",
      }));
      feedCheck.found = retryCheck.found;
    }
    if (feedCheck.found) {
      markQzonePostPublished(store, post);
      addQzoneEvent(
        store,
        `接口报错（${error.message}），已通过空间列表核对到正文，按发布成功处理`,
        "warn",
      );
      await writeQzoneStore(config, store);
      await rememberQzonePost(config, post);
      await sendQzoneNotification(
        config,
        `【QQAI · QQ空间已发布】${post.content}`,
      ).catch(() => {});
      return post;
    }
    post.status = "failed";
    post.error = error.message;
    post.updated_at = new Date().toISOString();
    const head = publishResponseHead
      ? `；响应摘要：${publishResponseHead.slice(0, 120)}`
      : "";
    addQzoneEvent(store, `空间说说发布失败：${error.message}${head}`, "error");
    await writeQzoneStore(config, store);
    await sendQzoneNotification(
      config,
      `【QQAI · QQ空间发布失败】\n${error.message}\n\n请先确认空间内是否已经出现内容，再决定是否重试。`,
    ).catch(() => {});
    return post;
  }
}

// 从 SnowLuma 内已登录的 QQ 客户端直接读取空间 Cookie（OneBot get_cookies），
// 免去手工在浏览器里翻开发者工具。
async function fetchQzoneCookiesFromBot(config) {
  if (config.runtime_mode === "server") {
    const credentials = await readSecrets(config);
    const token = credentials.ONEBOT_TOKEN;
    if (!token) throw new Error("secrets.env 中缺少 ONEBOT_TOKEN");
    const call = async (path, payload) => {
      const response = await fetch(`http://127.0.0.1:3000${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15000),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.status !== "ok") {
        throw new Error(data.message || data.wording || `OneBot ${path} 调用失败`);
      }
      return data.data || {};
    };
    const cookieData = await call("/get_cookies", { domain: "qzone.qq.com" });
    const cookies = String(cookieData.cookies || "").trim();
    if (!cookies) {
      throw new Error("QQ 客户端没有返回 Cookie，请确认 SnowLuma 内的 QQ 已登录");
    }
    let uin = "";
    try {
      const info = await call("/get_login_info", {});
      uin = String(info.user_id || "").replace(/\D/g, "");
    } catch {}
    return { cookies, uin };
  }

  const script = [
    "import json, urllib.request",
    "from pathlib import Path",
    "token = ''",
    "for line in Path('/opt/qqai/secrets.env').read_text().splitlines():",
    "    if line.startswith('ONEBOT_TOKEN='):",
    "        token = line.split('=', 1)[1].strip().strip('\\\"')",
    "        break",
    "def call(path, payload):",
    "    request = urllib.request.Request('http://127.0.0.1:3000' + path, data=json.dumps(payload).encode(), method='POST', headers={'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token})",
    "    with urllib.request.urlopen(request, timeout=15) as response:",
    "        return json.loads(response.read().decode('utf-8'))",
    "cookies = call('/get_cookies', {'domain': 'qzone.qq.com'}).get('data', {}).get('cookies', '')",
    "account = call('/get_login_info', {}).get('data', {}).get('user_id', '')",
    "print(json.dumps({'cookies': cookies, 'uin': str(account)}))",
  ].join("\n");
  const result = await runSsh(config, `python3 -c ${shellQuote(script)}`, {
    timeoutMs: 25000,
  });
  if (result.code !== 0) {
    throw new Error((result.stderr || result.stdout || "读取 QQ Cookie 失败").trim());
  }
  const parsed = JSON.parse(result.stdout || "{}");
  if (!parsed.cookies) {
    throw new Error("QQ 客户端没有返回 Cookie，请确认 SnowLuma 内的 QQ 已登录");
  }
  return { cookies: parsed.cookies, uin: parsed.uin || "" };
}

async function sendQzoneNotification(config, message) {
  const store = await readQzoneStore(config);
  const target = store.settings.notify_qq.replace(/\D/g, "");
  if (!target || !message) return { skipped: true };
  if (config.runtime_mode === "server") {
    const credentials = await readSecrets(config);
    const token = credentials.ONEBOT_TOKEN;
    if (!token) throw new Error("ONEBOT_TOKEN is missing");
    const response = await fetch("http://127.0.0.1:3000/send_private_msg", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        user_id: Number(target),
        message: [{ type: "text", data: { text: message.slice(0, 3500) } }],
      }),
      signal: AbortSignal.timeout(15000),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.status !== "ok") {
      throw new Error(data.message || data.wording || "QQ notification failed");
    }
    return data;
  }

  const script = [
    "import json, os, sys, urllib.request",
    "from pathlib import Path",
    "target, message = int(sys.argv[1]), sys.argv[2]",
    "token = ''",
    "for line in Path('/opt/qqai/secrets.env').read_text().splitlines():",
    "    if line.startswith('ONEBOT_TOKEN='):",
    "        token = line.split('=', 1)[1].strip().strip('\\\"')",
    "        break",
    "payload = json.dumps({'user_id': target, 'message': [{'type': 'text', 'data': {'text': message}}]}, ensure_ascii=False).encode()",
    "request = urllib.request.Request('http://127.0.0.1:3000/send_private_msg', data=payload, method='POST', headers={'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token})",
    "with urllib.request.urlopen(request, timeout=15) as response:",
    "    print(response.read().decode('utf-8'))",
  ].join("\n");
  const result = await runSsh(
    config,
    `python3 -c ${shellQuote(script)} ${shellQuote(target)} ${shellQuote(message.slice(0, 3500))}`,
    { timeoutMs: 20000 },
  );
  if (result.code !== 0) {
    throw new Error((result.stderr || result.stdout || "QQ notification failed").trim());
  }
  return JSON.parse(result.stdout || "{}");
}

async function runQzoneNow(config, options = {}) {
  if (qzoneSchedulerRunning) {
    throw new Error("QQ空间任务正在执行，请稍后再试");
  }
  qzoneSchedulerRunning = true;
  try {
    let store = await readQzoneStore(config);
    if (!qzoneConfigured(store.settings)) {
      throw new Error("请先配置有效的 QQ 空间 Cookie 和 QQ 号");
    }
    const blockedReason = qzoneRunBlockReason(store, Date.now(), { skipInterval: true });
    if (blockedReason) {
      addQzoneEvent(store, `立即执行被阻止：${blockedReason}`, "warn");
      store = await writeQzoneStore(config, store);
      return { blocked: true, message: blockedReason, store };
    }

    const generated = await generateQzoneDraft(config, {
      automatic: true,
      source: "immediate",
      temporaryPrompt: options.temporaryPrompt,
    });
    const post = generated.post || generated;
    store = await readQzoneStore(config);
    const stats = qzoneStats(store);
    // 以本次手动执行的时间为唯一基准：发布成功用发布时间，否则用生成时间。
    const anchorMs =
      Date.parse(post.published_at || "") ||
      Date.parse(post.created_at || "") ||
      Date.now();
    // 只有「发布成功且当天额度已满」才顺延到次日；待审核/失败不再直接跳到明天，
    // 而是按「本次时间 + 最小间隔」重新计算，避免每次点击都往后堆。
    const quotaFull =
      post.status === "published" &&
      stats.today_published >= store.settings.daily_limit;
    store.settings.next_run_at = computeQzoneRunAfter(
      store.settings,
      anchorMs + store.settings.min_interval_minutes * 60000,
      { forceNextDay: quotaFull, jitter: false },
    );

    const result = {
      published: {
        message: "AI 已生成内容并发布到 QQ 空间",
        level: "info",
      },
      pending_review: {
        message: "AI 已生成内容，当前按审核模式进入待审核",
        level: "warn",
      },
      failed: {
        message: `AI 已生成内容，但发布失败：${post.error || "发布接口返回失败"}`,
        level: "error",
      },
      skipped: {
        message: `AI 本次没有生成可发布内容：${post.error || post.reason || "没有合适内容"}`,
        level: "warn",
      },
    }[post.status] || {
      message: "立即执行完成",
      level: "info",
    };
    addQzoneEvent(store, result.message, result.level);
    store = await writeQzoneStore(config, store);
    // 每次生成/发布后立刻按上限裁剪待审核与日志，避免堆积到第二天
    await enforceDataLimits(config).catch(() => {});
    store = await readQzoneStore(config);
    return {
      blocked: false,
      failed: post.status === "failed",
      message: result.message,
      post,
      store,
    };
  } finally {
    qzoneSchedulerRunning = false;
  }
}

async function handleQzone(config, request, url, response) {
  if (request.method === "GET" && url.pathname === "/api/qzone") {
    jsonResponse(response, 200, await qzoneSnapshot(config, await readQzoneStore(config)));
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/likes") {
    const likeStore = readLikeStore(config);
    const today = chinaDateKey();
    const done = Array.isArray(likeStore.history[today]) ? likeStore.history[today] : [];
    const qzoneStore = await readQzoneStore(config);
    let friends = [];
    try {
      friends = await fetchFriendList(config);
    } catch {}
    jsonResponse(response, 200, {
      ok: true,
      settings: likeStore,
      today: { date: today, count: done.length, uins: done },
      friends: {
        total: friends.length,
        remaining: friends.filter((item) => !done.includes(item.uin)).length,
        list: friends.slice(0, 300).map((item) => ({
          ...item,
          liked: done.includes(item.uin),
        })),
      },
      cookie_ready: qzoneConfigured(qzoneStore.settings),
    });
    return;
  }

  if (request.method === "GET" && url.pathname.startsWith("/api/qzone/media/")) {
    const rawName = decodeURIComponent(url.pathname.slice("/api/qzone/media/".length));
    const fileName = path.basename(rawName).replace(/[^A-Za-z0-9._-]/g, "");
    if (!fileName || fileName.startsWith(".")) {
      jsonResponse(response, 400, { error: "文件名不合法" });
      return;
    }
    const filePath = path.join(qzoneMediaDir(config), fileName);
    fs.readFile(filePath, (error, data) => {
      if (error) {
        response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        response.end("Not found");
        return;
      }
      response.writeHead(200, {
        "Content-Type": qzoneMediaMime(fileName),
        "Content-Length": data.length,
        "Cache-Control": "private, max-age=86400",
        "X-Content-Type-Options": "nosniff",
      });
      response.end(data);
    });
    return;
  }

  if (!requireActionHeader(request, response)) return;
  /* 配图上传是 data URL，base64 后是原图的 1.33 倍，单独放宽到 12MB */
  const body = await readJsonBody(
    request,
    url.pathname === "/api/qzone/media" ? 12 * 1024 * 1024 : 512 * 1024,
  );

  if (request.method === "PUT" && url.pathname === "/api/qzone/settings") {
    const store = await readQzoneStore(config);
    const current = store.settings;
    const input = body.settings && typeof body.settings === "object"
      ? body.settings
      : body;
    const next = normalizeQzoneSettings({
      ...current,
      ...input,
      cookie:
        body.clear_cookie === true
          ? ""
          : String(input.cookie || "").trim()
            ? input.cookie
            : current.cookie,
    });
    const scheduleChanged =
      current.window_start !== next.window_start ||
      current.window_end !== next.window_end ||
      current.min_interval_minutes !== next.min_interval_minutes ||
      current.daily_limit !== next.daily_limit;
    if (!next.next_run_at || scheduleChanged || (!current.enabled && next.enabled)) {
      next.next_run_at = computeNextQzoneRun(next);
    }
    store.settings = next;
    addQzoneEvent(
      store,
      next.enabled ? "QQ空间自主发布已启用" : "QQ空间设置已保存",
    );
    await writeQzoneStore(config, store);
    jsonResponse(response, 200, {
      ...(await qzoneSnapshot(config, store)),
      message: "QQ空间设置已保存",
    });
    return;
  }

  if (request.method === "PUT" && url.pathname === "/api/likes/settings") {
    const current = readLikeStore(config);
    const saved = writeLikeStore(config, {
      ...current,
      ...(body.settings && typeof body.settings === "object" ? body.settings : {}),
    });
    const day = chinaDateKey();
    jsonResponse(response, 200, {
      ok: true,
      message: saved.enabled ? "自动点赞已开启" : "自动点赞已关闭",
      settings: saved,
      today: {
        date: day,
        count: (saved.history[day] || []).length,
        uins: saved.history[day] || [],
      },
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/likes/target") {
    const target = String(body.uin || "").replace(/\D/g, "");
    if (!target) throw new Error("请填写目标 QQ 号");
    const qzoneStore = await readQzoneStore(config);
    if (!qzoneConfigured(qzoneStore.settings)) {
      throw new Error("请先配置有效的 QQ 空间 Cookie");
    }
    const result = await likeProfile(config, target, body.times || readLikeStore(config).times_per_friend);
    const likeStore = readLikeStore(config);
    const day = chinaDateKey();
    const done = new Set(
      Array.isArray(likeStore.history[day]) ? likeStore.history[day] : [],
    );
    done.add(target);
    likeStore.history[day] = Array.from(done);
    likeStore.last_run_at = new Date().toISOString();
    likeStore.last_result = result.message;
    const saved = writeLikeStore(config, likeStore);
    jsonResponse(response, 200, {
      ok: true,
      message: result.message,
      settings: saved,
      today: {
        date: day,
        count: saved.history[day].length,
        uins: saved.history[day],
      },
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/likes/run") {
    await runLikeTick(config, { skipInterval: true });
    const saved = readLikeStore(config);
    const day = chinaDateKey();
    jsonResponse(response, 200, {
      ok: true,
      message: saved.last_result || "已执行一轮点赞",
      settings: saved,
      today: {
        date: day,
        count: (saved.history[day] || []).length,
        uins: saved.history[day] || [],
      },
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/qzone/generate") {
    const result = await generateQzoneDraft(config, {
      automatic: false,
      temporaryPrompt: body.temporary_prompt,
    });
    jsonResponse(response, 200, {
      ok: true,
      message: result.post.status === "skipped" ? "本次没有生成可发布内容" : "空间草稿已生成",
      post: result.post,
      ...(await qzoneSnapshot(config, await readQzoneStore(config))),
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/qzone/cookies") {
    const { cookies, uin } = await fetchQzoneCookiesFromBot(config);
    const store = await readQzoneStore(config);
    store.settings.cookie = cookies;
    if (uin) store.settings.uin = uin;
    const session = await checkQzoneSession(store);
    addQzoneEvent(
      store,
      session.valid
        ? `已从 QQ 客户端同步空间 Cookie（${uin || "未知账号"}），登录有效`
        : `已同步空间 Cookie，但检测失败：${session.message}`,
      session.valid ? "info" : "warn",
    );
    await writeQzoneStore(config, store);
    jsonResponse(response, 200, {
      ok: true,
      session,
      message: session.valid
        ? `已同步 Cookie，QQ空间登录有效（${uin || "账号已识别"}）`
        : `已同步 Cookie，但检测失败：${session.message}`,
      ...(await qzoneSnapshot(config, store)),
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/qzone/check-session") {
    const store = await readQzoneStore(config);
    if (!qzoneConfigured(store.settings)) {
      throw new Error("请先配置 QQ 号和包含 p_skey 的完整 Cookie");
    }
    const session = await checkQzoneSession(store);
    addQzoneEvent(
      store,
      session.valid ? "QQ空间登录检测成功" : `QQ空间登录检测失败：${session.message}`,
      session.valid ? "info" : "warn",
    );
    await writeQzoneStore(config, store);
    jsonResponse(response, 200, {
      ok: true,
      session,
      ...(await qzoneSnapshot(config, store)),
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/qzone/run-now") {
    const result = await runQzoneNow(config, {
      temporaryPrompt: body.temporary_prompt,
    });
    const store = result.store || (await readQzoneStore(config));
    jsonResponse(response, 200, {
      ok: true,
      blocked: result.blocked,
      failed: result.failed === true,
      message: result.message,
      ...(result.post ? { post: result.post } : {}),
      ...(await qzoneSnapshot(config, store)),
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/qzone/media") {
    const image = await saveQzoneMedia(config, body.data, body.name);
    image.w = Math.max(0, Math.round(Number(body.w) || 0));
    image.h = Math.max(0, Math.round(Number(body.h) || 0));
    jsonResponse(response, 200, {
      ok: true,
      image: { ...image, url: qzoneMediaPublicUrl(image.file) },
    });
    return;
  }

  const mediaAction = /^\/api\/qzone\/posts\/([^/]+)\/media$/.exec(url.pathname);
  if (request.method === "POST" && mediaAction) {
    const postId = decodeURIComponent(mediaAction[1]);
    const store = await readQzoneStore(config);
    const post = store.posts.find((item) => item.id === postId);
    if (!post) throw new Error("空间说说不存在");
    if (["publishing", "published"].includes(post.status)) {
      throw new Error("已发布或发布中的说说不能再改配图");
    }
    const dir = qzoneMediaDir(config);
    const wanted = Array.isArray(body.images) ? body.images.slice(0, QZONE_MEDIA_MAX_FILES) : [];
    post.images = wanted
      .filter((img) => img && typeof img === "object" && img.file)
      .map((img) => ({
        id: String(img.id || img.file),
        file: path.basename(String(img.file)).replace(/[^A-Za-z0-9._-]/g, ""),
        name: String(img.name || "").slice(0, 120),
        size: Math.max(0, Number(img.size) || 0),
        w: Math.max(0, Number(img.w) || 0),
        h: Math.max(0, Number(img.h) || 0),
      }))
      .filter((img) => img.file && fs.existsSync(path.join(dir, img.file)));
    post.updated_at = new Date().toISOString();
    addQzoneEvent(store, `空间草稿配图已更新（${post.images.length} 张）`);
    await writeQzoneStore(config, store);
    jsonResponse(response, 200, {
      ok: true,
      message: `配图已更新（${post.images.length} 张）`,
      post: { ...post, images: qzonePostImages(post) },
      ...(await qzoneSnapshot(config, store)),
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/qzone/posts") {
    const content = String(body.content || "").trim().slice(0, 12000);
    if (!content) throw new Error("说说正文不能为空");
    const store = await readQzoneStore(config);
    const now = new Date().toISOString();
    const mediaDir = qzoneMediaDir(config);
    const images = (Array.isArray(body.images) ? body.images : [])
      .filter((img) => img && typeof img === "object" && img.file)
      .map((img) => ({
        id: String(img.id || img.file),
        file: path.basename(String(img.file)).replace(/[^A-Za-z0-9._-]/g, ""),
        name: String(img.name || "").slice(0, 120),
        size: Math.max(0, Number(img.size) || 0),
        w: Math.max(0, Number(img.w) || 0),
        h: Math.max(0, Number(img.h) || 0),
      }))
      .filter((img) => img.file && fs.existsSync(path.join(mediaDir, img.file)))
      .slice(0, QZONE_MEDIA_MAX_FILES);
    const post = {
      id: crypto.randomUUID(),
      source: "manual",
      status: "draft",
      content,
      topic: images.length ? "手动编辑 · 带图" : "手动编辑",
      reason: "",
      risk_flags: qzoneRiskFlags(content),
      provider_id: "",
      persona_id: "",
      created_at: now,
      updated_at: now,
      published_at: "",
      attempts: 0,
      qzone_tid: "",
      error: "",
      images,
    };
    store.posts.unshift(post);
    addQzoneEvent(store, "已保存手动空间草稿");
    await writeQzoneStore(config, store);
    const result =
      body.mode === "publish" ? await publishQzonePost(config, post.id) : post;
    jsonResponse(response, 200, {
      ok: true,
      message: result.status === "published" ? "说说已发布" : result.status === "failed" ? result.error : "草稿已保存",
      post: result,
      ...(await qzoneSnapshot(config, await readQzoneStore(config))),
    });
    return;
  }

  const postAction = /^\/api\/qzone\/posts\/([^/]+)\/(approve|publish|retry|reject|delete|confirm-published|confirm-not-published)$/.exec(
    url.pathname,
  );
  if (request.method === "POST" && postAction) {
    const postId = decodeURIComponent(postAction[1]);
    const action = postAction[2];
    const store = await readQzoneStore(config);
    const post = store.posts.find((item) => item.id === postId);
    if (!post) throw new Error("空间说说不存在");
    if (action === "delete") {
      if (post.status === "publishing") throw new Error("发布中的说说不能删除");
      const doomed = Array.isArray(post.images) ? post.images : [];
      const mediaDir = qzoneMediaDir(config);
      for (const img of doomed) {
        fs.promises
          .unlink(path.join(mediaDir, path.basename(String(img.file || ""))))
          .catch(() => {});
      }
      store.posts = store.posts.filter((item) => item.id !== postId);
      addQzoneEvent(store, "空间草稿或记录已删除");
      await writeQzoneStore(config, store);
      jsonResponse(response, 200, {
        ok: true,
        message: "记录已删除",
        ...(await qzoneSnapshot(config, store)),
      });
      return;
    }
    if (action === "confirm-published") {
      if (!["failed", "uncertain"].includes(post.status)) {
        throw new Error("当前状态不能标记为已发布");
      }
      markQzonePostPublished(store, post);
      addQzoneEvent(store, "已人工确认空间说说发布成功", "info");
      await writeQzoneStore(config, store);
      await rememberQzonePost(config, post);
      await sendQzoneNotification(
        config,
        `【QQAI · QQ空间已确认发布】\n${post.content}`,
      ).catch(() => {});
      jsonResponse(response, 200, {
        ok: true,
        message: "已标记为发布成功",
        post,
        ...(await qzoneSnapshot(config, await readQzoneStore(config))),
      });
      return;
    }
    if (action === "confirm-not-published") {
      if (post.status !== "uncertain") {
        throw new Error("只有待确认记录可以标记为未发布");
      }
      post.status = "failed";
      post.error = "已人工确认未发布，可以重试";
      post.updated_at = new Date().toISOString();
      addQzoneEvent(store, "已人工确认空间说说未发布", "warn");
      await writeQzoneStore(config, store);
      jsonResponse(response, 200, {
        ok: true,
        message: "已标记为未发布，可以重试",
        post,
        ...(await qzoneSnapshot(config, store)),
      });
      return;
    }
    if (action === "reject") {
      if (!["draft", "pending_review", "failed"].includes(post.status)) {
        throw new Error("当前状态不能驳回");
      }
      post.status = "rejected";
      post.updated_at = new Date().toISOString();
      addQzoneEvent(store, "空间说说已驳回");
      await writeQzoneStore(config, store);
      jsonResponse(response, 200, {
        ok: true,
        message: "已驳回",
        ...(await qzoneSnapshot(config, store)),
      });
      return;
    }
    if (action === "retry" && post.status !== "failed") {
      throw new Error("只有失败记录可以重试");
    }
    const result = await publishQzonePost(config, postId);
    jsonResponse(response, 200, {
      ok: true,
      message: result.status === "published" ? "说说已发布" : result.error,
      post: result,
      ...(await qzoneSnapshot(config, await readQzoneStore(config))),
    });
    return;
  }

  jsonResponse(response, 404, { error: "Not found" });
}

async function runQzoneSchedulerTick(config) {
  if (qzoneSchedulerRunning || config.runtime_mode !== "server") return;
  qzoneSchedulerRunning = true;
  try {
    const store = await readQzoneStore(config);
    const settings = store.settings;
    if (!settings.enabled || !qzoneConfigured(settings)) return;
    if (!settings.next_run_at) {
      settings.next_run_at = computeNextQzoneRun(settings);
      await writeQzoneStore(config, store);
      return;
    }
    if (Date.now() < Date.parse(settings.next_run_at)) return;
    if (
      store.posts.some(
        (item) =>
          item.status === "pending_review" || item.status === "uncertain",
      )
    ) {
      settings.next_run_at = computeNextQzoneRun(settings, Date.now(), true);
      addQzoneEvent(store, "仍有待审核或待确认说说，自动发布顺延", "warn");
      await writeQzoneStore(config, store);
      return;
    }
    if (qzoneStats(store).today_published >= settings.daily_limit) {
      settings.next_run_at = computeNextQzoneRun(settings, Date.now(), true);
      await writeQzoneStore(config, store);
      return;
    }
    await generateQzoneDraft(config, { automatic: true });
  } catch (error) {
    try {
      const store = await readQzoneStore(config);
      store.settings.next_run_at = computeNextQzoneRun(
        store.settings,
        Date.now() + 3600000,
      );
      addQzoneEvent(store, `自动任务失败：${error.message}`, "error");
      await writeQzoneStore(config, store);
      await sendQzoneNotification(
        config,
        `【QQAI · QQ空间自动任务失败】\n${error.message}`,
      ).catch(() => {});
    } catch {}
  } finally {
    qzoneSchedulerRunning = false;
  }
}

function startQzoneScheduler(config) {
  if (config.runtime_mode !== "server") return;
  clearInterval(qzoneSchedulerTimer);
  setTimeout(() => runQzoneSchedulerTick(config), 8000);
  qzoneSchedulerTimer = setInterval(
    () => runQzoneSchedulerTick(config),
    60000,
  );
}

function shanghaiClock(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    date: `${values.year}-${values.month}-${values.day}`,
    hour: Number(values.hour),
  };
}

async function runMaintenanceSchedulerTick(config) {
  if (config.runtime_mode !== "server" || maintenanceRunning) return;
  const store = readMaintenanceStore(config);
  if (!store.auto_enabled) return;
  const clock = shanghaiClock();
  if (clock.hour < store.auto_hour || store.last_auto_date === clock.date) return;

  try {
    await cleanMaintenance(
      config,
      store,
      { temp: true, snowluma_logs: true, backups: true, docker_logs: false },
      "automatic",
    );
    await enforceDataLimits(config).catch(() => {});
    const latest = readMaintenanceStore(config);
    writeMaintenanceStore(config, {
      ...latest,
      last_auto_date: clock.date,
    });
  } catch (error) {
    const latest = readMaintenanceStore(config);
    writeMaintenanceStore(config, {
      ...latest,
      last_auto_date: clock.date,
      last_result: {
        source: "automatic",
        cleaned_at: new Date().toISOString(),
        deleted_bytes: 0,
        deleted_files: 0,
        categories: {},
        errors: [error.message],
      },
    });
  }
}

function startMaintenanceScheduler(config) {
  if (config.runtime_mode !== "server") return;
  clearInterval(maintenanceSchedulerTimer);
  setTimeout(() => runMaintenanceSchedulerTick(config), 15000);
  maintenanceSchedulerTimer = setInterval(
    () => runMaintenanceSchedulerTick(config),
    5 * 60 * 1000,
  );
}

async function handleLogs(config, url, response) {
  const service = url.searchParams.get("service");
  const lines = Math.max(
    20,
    Math.min(500, Number.parseInt(url.searchParams.get("lines") || "220", 10) || 220),
  );
  const allowed = { astrbot: "astrbot", snowluma: "snowluma" };
  if (!allowed[service]) {
    jsonResponse(response, 400, { error: "Unknown service" });
    return;
  }

  const result =
    config.runtime_mode === "server"
      ? await runProcess(
          "docker",
          ["logs", "--tail", String(lines), "--timestamps", allowed[service]],
          { cwd: config.server.remote_root, timeoutMs: 18000 },
        )
      : await runSsh(
          config,
          `docker logs --tail ${lines} --timestamps ${allowed[service]} 2>&1`,
          { timeoutMs: 18000 },
        );
  jsonResponse(response, result.code === 0 ? 200 : 502, {
    service,
    lines,
    ok: result.code === 0,
    content: result.stdout || "",
    error: result.code === 0 ? "" : (result.stderr || result.stdout).trim(),
  });
}

// ===== 数据保留上限 =====
// 记忆：只裁临时记忆（auto / qzone），固定记忆永不自动删除。
// 空间：待审核区按 created_at 保留最新的 N 条；日志按写入顺序保留最新 N 条。
function isRemovableMemory(memory) {
  return memory?.source === "auto" || memory?.source === "qzone";
}

async function enforceDataLimits(config) {
  const result = {
    memory_removed: 0,
    memory_total: 0,
    pending_removed: 0,
    pending_total: 0,
    events_removed: 0,
    events_total: 0,
  };

  try {
    const store = await readMemoryStore(config);
    result.memory_total = store.memories.length;
    const maxItems = Number(store.settings?.limits?.max_items);
    if (
      Number.isInteger(maxItems) &&
      maxItems > 0 &&
      store.memories.length > maxItems
    ) {
      const removable = store.memories
        .filter(isRemovableMemory)
        .sort((a, b) =>
          String(a.created_at || "").localeCompare(String(b.created_at || "")),
        );
      const need = store.memories.length - maxItems;
      const dropIds = new Set(removable.slice(0, need).map((item) => item.id));
      if (dropIds.size) {
        store.memories = store.memories.filter((item) => !dropIds.has(item.id));
        const saved = await writeMemoryStore(config, store);
        result.memory_total = saved.memories.length;
        result.memory_removed = dropIds.size;
      }
    }
  } catch (error) {
    console.warn(`[data-limits] memory skipped: ${error.message}`);
  }

  try {
    const store = await readQzoneStore(config);
    const limits = store.settings?.limits || {};
    const pendingStatuses = new Set(["pending_review", "draft"]);
    let changed = false;

    const pending = store.posts.filter((post) => pendingStatuses.has(post.status));
    result.pending_total = pending.length;
    const pendingMax = Number(limits.pending_max);
    if (
      Number.isInteger(pendingMax) &&
      pendingMax > 0 &&
      pending.length > pendingMax
    ) {
      const keepIds = new Set(
        pending
          .slice()
          .sort((a, b) =>
            String(b.created_at || "").localeCompare(String(a.created_at || "")),
          )
          .slice(0, pendingMax)
          .map((post) => post.id),
      );
      const before = store.posts.length;
      store.posts = store.posts.filter(
        (post) => !pendingStatuses.has(post.status) || keepIds.has(post.id),
      );
      result.pending_removed = before - store.posts.length;
      result.pending_total = store.posts.filter((post) =>
        pendingStatuses.has(post.status),
      ).length;
      changed = true;
    }

    result.events_total = store.events.length;
    const eventsMax = Number(limits.events_max);
    if (
      Number.isInteger(eventsMax) &&
      eventsMax > 0 &&
      store.events.length > eventsMax
    ) {
      const before = store.events.length;
      store.events = store.events.slice(0, eventsMax);
      result.events_removed = before - store.events.length;
      result.events_total = store.events.length;
      changed = true;
    }

    if (changed) {
      await writeQzoneStore(config, store);
    }
  } catch (error) {
    console.warn(`[data-limits] qzone skipped: ${error.message}`);
  }

  return result;
}

async function dataLimitsSnapshot(config) {
  const snapshot = {
    ok: true,
    memory: { max_items: 300, total: 0, manual: 0, auto: 0, qzone: 0 },
    qzone: { pending_max: 20, events_max: 200, pending_total: 0, events_total: 0 },
  };
  try {
    const store = await readMemoryStore(config);
    snapshot.memory = {
      max_items: store.settings?.limits?.max_items ?? 300,
      total: store.memories.length,
      manual: store.memories.filter((item) => item.source === "manual").length,
      auto: store.memories.filter((item) => item.source === "auto").length,
      qzone: store.memories.filter((item) => item.source === "qzone").length,
    };
  } catch {}
  try {
    const store = await readQzoneStore(config);
    const pendingStatuses = new Set(["pending_review", "draft"]);
    snapshot.qzone = {
      pending_max: store.settings?.limits?.pending_max ?? 20,
      events_max: store.settings?.limits?.events_max ?? 200,
      pending_total: store.posts.filter((post) =>
        pendingStatuses.has(post.status),
      ).length,
      events_total: store.events.length,
    };
  } catch {}
  return snapshot;
}

async function handleMaintenance(config, request, url, response) {
  if (request.method === "GET" && url.pathname === "/api/maintenance") {
    jsonResponse(response, 200, await maintenanceSnapshot(config));
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/maintenance/data-limits") {
    jsonResponse(response, 200, await dataLimitsSnapshot(config));
    return;
  }

  if (!requireActionHeader(request, response)) return;

  if (
    request.method === "PUT" &&
    url.pathname === "/api/maintenance/data-limits"
  ) {
    const body = await readJsonBody(request);
    const memoryInput = body.memory && typeof body.memory === "object" ? body.memory : {};
    const qzoneInput = body.qzone && typeof body.qzone === "object" ? body.qzone : {};
    const maxItems = Number(memoryInput.max_items);
    if (!Number.isInteger(maxItems) || maxItems < 0 || maxItems > 20000) {
      throw new Error("记忆数量上限必须是 0 到 20000 之间的整数（0 表示不限制）");
    }
    const pendingMax = Number(qzoneInput.pending_max);
    const eventsMax = Number(qzoneInput.events_max);
    if (!Number.isInteger(pendingMax) || pendingMax < 0 || pendingMax > 500) {
      throw new Error("待审核上限必须是 0 到 500 之间的整数（0 表示不限制）");
    }
    if (!Number.isInteger(eventsMax) || eventsMax < 0 || eventsMax > 5000) {
      throw new Error("空间日志上限必须是 0 到 5000 之间的整数（0 表示不限制）");
    }

    const memoryStore = await readMemoryStore(config);
    await writeMemoryStore(config, {
      ...memoryStore,
      settings: {
        ...memoryStore.settings,
        limits: { max_items: maxItems },
      },
    });
    const qzoneStore = await readQzoneStore(config);
    await writeQzoneStore(config, {
      ...qzoneStore,
      settings: {
        ...qzoneStore.settings,
        limits: { pending_max: pendingMax, events_max: eventsMax },
      },
    });

    const applied = await enforceDataLimits(config);
    jsonResponse(response, 200, {
      ...(await dataLimitsSnapshot(config)),
      applied,
      message: `已保存上限，本次清理 ${applied.memory_removed} 条记忆、${applied.pending_removed} 条待审核、${applied.events_removed} 条日志`,
    });
    return;
  }

  if (
    request.method === "POST" &&
    url.pathname === "/api/maintenance/apply-limits"
  ) {
    const applied = await enforceDataLimits(config);
    jsonResponse(response, 200, {
      ...(await dataLimitsSnapshot(config)),
      applied,
      message: `已清理 ${applied.memory_removed} 条记忆、${applied.pending_removed} 条待审核、${applied.events_removed} 条日志`,
    });
    return;
  }

  if (request.method === "PUT" && url.pathname === "/api/maintenance/settings") {
    const body = await readJsonBody(request);
    const input = validateMaintenanceSettings(body.settings);
    const current = readMaintenanceStore(config);
    const saved = writeMaintenanceStore(config, {
      ...current,
      ...input,
    });
    jsonResponse(response, 200, {
      ok: true,
      settings: maintenanceSettingsPayload(saved),
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/maintenance/clean") {
    const body = await readJsonBody(request);
    const selection =
      body.categories && typeof body.categories === "object" ? body.categories : {};
    const store = readMaintenanceStore(config);
    jsonResponse(response, 200, await cleanMaintenance(config, store, selection));
    return;
  }

  jsonResponse(response, 404, { error: "Not found" });
}

async function handleCredentials(config, response) {
  try {
    const credentials = await readSecrets(config, true);
    const visibleKeys = [
      "PANEL_USERNAME",
      "PANEL_PASSWORD",
      "ASTRBOT_USERNAME",
      "ASTRBOT_PASSWORD",
      "SNOWLUMA_USERNAME",
      "SNOWLUMA_PASSWORD",
      "NOVNC_USERNAME",
      "NOVNC_PASSWORD",
    ];
    jsonResponse(response, 200, {
      ok: true,
      credentials: Object.fromEntries(
        visibleKeys.filter((key) => credentials[key] !== undefined).map((key) => [key, credentials[key]]),
      ),
    });
  } catch (error) {
    jsonResponse(response, 502, { ok: false, error: error.message });
  }
}

async function handleAction(config, request, response) {
  if (!requireActionHeader(request, response)) return;
  const body = await readJsonBody(request);

  const services = { astrbot: "astrbot", snowluma: "snowluma" };
  const actions = { start: "start", stop: "stop", restart: "restart" };
  const service = services[body.service];
  const action = actions[body.action];
  if (!service || !action) {
    jsonResponse(response, 400, { error: "Invalid service or action" });
    return;
  }

  const result =
    config.runtime_mode === "server"
      ? await runProcess("docker", [action, service], {
          cwd: config.server.remote_root,
          timeoutMs: 30000,
        })
      : await runSsh(config, `docker ${action} ${service}`, { timeoutMs: 30000 });
  statusCache = { at: 0, value: null };
  jsonResponse(response, result.code === 0 ? 200 : 502, {
    ok: result.code === 0,
    output: (result.stdout || result.stderr).trim(),
  });
}

// ============================================================
// 大肥鱼的家（house）—— 房间养成与行为系统
// ============================================================

// 家具目录：type -> 元数据（前端据此程序绘制等轴立体块）
const HOUSE_FURNITURE_CATALOG = {
  door:        { name: "门",       emoji: "🚪", w: 1.8, d: 0.3, h: 2.4,  color: "#8a664a", accent: "#c9a87c", cat: "结构", door: true },
  bed:         { name: "床",       emoji: "🛏️", w: 2.2, d: 3.5, h: 0.8,  color: "#9a6f52", accent: "#e0909a", cat: "休息" },
  armchair:    { name: "单人沙发", emoji: "🛋️", w: 1.2, d: 1.2, h: 1.0,  color: "#c77a6a", cat: "休息" },
  table:       { name: "餐桌",     emoji: "🍽️", w: 2.0, d: 2.0, h: 1.0,  color: "#a07a56", cat: "餐饮" },
  food_bowl:   { name: "食盆",     emoji: "🥣", w: 0.8, d: 0.8, h: 0.26, color: "#5e88b0", cat: "餐饮" },
  bathtub:     { name: "浴缸",     emoji: "🛁", w: 1.6, d: 2.4, h: 0.9,  color: "#9fc0d8", cat: "清洁" },
  desk:        { name: "书桌",     emoji: "🖥️", w: 1.5, d: 3.0, h: 1.3,  color: "#8a664a", cat: "学习" },
  bookshelf:   { name: "书架",     emoji: "📚", w: 2.9, d: 0.55, h: 2.2, color: "#7a583c", cat: "学习" },
  globe:       { name: "地球仪",   emoji: "🌍", w: 0.6, d: 0.6, h: 1.1,  color: "#6a9ac7", cat: "学习" },
  speaker:     { name: "音响",     emoji: "🔊", w: 0.8, d: 0.8, h: 1.2,  color: "#44556a", cat: "娱乐" },
  fishtank:    { name: "鱼缸",     emoji: "🐠", w: 1.6, d: 0.8, h: 1.0,  color: "#6fb0c8", cat: "娱乐" },
  rug:         { name: "地毯",     emoji: "🧶", w: 2.8, d: 2.8, h: 0.06, color: "#6fd3e8", cat: "装饰" },
  plant:       { name: "盆栽",     emoji: "🪴", w: 0.72, d: 0.72, h: 1.4, color: "#5e9e64", accent: "#b8705a", cat: "装饰" },
  floor_lamp:  { name: "落地灯",   emoji: "💡", w: 0.5, d: 0.5, h: 3.2,  color: "#4a3a2c", accent: "#ffd58a", cat: "装饰" },
  stool:       { name: "圆凳",     emoji: "🪑", w: 0.85, d: 0.85, h: 0.42, color: "#c7907a", cat: "装饰" },
  painting:    { name: "挂画",     emoji: "🖼️", w: 2.0, d: 0.1, h: 1.4,  color: "#2c3a4e", cat: "装饰", wall: true },
  clock:       { name: "时钟",     emoji: "🕰️", w: 0.6, d: 0.1, h: 0.6,  color: "#efe6d4", cat: "装饰", wall: true },
  star_lights: { name: "星星串灯", emoji: "✨", w: 3.0, d: 0.1, h: 0.3,  color: "#ffd58a", cat: "装饰", wall: true },
  window_plant:{ name: "窗台绿植", emoji: "🌱", w: 0.6, d: 0.6, h: 0.8,  color: "#5e9e64", cat: "装饰" },
  sofa:        { name: "沙发",     emoji: "🛋️", w: 2.2, d: 1.1, h: 1.0,  color: "#7a8db0", accent: "#c9d4e8", cat: "休息" },
  tv_stand:    { name: "电视柜",   emoji: "📺", w: 1.8, d: 0.7, h: 0.9,  color: "#4a4a52", accent: "#6fd3e8", cat: "娱乐" },
  nightstand:  { name: "床头柜",   emoji: "🗄️", w: 1.4, d: 0.8, h: 1.0,  color: "#8a664a", accent: "#c9a87c", cat: "收纳" },
  wardrobe:    { name: "衣柜",     emoji: "🚪", w: 1.6, d: 0.7, h: 2.2,  color: "#e8e2d4", accent: "#9fc0d8", cat: "收纳" },
  window:      { name: "窗户",     emoji: "🪟", w: 1.6, d: 0.15, h: 1.8, color: "#9fc0d8", accent: "#e8f4ff", cat: "结构", wall: true },
};

// 食材目录：type -> 效果
const HOUSE_FOOD_CATALOG = {
  shrimp_cookie:   { name: "磷虾饼干",   emoji: "🍪", hunger: 30, mood: 0,  energy: 0,  kind: "主食" },
  seaweed_riceball:{ name: "海藻饭团",   emoji: "🍙", hunger: 30, mood: 0,  energy: 0,  kind: "主食" },
  jellyfish_jelly: { name: "水母果冻",   emoji: "🍮", hunger: 15, mood: 10, energy: 0,  kind: "甜点" },
  cloud_cake:      { name: "云朵蛋糕",   emoji: "🍰", hunger: 15, mood: 10, energy: 0,  kind: "甜点" },
  bubble_milktea:  { name: "泡泡奶茶",   emoji: "🧋", hunger: 0,  mood: 8,  energy: 0,  kind: "饮品" },
  seaweed_tea:     { name: "热海带茶",   emoji: "🍵", hunger: 0,  mood: 8,  energy: 0,  kind: "饮品" },
  sushi_boat:      { name: "深海寿司船", emoji: "🍣", hunger: 60, mood: 15, energy: 20, kind: "大餐" },
  chili:           { name: "辣椒",       emoji: "🌶️", hunger: 0, mood: -20, energy: 0, kind: "忌口" },
};

// 状态衰减（每分钟）
const HOUSE_DECAY = { hunger: 0.10, energy: 0.06, mood: 0.04, clean: 0.03 };

function houseStorePath(config) {
  return path.posix.join(
    config.server.remote_root || "/opt/qqai",
    "astrbot/data/qqai_control/house.json",
  );
}

function defaultHouseSettings() {
  return {
    agent_enabled: true,      // 自主行为开关
    tick_minutes: 10,         // 自主决策间隔
    qq_sync: false,           // 大事件同步 QQ（默认关，避免刷屏）
    qq_push_group: "",        // 推送目标群（空 = 第一个管理员群）
    provider_id: "",          // LLM 决策模型（空 = 沿用空间模型）
    persona_id: "",           // 人格（空 = 当前激活人格）
    default_room_size: 16,    // 新增房间默认边长（格）
  };
}

function defaultHouseFish() {
  return {
    hunger: 80, mood: 90, energy: 75, clean: 85,
    x: 8, y: 8, state: "idle", line: "", action: null,
    /* 20261117: 她手上「还没弄完的一件事」。有了它，她的日子才是连续的 ——
       下次醒来能接着上次的活干，而不是每十分钟重新投一次骰子。 */
    thread: null,
    last_tick_at: new Date().toISOString(),
  };
}

function defaultHouseFurniture() {
  // 设计稿 v2 的默认房间布局（16×16 网格）
  return [
    { id: "bed01",       type: "bed",        x: 9.4, y: 2.9, rot: 0 },
    { id: "bookshelf01", type: "bookshelf",  x: 6.1, y: 2.5, rot: 0 },
    { id: "desk01",      type: "desk",       x: 2.6, y: 2.8, rot: 0 },
    { id: "plant01",     type: "plant",      x: 2.7, y: 8.3, rot: 0 },
    { id: "lamp01",      type: "floor_lamp", x: 3.5, y: 10.7, rot: 0 },
    { id: "stool01",     type: "stool",      x: 6.3, y: 9.7, rot: 0 },
    { id: "bowl01",      type: "food_bowl",  x: 10.3, y: 9.5, rot: 0 },
    { id: "rug01",       type: "rug",        x: 6.4, y: 6.3, rot: 0 },
  ];
}

function defaultHouseStore() {
  const defaultRoom = {
    id: "room_main",
    name: "卧室",
    size: 16,
    furniture: defaultHouseFurniture(),
  };
  return {
    version: 2,
    updated_at: new Date().toISOString(),
    settings: defaultHouseSettings(),
    fish: defaultHouseFish(),
    rooms: [defaultRoom],
    active_room: "room_main",
    inventory: [
      { type: "door", count: 3 },
      { type: "armchair", count: 1 },
      { type: "table", count: 1 },
      { type: "fishtank", count: 1 },
      { type: "globe", count: 1 },
      { type: "bathtub", count: 1 },
    ],
    food: [
      { type: "shrimp_cookie", count: 6 },
      { type: "jellyfish_jelly", count: 3 },
      { type: "bubble_milktea", count: 2 },
    ],
    light_on: false,
    events: [],
    log: [],
  };
}

function normalizeHouseSettings(value) {
  const defaults = defaultHouseSettings();
  const source = value && typeof value === "object" ? value : {};
  return {
    agent_enabled: source.agent_enabled !== false,
    tick_minutes: Math.max(3, Math.min(120, Number(source.tick_minutes) || 10)),
    qq_sync: source.qq_sync === true,
    qq_push_group: String(source.qq_push_group || "").replace(/\D/g, "").slice(0, 16),
    provider_id: String(source.provider_id || "").trim().slice(0, 120),
    persona_id: String(source.persona_id || "").trim().slice(0, 120),
    default_room_size: Math.max(10, Math.min(30, Number(source.default_room_size) || 16)),
  };
}

function normalizeFurnitureList(list, size) {
  const limit = Math.max(10, Math.min(30, Number(size) || 16));
  return (Array.isArray(list) ? list : [])
    .filter((item) => item && typeof item === "object")
    .map((item) => ({
      id: String(item.id || crypto.randomUUID()),
      type: HOUSE_FURNITURE_CATALOG[item.type] ? item.type : "stool",
      x: Math.max(0, Math.min(limit, Number(item.x) || 0)),
      y: Math.max(0, Math.min(limit, Number(item.y) || 0)),
      rot: Number(item.rot) === 1 ? 1 : 0,
      door_to: item.door_to ? String(item.door_to).slice(0, 40) : "",
    }))
    .slice(0, 200);
}

function normalizeHouseRoom(raw, index) {
  const size = Math.max(10, Math.min(30, Number(raw?.size) || 16));
  return {
    id: String(raw?.id || `room_${Date.now().toString(36)}_${index}`).slice(0, 40),
    name: String(raw?.name || `房间 ${index + 1}`).slice(0, 20),
    size,
    furniture: normalizeFurnitureList(raw?.furniture, size),
  };
}

function normalizeHouseStore(value) {
  const defaults = defaultHouseStore();
  if (!value || typeof value !== "object") return defaults;
  const fishSource = value.fish && typeof value.fish === "object" ? value.fish : {};
  const clampState = (v, fb) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : fb;
  };
  const fish = {
    hunger: clampState(fishSource.hunger, defaults.fish.hunger),
    mood: clampState(fishSource.mood, defaults.fish.mood),
    energy: clampState(fishSource.energy, defaults.fish.energy),
    clean: clampState(fishSource.clean, defaults.fish.clean),
    x: Number.isFinite(Number(fishSource.x)) ? Number(fishSource.x) : defaults.fish.x,
    y: Number.isFinite(Number(fishSource.y)) ? Number(fishSource.y) : defaults.fish.y,
    state: String(fishSource.state || "idle").slice(0, 30),
    line: String(fishSource.line || "").slice(0, 300),
    /* 20261107: 她心里「惦记着想做的一件事」。有它，她才不是每三分钟从头掷一次骰子，
       而是有一点点自己的打算——聊天时也能说出来。 */
    wish: fishSource.wish && typeof fishSource.wish === "object" && fishSource.wish.text
      ? {
          text: String(fishSource.wish.text).slice(0, 60),
          kind: String(fishSource.wish.kind || "").slice(0, 20),
          at: Number(fishSource.wish.at) || 0,
        }
      : null,
    action: fishSource.action && typeof fishSource.action === "object" ? fishSource.action : null,
    thread: fishSource.thread && typeof fishSource.thread === "object" && fishSource.thread.text
      ? {
          text: String(fishSource.thread.text).slice(0, 80),
          kind: String(fishSource.thread.kind || "").slice(0, 20),
          since: Number(fishSource.thread.since) || 0,
          step: Math.max(0, Math.min(30, Number(fishSource.thread.step) || 0)),
        }
      : null,
    last_tick_at: fishSource.last_tick_at || new Date().toISOString(),
  };
  // 房间迁移：旧版 grid → rooms；无 rooms 时用默认单房间
  let rooms;
  if (Array.isArray(value.rooms) && value.rooms.length) {
    rooms = value.rooms.map((r, i) => normalizeHouseRoom(r, i));
  } else if (value.grid && typeof value.grid === "object") {
    const legacySize = Math.max(10, Math.min(30, Number(value.grid.size) || 16));
    rooms = [{
      id: "room_main",
      name: "卧室",
      size: legacySize,
      furniture: normalizeFurnitureList(value.grid.furniture, legacySize),
    }];
  } else {
    rooms = defaults.rooms.map((r, i) => normalizeHouseRoom(r, i));
  }
  if (!rooms.length) rooms = defaults.rooms.map((r, i) => normalizeHouseRoom(r, i));
  // 清理指向不存在房间的门
  const roomIds = new Set(rooms.map((r) => r.id));
  for (const room of rooms) {
    for (const f of room.furniture) {
      if (f.door_to && !roomIds.has(f.door_to)) f.door_to = "";
    }
  }
  const active_room = rooms.find((r) => r.id === value.active_room)?.id || rooms[0].id;
  const inventory = (Array.isArray(value.inventory) ? value.inventory : [])
    .filter((item) => item && HOUSE_FURNITURE_CATALOG[item.type])
    .map((item) => ({ type: item.type, count: Math.max(0, Number(item.count) || 0) }))
    .slice(0, 60);
  const food = (Array.isArray(value.food) ? value.food : [])
    .filter((item) => item && HOUSE_FOOD_CATALOG[item.type])
    .map((item) => ({ type: item.type, count: Math.max(0, Number(item.count) || 0) }))
    .slice(0, 60);
  const events = (Array.isArray(value.events) ? value.events : [])
    .filter((item) => item && typeof item === "object")
    .map((item) => ({
      id: String(item.id || crypto.randomUUID()),
      time: item.time || new Date().toISOString(),
      kind: String(item.kind || "info").slice(0, 30),
      message: String(item.message || "").slice(0, 500),
      line: String(item.line || "").slice(0, 300),
    }))
    .slice(0, 600);
  const log = (Array.isArray(value.log) ? value.log : [])
    .map((item) => (item && typeof item === "object" ? item : { text: String(item || "") }))
    .slice(0, 600);
  const layout = {};
  if (value.layout && typeof value.layout === "object") {
    for (const [k, v] of Object.entries(value.layout)) {
      if (!/^[\w:.-]{1,40}$/.test(k)) continue;
      let x, z, ry = 0, src = "", del = false, side = "", room = "";
      if (Array.isArray(v)) {
        x = Number(v[0]); z = Number(v[1]); ry = Number(v[2]) || 0;
      } else if (v && typeof v === "object") {
        x = Number(v.x); z = Number(v.z); ry = Number(v.ry) || 0;
        src = String(v.src || "").slice(0, 30);
        del = v.del === true;
        side = String(v.side || "").slice(0, 6);
        // 20261107: 墙面/天花挂件现在可以挂在扩建房间里，存档要记住房间方向
        room = String(v.room || "").slice(0, 2);
      } else continue;
      // 删除标记没有坐标：不能因为 x/z 缺失就被丢掉，否则刷新后家具会复活
      if (del) {
        layout[k] = { x: 0, z: 0, ...(src ? { src } : {}), del: true };
        continue;
      }
      if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
      if (Math.abs(x) > 40 || Math.abs(z) > 40) continue;
      layout[k] = {
        x: Math.round(x * 1000) / 1000,
        z: Math.round(z * 1000) / 1000,
        ry: Math.round(ry * 1000) / 1000,
        ...(src ? { src } : {}),
        ...(del ? { del: true } : {}),
        ...(["back", "front", "left", "right", "ceil"].includes(side) ? { side } : {}),
        ...(["N", "S", "E", "W", "C"].includes(room) ? { room } : {}),
      };
    }
  }
  const chat = (Array.isArray(value.chat) ? value.chat : [])
    .filter((m) => m && typeof m === "object" && m.text)
    .map((m) => ({
      role: m.role === "her" ? "her" : "me",
      text: String(m.text).slice(0, 600),
      at: Number(m.at) || Date.now(),
    }))
    .slice(-40);
  return {
    version: 2,
    updated_at: value.updated_at || new Date().toISOString(),
    settings: normalizeHouseSettings(value.settings),
    fish,
    rooms,
    active_room,
    inventory,
    food,
    light_on: value.light_on === true,
    events,
    log,
    chat,
    layout,
  };
}

async function readHouseStore(config) {
  const filePath = houseStorePath(config);
  if (config.runtime_mode === "server") {
    try {
      return normalizeHouseStore(JSON.parse(fs.readFileSync(filePath, "utf8")));
    } catch (error) {
      if (error.code === "ENOENT") return defaultHouseStore();
      throw new Error(`Unable to read house store: ${error.message}`);
    }
  }
  const result = await runSsh(config, `cat ${shellQuote(filePath)} 2>/dev/null || true`, {
    timeoutMs: 15000,
  });
  if (result.code !== 0) throw new Error((result.stderr || "House store unavailable").trim());
  if (!result.stdout.trim()) return defaultHouseStore();
  return normalizeHouseStore(JSON.parse(result.stdout));
}

async function writeHouseStore(config, store) {
  const normalized = normalizeHouseStore(store);
  normalized.updated_at = new Date().toISOString();
  const text = `${JSON.stringify(normalized, null, 2)}\n`;
  const filePath = houseStorePath(config);
  if (config.runtime_mode === "server") {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tempPath = `${filePath}.tmp`;
    fs.writeFileSync(tempPath, text, { mode: 0o600 });
    fs.renameSync(tempPath, filePath);
    return normalized;
  }
  const result = await runSsh(
    config,
    `mkdir -p ${shellQuote(path.posix.dirname(filePath))} && cat > ${shellQuote(filePath)} && chmod 600 ${shellQuote(filePath)}`,
    { input: text, timeoutMs: 20000 },
  );
  if (result.code !== 0) throw new Error((result.stderr || "Unable to write house store").trim());
  return normalized;
}

function addHouseEvent(store, evt) {
  store.events.unshift({
    id: crypto.randomUUID(),
    time: new Date().toISOString(),
    kind: String(evt.kind || "info").slice(0, 30),
    message: String(evt.message || "").slice(0, 500),
    line: String(evt.line || "").slice(0, 300),
    ...(evt.item ? { item: String(evt.item).slice(0, 40) } : {}),
    ...(Array.isArray(evt.to) ? { to: evt.to.map(Number) } : {}),
  });
  if (store.events.length > 600) store.events.length = 600; // 20261117: 与 normalize 对齐，约 4 天
}

function addHouseLog(store, text) {
  store.log.unshift({ text: String(text || "").slice(0, 300) });
  if (store.log.length > 600) store.log.length = 600; // 20261117: 与 normalize 对齐
}

// 离线/在线状态衰减结算
function settleFishState(store, now = new Date()) {
  const fish = store.fish;
  const last = new Date(fish.last_tick_at || now).getTime();
  const minutes = Math.max(0, (now.getTime() - last) / 60000);
  if (minutes < 0.5) {
    fish.last_tick_at = now.toISOString();
    return;
  }
  fish.hunger = Math.max(0, Math.round((fish.hunger - minutes * HOUSE_DECAY.hunger) * 10) / 10);
  fish.energy = Math.max(0, Math.round((fish.energy - minutes * HOUSE_DECAY.energy) * 10) / 10);
  fish.mood   = Math.max(0, Math.round((fish.mood - minutes * HOUSE_DECAY.mood) * 10) / 10);
  fish.clean  = Math.max(0, Math.round((fish.clean - minutes * HOUSE_DECAY.clean) * 10) / 10);
  fish.last_tick_at = now.toISOString();
}

// 时间 / 天气 / 季节 / 亮度（P3 潮汐）
function houseEnvironment(date = new Date()) {
  // 统一用北京时间，避免服务器 UTC 时区导致日夜错乱
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Shanghai",
    hour: "2-digit",
    minute: "2-digit",
    month: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const v = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const hour = Number(v.hour) + Number(v.minute) / 60;
  const month = Number(v.month);
  const rise = 6.5;
  const set = 18.5;
  let daylight = 0;
  if (hour > rise && hour < set) {
    daylight = Math.round(Math.cos(((hour - (rise + set) / 2) / (set - rise)) * Math.PI) * 100) / 100;
  }
  let season = "冬";
  if (month >= 3 && month <= 5) season = "春";
  else if (month >= 6 && month <= 8) season = "夏";
  else if (month >= 9 && month <= 11) season = "秋";
  const seed = date.getFullYear() * 10000 + month * 100 + date.getDate();
  const pool = ["晴", "晴", "多云", "阴", "小雨", "晴", "多云"];
  const weather = pool[seed % pool.length];
  return { daylight, season, weather, hour };
}

// 当前房间与按 id 查找房间
function activeRoom(store) {
  const rooms = Array.isArray(store.rooms) ? store.rooms : [];
  return rooms.find((r) => r.id === store.active_room) || rooms[0] || null;
}
function roomById(store, id) {
  return (Array.isArray(store.rooms) ? store.rooms : []).find((r) => r.id === id) || null;
}
function locateFurniture(store, id, roomId) {
  const preferred = roomId ? roomById(store, roomId) : null;
  const order = [preferred, activeRoom(store), ...(store.rooms || [])].filter(Boolean);
  for (const r of order) {
    const item = r.furniture.find((f) => f.id === id);
    if (item) return { room: r, item };
  }
  return null;
}

// 家具实际占地（含旋转）
function furnitureRect(f) {
  const meta = HOUSE_FURNITURE_CATALOG[f.type] || { w: 1, d: 1 };
  const w = f.rot === 1 ? meta.d : meta.w;
  const d = f.rot === 1 ? meta.w : meta.d;
  return { x: f.x, y: f.y, w, d };
}

function furnitureCollides(furniture, rect, ignoreId = "") {
  return furniture.some((f) => {
    if (f.id === ignoreId) return false;
    const r = furnitureRect(f);
    return rect.x < r.x + r.w && rect.x + rect.w > r.x && rect.y < r.y + r.d && rect.y + rect.d > r.y;
  });
}

function houseSnapshot(config, store) {
  const env = houseEnvironment();
  const room = activeRoom(store);
  return {
    ok: true,
    fish: {
      hunger: store.fish.hunger,
      mood: store.fish.mood,
      energy: store.fish.energy,
      clean: store.fish.clean,
      x: store.fish.x,
      y: store.fish.y,
      state: store.fish.state,
      line: store.fish.line,
      action: store.fish.action,
    },
    rooms: store.rooms.map((r) => ({
      id: r.id,
      name: r.name,
      size: r.size,
      furniture: r.furniture,
    })),
    active_room: store.active_room,
    activeRoom: room,
    inventory: store.inventory,
    food: store.food,
    light_on: store.light_on,
    events: store.events.slice(0, 30),
    last_event: store.events[0] || null,
    event_seq: store.events.length,
    log: store.log.slice(0, 20),
    seq: store.log.length, // 真实 log 长度（不受展示裁剪影响），页面用它检测新决策
    settings: store.settings,
    environment: env,
    catalogs: { furniture: HOUSE_FURNITURE_CATALOG, food: HOUSE_FOOD_CATALOG },
  };
}

function bumpFish(store, patch, line = "") {
  const fish = store.fish;
  if (patch.hunger !== undefined) fish.hunger = Math.max(0, Math.min(100, Math.round(fish.hunger + patch.hunger)));
  if (patch.mood !== undefined) fish.mood = Math.max(0, Math.min(100, Math.round(fish.mood + patch.mood)));
  if (patch.energy !== undefined) fish.energy = Math.max(0, Math.min(100, Math.round(fish.energy + patch.energy)));
  if (patch.clean !== undefined) fish.clean = Math.max(0, Math.min(100, Math.round(fish.clean + patch.clean)));
  if (line) fish.line = line.slice(0, 300);
}

// 人工干预动作
function applyHouseAction(store, body) {
  const action = String(body.action || "").trim();
  const fish = store.fish;
  // 房间定位：body.room_id 优先，否则当前房间
  const targetRoom = body.room_id ? roomById(store, String(body.room_id)) : activeRoom(store);
  const room = targetRoom || activeRoom(store);

  /* ---- 房间管理 ---- */
  if (action === "add_room") {
    const count = store.rooms.length;
    if (count >= 12) throw new Error("房间太多了，先合并几间吧");
    const name = String(body.name || `房间 ${count + 1}`).trim().slice(0, 20);
    const size = Math.max(10, Math.min(30, Number(body.size) || store.settings.default_room_size || 16));
    const id = `room_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    store.rooms.push({ id, name, size, furniture: [] });
    store.active_room = id;
    const line = `新开了间「${name}」，可以按我喜欢的摆～咕噜噜`;
    bumpFish(store, { mood: 5 }, line);
    store.fish.state = "happy";
    return {
      event: { kind: "add_room", message: `新房间：${name}`, line },
      line,
      room: { id, name, size },
    };
  }

  if (action === "remove_room") {
    const rid = String(body.room_id || "").trim();
    if (!rid) throw new Error("缺少房间 id");
    if (store.rooms.length <= 1) throw new Error("至少保留一个房间");
    const idx = store.rooms.findIndex((r) => r.id === rid);
    if (idx < 0) throw new Error("房间不存在");
    const removed = store.rooms[idx];
    store.rooms.splice(idx, 1);
    for (const r of store.rooms) {
      for (const f of r.furniture) {
        if (f.door_to === rid) f.door_to = "";
      }
    }
    if (store.active_room === rid) store.active_room = store.rooms[0].id;
    const line = `「${removed.name}」先收起来啦～`;
    return { event: { kind: "remove_room", message: `移除房间：${removed.name}`, line }, line };
  }

  if (action === "rename_room") {
    const rid = String(body.room_id || "").trim();
    const r = rid ? roomById(store, rid) : activeRoom(store);
    if (!r) throw new Error("房间不存在");
    const name = String(body.name || "").trim().slice(0, 20);
    if (!name) throw new Error("房间名不能为空");
    r.name = name;
    const line = `这间以后就叫「${name}」～`;
    return { event: { kind: "rename_room", message: `房间改名：${name}`, line }, line };
  }

  if (action === "set_room_size") {
    const rid = String(body.room_id || "").trim();
    const r = rid ? roomById(store, rid) : activeRoom(store);
    if (!r) throw new Error("房间不存在");
    const size = Math.max(10, Math.min(30, Math.round(Number(body.size) || r.size)));
    if (size === r.size) return { line: "" };
    // 向四周扩展/收缩：保持中心不动，家具与鱼坐标整体平移
    const delta = size - r.size;
    const offset = Math.round((delta / 2) * 10) / 10;
    const kept = [];
    for (const f of r.furniture) {
      const nx = Math.round((f.x + offset) * 10) / 10;
      const ny = Math.round((f.y + offset) * 10) / 10;
      const rect = furnitureRect({ ...f, x: nx, y: ny });
      if (nx >= 0 && ny >= 0 && nx + rect.w <= size && ny + rect.d <= size) {
        f.x = nx;
        f.y = ny;
        kept.push(f);
      } else {
        const slot = store.inventory.find((it) => it.type === f.type);
        if (slot) slot.count += 1;
        else store.inventory.push({ type: f.type, count: 1 });
      }
    }
    r.furniture = kept;
    r.size = size;
    store.fish.x = Math.round((store.fish.x + offset) * 10) / 10;
    store.fish.y = Math.round((store.fish.y + offset) * 10) / 10;
    const line = delta > 0
      ? `房间向四周扩了一圈，变成 ${size}×${size} 啦，宽敞多啦～`
      : `房间收到 ${size}×${size}，放不下的先收进仓库啦～`;
    store.fish.state = "happy";
    return { event: { kind: "set_room_size", message: `调整房间大小：${size}`, line }, line };
  }

  if (action === "switch_room") {
    const rid = String(body.room_id || "").trim();
    const r = rid ? roomById(store, rid) : null;
    if (!r) throw new Error("房间不存在");
    store.active_room = r.id;
    store.fish.x = r.size / 2;
    store.fish.y = r.size / 2;
    return { line: "", room: { id: r.id, name: r.name, size: r.size } };
  }

  if (!room) throw new Error("还没有房间，先添加一个吧");
  const furniture = room.furniture;
  const size = room.size;

  if (action === "place") {
    const type = String(body.type || "").trim();
    const meta = HOUSE_FURNITURE_CATALOG[type];
    if (!meta) throw new Error("未知家具类型");
    const x = Math.round((Number(body.x) || 0) * 10) / 10;
    const y = Math.round((Number(body.y) || 0) * 10) / 10;
    const rot = Number(body.rot) === 1 ? 1 : 0;
    const w = rot === 1 ? meta.d : meta.w;
    const d = rot === 1 ? meta.w : meta.d;
    if (x < 0 || y < 0 || x + w > size || y + d > size) throw new Error("家具超出房间边界");
    if (furnitureCollides(furniture, { x, y, w, d })) throw new Error("这里已经有家具了");
    let door_to = "";
    if (meta.door) {
      door_to = String(body.door_to || "").trim();
      const target = roomById(store, door_to);
      if (!target) throw new Error("门要选一个通往的房间");
      if (target.id === room.id) throw new Error("门不能通往当前房间");
    }
    const slot = store.inventory.find((it) => it.type === type);
    if (!slot || slot.count <= 0) throw new Error("仓库里没有这个家具了");
    slot.count -= 1;
    const id = `${type}-${Date.now().toString(36)}`;
    furniture.push({ id, type, x, y, rot, ...(door_to ? { door_to } : {}) });
    const line = meta.door
      ? `门装好啦，推开就能去「${roomById(store, door_to)?.name || ""}」～`
      : `我把${meta.name}摆好啦，就放这儿～咕噜噜`;
    bumpFish(store, { mood: 4, clean: -1 }, line);
    store.fish.state = "happy";
    return {
      event: { kind: "place", message: `新增家具：${meta.name}`, line },
      line,
      placed: { id, type, x, y, rot, door_to },
      room_id: room.id,
    };
  }

  if (action === "move") {
    const id = String(body.id || "").trim();
    const found = locateFurniture(store, id, body.room_id);
    if (!found) throw new Error("家具不存在");
    const { room: fr, item } = found;
    const x = Math.round((Number(body.x) || 0) * 10) / 10;
    const y = Math.round((Number(body.y) || 0) * 10) / 10;
    const r = furnitureRect({ ...item, x, y });
    if (x < 0 || y < 0 || x + r.w > fr.size || y + r.d > fr.size) throw new Error("家具超出房间边界");
    if (furnitureCollides(fr.furniture, r, id)) throw new Error("那里放不下");
    item.x = x;
    item.y = y;
    const meta = HOUSE_FURNITURE_CATALOG[item.type] || { name: "家具" };
    const line = `${meta.name}挪到新位置啦～`;
    store.fish.state = "carry";
    return { event: { kind: "move", message: `移动家具：${meta.name}`, line }, line, room_id: fr.id };
  }

  if (action === "rotate") {
    const id = String(body.id || "").trim();
    const found = locateFurniture(store, id, body.room_id);
    if (!found) throw new Error("家具不存在");
    const { room: fr, item } = found;
    item.rot = item.rot === 1 ? 0 : 1;
    const r = furnitureRect(item);
    if (item.x < 0 || item.y < 0 || item.x + r.w > fr.size || item.y + r.d > fr.size) {
      item.rot = item.rot === 1 ? 0 : 1;
      throw new Error("转过去会超出房间");
    }
    if (furnitureCollides(fr.furniture, r, id)) {
      item.rot = item.rot === 1 ? 0 : 1;
      throw new Error("转过去会撞到别的家具");
    }
    const meta = HOUSE_FURNITURE_CATALOG[item.type] || { name: "家具" };
    const line = "转个方向，顺眼多啦～";
    return { event: { kind: "rotate", message: `旋转家具：${meta.name}`, line }, line, room_id: fr.id };
  }

  if (action === "remove") {
    const id = String(body.id || "").trim();
    const found = locateFurniture(store, id, body.room_id);
    if (!found) throw new Error("家具不存在");
    const { room: fr, item } = found;
    const index = fr.furniture.findIndex((f) => f.id === id);
    fr.furniture.splice(index, 1);
    const slot = store.inventory.find((it) => it.type === item.type);
    if (slot) slot.count += 1;
    else store.inventory.push({ type: item.type, count: 1 });
    const meta = HOUSE_FURNITURE_CATALOG[item.type] || { name: "家具" };
    const line = `${meta.name}先收进仓库啦，回头再摆～`;
    return { event: { kind: "remove", message: `收纳家具：${meta.name}`, line }, line, room_id: fr.id };
  }

  if (action === "feed") {
    const type = String(body.food_type || body.type || "").trim();
    const food = HOUSE_FOOD_CATALOG[type];
    if (!food) throw new Error("未知食材");
    const slot = store.food.find((it) => it.type === type);
    if (!slot || slot.count <= 0) throw new Error("这个食材没有库存啦");
    slot.count -= 1;
    bumpFish(store, { hunger: food.hunger, mood: food.mood, energy: food.energy });
    store.fish.state = "eat";
    let line;
    if (type === "chili") {
      line = "呜哇！辣辣辣！你故意的吧！鼓腮瞪你！";
    } else {
      line = food.mood >= 0 ? `${food.emoji} 好吃～${food.name}，谢谢爸！` : `${food.emoji} 咕噜噜，吃到了${food.name}～`;
    }
    bumpFish(store, {}, line);
    return {
      event: { kind: "feed", message: `投喂：${food.name}`, line },
      line,
      fed: { type, remain: slot.count },
    };
  }

  if (action === "pet") {
    bumpFish(store, { mood: 6 }, "");
    store.fish.state = "pet";
    const line = "呼噜呼噜～再摸一下嘛～";
    bumpFish(store, {}, line);
    return { event: { kind: "pet", message: "被摸了头", line }, line };
  }

  if (action === "switch_light") {
    store.light_on = !store.light_on;
    const line = store.light_on ? "开灯啦，暖光正好～" : "关灯啦，晚安～";
    store.fish.state = "walk";
    return { event: { kind: "switch_light", message: store.light_on ? "打开了灯" : "关上了灯", line }, line };
  }

  throw new Error("未知动作");
}

// 规则引擎（硬阈值兜底）
function ruleEngineDecision(store) {
  const fish = store.fish;
  if (fish.hunger <= 25) {
    const food = store.food.find((f) => f.count > 0);
    if (food) return { action: "eat", hard: true, reason: "饿了", line: "肚子咕咕叫，去食盆看看有什么吃的～" };
    return { action: "hungry", hard: true, reason: "饿了但没吃的", line: "好饿…家里没有吃的了，爸快投喂我！" };
  }
  if (fish.energy <= 20) return { action: "sleep", hard: true, reason: "困了", line: "眼皮打架了，我先趴一会儿…" };
  if (fish.clean <= 25) return { action: "tidy", hard: true, reason: "房间乱了", line: "房间有点乱，我收拾一下～" };
  return null;
}

// 低能耗轻动作（LLM 失败时降级）
function fallbackHouseDecision() {
  const pool = [
    { action: "idle", line: "咕噜噜～" },
    { action: "look", line: "趴在窗边看看外面的天～" },
    { action: "read", line: "翻两页书，暖光下刚刚好。" },
    { action: "walk", line: "在房间里溜达一圈，活动活动～" },
  ];
  const pick = pool[Math.floor(Math.random() * pool.length)];
  return { ...pick, hard: false, reason: "自主活动" };
}

// LLM 决策文本生成
async function callHouseModel(config, providerId, messages, opts = {}) {
  const result = await astrbotRequest(
    config,
    `/api/v1/providers/by-id?provider_id=${encodeURIComponent(providerId)}&merged=true`,
  );
  const provider = result?.provider || result;
  if (!provider || typeof provider !== "object") throw new Error("模型接入不存在");
  if (provider.enable === false) throw new Error("所选模型接入已停用");
  const apiBase = String(provider.api_base || "").replace(/\/+$/, "");
  const model = String(provider.model || "").trim();
  const key = Array.isArray(provider.key)
    ? String(provider.key[0] || "")
    : String(provider.key || "");
  if (!apiBase || !model) throw new Error("模型接入缺少 API Base 或模型名称");
  const endpoint = /\/chat\/completions$/i.test(apiBase)
    ? apiBase
    : `${apiBase}/chat/completions`;
  const headers = {
    "Content-Type": "application/json",
    ...(provider.custom_headers && typeof provider.custom_headers === "object"
      ? provider.custom_headers
      : {}),
  };
  if (key) headers.Authorization = `Bearer ${key}`;
  const response = await fetch(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model,
      messages,
      temperature: opts.temperature ?? 0.6,
      max_tokens: opts.max_tokens ?? 400,
    }),
    signal: AbortSignal.timeout(
      Math.max(20, Math.min(300, Number(opts.timeoutSeconds) || 120)) * 1000,
    ),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error?.message || data.message || `模型请求失败 (HTTP ${response.status})`);
  }
  const content = data.choices?.[0]?.message?.content ?? data.output_text ?? "";
  if (Array.isArray(content)) {
    return content.map((item) => (typeof item === "string" ? item : item?.text || "")).join("");
  }
  if (typeof content !== "string" || !content.trim()) throw new Error("模型没有返回内容");
  return content;
}

/* 20261117: 记忆分页（只读整理，绝不改动原始事件流）
   原先送进决策的是 events 的 kind，即 tea → tea → music 这种英文标签；
   真正有细节的是她自己那句 line。于是她十分钟后再醒来只记得「tea」两个字，
   自然一直在泡茶。这里按本地日期切成今天/昨天/前天三页，同一类事每天只列一条
   并标注重复次数，文案取她的原话。因为是每次现拼、不落盘，所以不会「记错」，
   最坏只是「没想起来」。 */
const HOUSE_TZ_MS = 8 * 3600 * 1000;

function houseLocalDay(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  return new Date(t + HOUSE_TZ_MS).toISOString().slice(0, 10);
}

function houseClockText(iso, nowMs) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const mins = Math.max(0, Math.round((nowMs - t) / 60000));
  if (mins < 2) return "刚刚";
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.round(mins / 60);
  if (hours < 10) return `${hours} 小时前`;
  const local = new Date(t + HOUSE_TZ_MS);
  const h = local.getUTCHours();
  const seg = h < 5 ? "凌晨" : h < 11 ? "早上" : h < 14 ? "中午" : h < 18 ? "下午" : "晚上";
  return `${seg}${h}点`;
}

function houseMemoryPages(store, nowMs) {
  const events = Array.isArray(store.events) ? store.events : [];
  const dayOf = (ms) => houseLocalDay(new Date(ms).toISOString());
  const keys = {
    today: dayOf(nowMs),
    yesterday: dayOf(nowMs - 86400000),
    before: dayOf(nowMs - 2 * 86400000),
  };
  const seen = { today: new Map(), yesterday: new Map(), before: new Map() };
  for (const e of events) {
    const day = houseLocalDay(e.time);
    const bucket = day === keys.today ? "today" : day === keys.yesterday ? "yesterday" : day === keys.before ? "before" : "";
    if (!bucket) continue;
    const text = String(e.line || e.message || "").trim();
    if (!text) continue;
    const kind = String(e.kind || "info");
    const hit = seen[bucket].get(kind);
    if (hit) { hit.n += 1; continue; }
    seen[bucket].set(kind, { kind, text, at: e.time, n: 1 });
  }
  return seen;
}

function housePageLines(page, nowMs, withClock) {
  return [...page.values()].slice(0, 6).map((r) => {
    const times = r.n > 1 ? `（后来又弄了 ${r.n - 1} 回）` : "";
    const when = withClock ? `${houseClockText(r.at, nowMs)}${times} ` : times;
    return `- ${when}${r.text}`;
  }).join("\n");
}

function buildHouseDecisionMessages(store, persona, memoryHint) {
  const fish = store.fish;
  const env = houseEnvironment();
  const room = activeRoom(store);
  const nowMs = Date.now();
  const pages = houseMemoryPages(store, nowMs);
  const todayLines = housePageLines(pages.today, nowMs, true);
  const yesterdayLines = housePageLines(pages.yesterday, nowMs, false);
  const beforeLines = housePageLines(pages.before, nowMs, false);
  const furnitureText = (room ? room.furniture : [])
    .map((f) => `${HOUSE_FURNITURE_CATALOG[f.type]?.name || f.type}@(${f.x},${f.y})`)
    .join("、") || "空房间";
  const foodText = store.food.filter((f) => f.count > 0)
    .map((f) => `${HOUSE_FOOD_CATALOG[f.type]?.name}×${f.count}`).join("、") || "无";
  const said = [];
  for (const e of (store.events || []).slice(0, 15)) {
    const line = String(e.line || "").trim();
    if (line && !said.includes(line)) said.push(line);
    if (said.length >= 3) break;
  }
  const wish = fish.wish && fish.wish.text ? fish.wish.text : "";
  const thread = fish.thread && fish.thread.text ? fish.thread : null;
  const threadText = thread
    ? `你手上还有一件没弄完的事：${thread.text}（${houseClockText(new Date(thread.since || nowMs).toISOString(), nowMs)}开始的，已经动过 ${thread.step || 1} 次）。可以接着弄，也可以承认自己不想弄了。`
    : "你手上暂时没有没弄完的事。给自己找一件值得分几次做完的。";
  return [
    {
      role: "system",
      content:
        "你是大肥鱼，一只住在自己小房间里的 Q 版鲸鱼娘。现在是你自己在过日子，没人在看，你要决定接下来这十几分钟到一小时想做点什么。" +
        "你有自己的小算盘：会惦记没弄完的事，会走神，会懒，会做一半就不想动了，会突然想吃点什么。这些都不丢人，照实来。" +
        "你手边通常都有一两件没做完的小事——日子就是由这些没弄完的事串起来的。手上空着的时候，就该给自己立一件。" +
        "只输出一段 JSON，不要 Markdown 代码块，不要解释，不要写思考过程，不要编造房间之外的事。" +
        "line 是你随口嘀咕的一句话，10–30 字，像人自己嘟囔。不要每句都用「咕噜噜」结尾，十句里最多两次，撒娇或高兴时再用。",
    },
    {
      role: "user",
      content: [
        `当前时间：${shanghaiNowText()}`,
        `天气：${env.weather}，季节：${env.season}，白天亮度：${env.daylight}`,
        `人格设定：\n${String(persona?.system_prompt || "自然、克制、真诚").slice(0, 4000)}`,
        `你的状态：饱食 ${fish.hunger}、心情 ${fish.mood}、精力 ${fish.energy}、房间整洁 ${fish.clean}（0-100）。`,
        `房间家具：${furnitureText}`,
        `食物库存：${foodText}`,
        `长期记忆：\n${memoryHint || "无"}`,
        todayLines ? `今天做过的事（同一件事只列一次，括号里是今天又重复了几回）：\n${todayLines}` : "今天还什么都没做，刚醒过来。",
        yesterdayLines ? `昨天做过的事：\n${yesterdayLines}` : "",
        beforeLines ? `前天做过的事：\n${beforeLines}` : "",
        `你最近脱口而出的几句：${said.length ? said.join(" / ") : "还没说过什么"}`,
        `你看到的景象：你正站在房间 (${fish.x ?? 8}, ${fish.y ?? 8}) 的位置（格坐标，0,0 是墙角，房间 ${room ? room.size : 16}×${room ? room.size : 16} 格），灯${store.light_on ? "亮着" : "关着"}。`,
        threadText,
        wish ? `你心里另外还惦记着：${wish}。` : "",
        "可以做的事（选一个）：idle 发呆 / walk 散步 / read 看书 / look 看窗外 / tidy 收拾 / switch_light 开关灯 / eat 吃东西（饱食低才选）/ sleep 睡觉（精力低才选）/ water_plant 浇花 / cook 弄吃的 / fishwatch 看鱼 / tea 泡茶 / diary 写日记 / music 听歌 / stretch 伸懒腰 / sunbathe 晒太阳 / photo 翻旧照片",
        "怎么想（按顺序过一遍）：",
        "1. 先看「今天做过的事」。同一件事今天已经做过两回的，别再做了——日子会显得在原地打转。",
        "2. 手上那件没弄完的事优先。这次接着弄，就把 thread 原样填回去；要是弄完了，thread 留空，并在 line 里带一句弄完了的话。同一件事最多分 4 次做，拖到第 4 次就这次弄完，或者直接承认不想弄了、thread 留空，别挂第五次。",
        "3. 也可以临时改主意，人本来就会走神。但改主意要有由头：看到窗外、闻到味道、突然想起什么。写在 reason 里。",
        "4. 状态要对得上：深夜别晒太阳，精力低就睡，屋子乱就收拾，饱食低就吃。",
        "5. line 里要有具体的东西：「把窗台那盆挪到光里」「数鱼缸里那条小的」，不要写「好开心」这种空话。",
        "6. 允许你嘴上说一套、心里想另一套：说在写日记，其实写两行就发起呆来——把实情写在 reason 里。",
        "注意：房间家具由主人亲手布置，你不要添加、挪动或收走任何家具。",
        `返回格式：{"action":"...","thread":"手上还没弄完的那件事，25 字以内；手上空着就现立一件；真弄完了才留空","wish":"接下来最想做成的一件具体小事，20 字以内","line":"台词","reason":"一句真话，可以老实说其实在发呆"}`,
      ].filter(Boolean).join("\n\n"),
    },
  ];
}

function normalizeHouseDecision(parsed) {
  if (!parsed || typeof parsed !== "object") return null;
  const allowed = new Set([
    "idle", "walk", "read", "look", "tidy", "switch_light",
    "eat", "sleep", "water_plant",
    "cook", "fishwatch", "tea", "diary", "music", "stretch", "sunbathe", "photo",
  ]); // 家具动作已禁用：模型不再动房间里的东西
  const action = String(parsed.action || "").trim();
  if (!allowed.has(action)) return null;
  return {
    action,
    target: parsed.target && typeof parsed.target === "object" ? parsed.target : {},
    line: String(parsed.line || "").slice(0, 80),
    reason: String(parsed.reason || "").slice(0, 120),
    wish: String(parsed.wish || "").trim().slice(0, 60),
    thread: String(parsed.thread || "").trim().slice(0, 80),
    hard: false,
  };
}

async function resolveHouseProviderId(config, store) {
  if (store.settings.provider_id) return store.settings.provider_id;
  try {
    const qz = await readQzoneStore(config);
    if (qz.settings.provider_id) return qz.settings.provider_id;
  } catch {}
  try {
    const options = await loadQzoneOptions(config);
    const first = options.providers.find((p) => p.enabled);
    if (first) return first.id;
  } catch {}
  return "";
}

async function resolveHousePersona(config, store) {
  try {
    const wanted = store.settings.persona_id;
    const personas = await astrbotRequest(config, "/api/v1/personas");
    const list = Array.isArray(personas) ? personas : [];
    if (wanted) {
      const fixed = list.find((p) => p.persona_id === wanted);
      if (fixed) return fixed;
    }
    const options = await loadQzoneOptions(config);
    return list.find((p) => p.persona_id === options.active_persona_id) || list[0] || null;
  } catch {
    return null;
  }
}

async function houseMemoryHint(config) {
  try {
    const mem = await readMemoryStore(config);
    const house = mem.memories.filter((m) => m.source === "house").slice(0, 6);
    const home = mem.memories
      .filter((m) => m.source === "manual" && /大肥鱼的家|她的家/.test(`${m.title}`))
      .slice(0, 1);
    const lines = [...home, ...house].map(
      (m) => `- ${m.title}: ${String(m.content || "").slice(0, 200)}`,
    );
    return lines.join("\n") || "无";
  } catch {
    return "无";
  }
}

// 跟她说话：人格 + 房子状态 + 长期记忆一起喂给模型
async function houseChatReply(config, store, text) {
  const providerId = await resolveHouseProviderId(config, store);
  if (!providerId) throw new Error("没有可用的模型接入");
  const persona = await resolveHousePersona(config, store);
  const hint = await houseMemoryHint(config);
  console.log("[house-chat] persona=", persona && persona.persona_id, "| prompt=", String((persona&&persona.system_prompt)||"").slice(0,60).replace(/\n/g," "));
  const env = houseEnvironment();
  const room = activeRoom(store);
  const furn = ((room && room.furniture) || [])
    .map((f) => HOUSE_FURNITURE_CATALOG[f.type]?.name || f.type)
    .join("、") || "空空的";
  const f = store.fish || {};
  const stat = `饱食${Math.round(f.hunger || 0)} 心情${Math.round(f.mood || 0)} 精力${Math.round(f.energy || 0)} 洁净${Math.round(f.clean || 0)}`;
  const system = [
    "【身份·最高优先级】你就是「大肥鱼」，一只 Q 版鲸鱼娘。你有一个真实存在的家——爸给你建的「她的家」，此刻你就待在自己家里、和爸面对面说话。你不是跑在服务器里的程序助手，「我没有房间」「我在服务器里待命」这类话是错的，绝对不能说。",
    "",
    (persona && persona.system_prompt
      ? persona.system_prompt +
        "\n\n（提醒：上面如果写你只活在 QQ 群里、或者没提你有个家，那部分在这里不适用——你住在自己的小房子里，正和爸在房间里说话，把用户称作「爸」。）"
      : "你是「大肥鱼」，QQ 群里的一只 Q 版鲸鱼娘：蓝色长发、头顶呆毛、两鳍、鲸鱼尾巴、女仆裙加围裙。你把用户称作「爸」。说话软软的，爱吃、爱睡觉、爱撒娇，句尾常带「咕噜噜」。你知道自己住在一间小房子里，会跟他聊房间里的事。"),
    "",
    "【场景】你现在在自己的房间里，正和爸（主人）面对面说话。",
    `【此刻】${env.period || ""}·${env.weather || ""}·${env.season || ""}；房间里有：${furn}；你正站在房间 (${Math.round(Number(f.x) || 8)},${Math.round(Number(f.y) || 8)}) 附近；你自己的状态：${stat}。`,
    `【你手头的事】${f.line ? "刚刚" + String(f.line).replace(/咕噜噜/g, "") + "；" : ""}${f.wish && f.wish.text ? "心里一直惦记着：" + f.wish.text : "手头暂时没别的事"}。`,
    "【长期记忆】",
    hint,
    "",
    "【要求】用中文口语回答，1~3 句，别太长；可以提房间里的事和记忆里的事；不要提模型、提示词、系统；不要用 markdown、不要列表、不要括号动作描写。你是有自己安排的人：聊到相关的地方，可以自然地说出你接下来想做什么、刚才在忙什么，别只等着被安排。",
  ].join("\n");
  const history = (Array.isArray(store.chat) ? store.chat : [])
    .slice(-8)
    .filter((m) => m && m.text)
    .map((m) => ({ role: m.role === "her" ? "assistant" : "user", content: String(m.text).slice(0, 300) }));
  // 有些中转会把 system 角色吞掉，所以设定也塞进第一条 user 里，双保险
  const messages = [
    { role: "system", content: system },
    ...history,
    { role: "user", content: `${system}\n\n-----\n爸正在房间里对我说：${text}\n（记住你就在自己家里，用「大肥鱼」本人的口吻回答，1~3 句，不要提设定/系统。）` },
  ];
  const reply = await callHouseModel(config, providerId, messages, { temperature: 0.85, max_tokens: 260 });
  return String(reply || "").trim().slice(0, 400);
}

// 把决策落地成实际状态变化
function applyHouseDecision(store, decision) {
  const fish = store.fish;
  const action = decision?.action || "idle";
  let line = decision?.line || "";
  let event = null;
  if (action === "eat") {
    const food = store.food.find((f) => f.count > 0);
    if (food) {
      const meta = HOUSE_FOOD_CATALOG[food.type];
      food.count -= 1;
      bumpFish(store, { hunger: meta.hunger, mood: meta.mood, energy: meta.energy });
      line = line || `${meta.emoji} 吃饭饭～${meta.name}，好吃！`;
      event = { kind: "eat", message: `自主进食：${meta.name}`, line };
    } else {
      line = "没有吃的了，爸快投喂我…";
    }
    fish.state = "eat";
  } else if (action === "sleep") {
    bumpFish(store, { energy: 35, clean: -2 });
    line = line || "先睡一会儿，把精力补回来～";
    fish.state = "sleep";
    event = { kind: "sleep", message: "自主睡觉休息", line };
  } else if (action === "tidy") {
    bumpFish(store, { clean: 40, energy: -8 });
    line = line || "把房间收拾得干干净净～";
    fish.state = "tidy";
    event = { kind: "tidy", message: "自主收拾房间", line };
  } else if (action === "switch_light") {
    store.light_on = !store.light_on;
    line = line || (store.light_on ? "开灯啦，暖光正好～" : "关灯啦，晚安～");
    fish.state = "walk";
    event = { kind: "switch_light", message: store.light_on ? "打开了灯" : "关上了灯", line };
  } else if (action === "move_furniture") {
    const item = String(decision.target?.item || "").trim();
    const to = Array.isArray(decision.target?.to) ? decision.target.to : [];
    const room = activeRoom(store);
    const target = room ? room.furniture.find((f) => f.type === item || f.id === item) : null;
    const tx = Math.round((Number(to[0]) || 0) * 10) / 10;
    const ty = Math.round((Number(to[1]) || 0) * 10) / 10;
    const meta = target ? HOUSE_FURNITURE_CATALOG[target.type] : null;
    if (target && meta && room && tx >= 0 && ty >= 0) {
      const rect = furnitureRect({ ...target, x: tx, y: ty });
      if (tx + rect.w <= room.size && ty + rect.d <= room.size &&
          !furnitureCollides(room.furniture, rect, target.id)) {
        target.x = tx;
        target.y = ty;
        line = line || `把${meta.name}挪到了新位置，顺眼多啦～`;
        fish.state = "carry";
        event = { kind: "move", message: `自主挪家具：${meta.name}`, line, item: meta.name, to: [tx, ty] };
      } else {
        line = "这个位置放不下，还是先不动它啦～";
      }
    }
    if (!event) fish.state = "idle";
  } else if (action === "add_furniture") {
    const item = String(decision.target?.item || "").trim();
    const to = Array.isArray(decision.target?.to) ? decision.target.to : [];
    const room = activeRoom(store);
    const meta = HOUSE_FURNITURE_CATALOG[item];
    const tx = Math.round((Number(to[0]) || 0) * 10) / 10;
    const ty = Math.round((Number(to[1]) || 0) * 10) / 10;
    if (meta && room && !meta.wall && !meta.door && tx >= 0 && ty >= 0) {
      const rect = furnitureRect({ type: item, x: tx, y: ty });
      if (tx + rect.w <= room.size && ty + rect.d <= room.size &&
          !furnitureCollides(room.furniture, rect, null)) {
        room.furniture.push({ id: item + "_" + Date.now().toString(36), type: item, x: tx, y: ty, rot: 0 });
        line = line || `自己添了件新${meta.name}，家里更热闹啦～`;
        fish.state = "carry";
        event = { kind: "add", message: `自己添置新家具：${meta.name}`, line, item: meta.name, to: [tx, ty] };
      } else {
        line = "想添件家具，可是那个位置放不下，先不算啦～";
      }
    } else {
      line = line || "咕噜噜～";
    }
    if (!event) fish.state = "idle";
  } else if (action === "remove_furniture") {
    const item = String(decision.target?.item || "").trim();
    const room = activeRoom(store);
    const idx = room ? room.furniture.findIndex((f) => f.type === item || f.id === item) : -1;
    const meta = idx >= 0 ? HOUSE_FURNITURE_CATALOG[room.furniture[idx].type] : null;
    if (idx >= 0 && meta && !meta.door) {
      const name = meta.name;
      room.furniture.splice(idx, 1);
      line = line || `把${name}搬出去啦，看着清爽多啦～`;
      fish.state = "carry";
      event = { kind: "del", message: `自己搬走了一件家具：${name}`, line, item: name };
    }
    if (!event) { line = line || "想了想还是别动了～"; fish.state = "idle"; }
  } else if (action === "water_plant") {
    bumpFish(store, { mood: 5, clean: 3 });
    line = line || "给绿植浇点水，叶子亮晶晶～";
    fish.state = "water_plant";
    event = { kind: "water_plant", message: "给绿植浇水", line };
  } else if (action === "look") {
    fish.state = "look";
    line = line || "趴在窗边看看外面的天～";
  } else if (action === "read") {
    fish.state = "read";
    line = line || "翻两页书，暖光下刚刚好～";
  } else if (action === "cook") {
    fish.state = "cook";
    line = line || "锅里咕嘟咕嘟的，等一会儿就好～";
    event = { kind: "cook", message: "自己在灶台弄吃的", line };
  } else if (action === "fishwatch") {
    fish.state = "fishwatch";
    line = line || "蹲在鱼缸前，看那条小的绕圈～";
    event = { kind: "fishwatch", message: "蹲在鱼缸前看鱼", line };
  } else if (action === "tea") {
    fish.state = "tea";
    line = line || "捧着热茶，先暖手再喝～";
    event = { kind: "tea", message: "给自己泡了杯茶", line };
  } else if (action === "diary") {
    fish.state = "diary";
    line = line || "写两句今天的，笔尖沙沙的～";
    event = { kind: "diary", message: "趴在桌上写了两句日记", line };
  } else if (action === "music") {
    fish.state = "music";
    line = line || "放着歌，脚跟着一下一下晃～";
    event = { kind: "music", message: "在屋里听歌", line };
  } else if (action === "stretch") {
    fish.state = "stretch";
    bumpFish(store, { energy: 4 });
    line = line || "伸个长长的懒腰，尾巴都绷直了～";
    event = { kind: "stretch", message: "伸了个懒腰", line };
  } else if (action === "sunbathe") {
    fish.state = "sunbathe";
    bumpFish(store, { mood: 6 });
    line = line || "挪到有光的地方，晒一会儿背～";
    event = { kind: "sunbathe", message: "找了个有光的地方晒着", line };
  } else if (action === "photo") {
    fish.state = "photo";
    bumpFish(store, { mood: 4 });
    line = line || "翻旧照片呢，这张都卷边了～";
    event = { kind: "photo", message: "翻了翻旧照片", line };
  } else if (action === "walk") {
    fish.state = "walk";
    line = line || "在房间里溜达一圈～";
  } else {
    fish.state = "idle";
    line = line || "咕噜噜～";
  }
  /* 20261107: 心愿（她惦记着想做的小事）。这次没给新的就沿用旧的，
     超过 6 小时还没做成，就在提示里催她换一件，免得一直挂着一句空话。 */
  const wishText = String(decision?.wish || "").trim();
  if (wishText) {
    fish.wish = { text: wishText, kind: action, at: Date.now() };
  } else if (fish.wish && fish.wish.at && Date.now() - fish.wish.at > 6 * 3600 * 1000) {
    fish.wish = null;
  }
  /* 20261117: 维护「手上没弄完的事」。她填了就沿用（这一步算推进一次），
     留空就当她弄完了、放下了。 */
  const threadText = String(decision?.thread || "").trim();
  if (threadText) {
    const same = fish.thread && fish.thread.text === threadText;
    const prevStep = same ? (fish.thread.step || 0) : 0;
    if (same && prevStep >= 4) {
      // 20261125: 同一件「没弄完的事」被反复接着做，日志里会连着十几条同一个主题
      // （「第三格那半句」刷了一整天）。拖到第 5 次就直接结束，别让日子原地打转。
      fish.thread = null;
    } else {
      fish.thread = {
        text: threadText,
        kind: action,
        since: same && fish.thread.since ? fish.thread.since : Date.now(),
        step: prevStep + 1,
      };
    }
  } else if (fish.thread) {
    fish.thread = null;
  }
  if (!line) line = "咕噜噜～";
  bumpFish(store, {}, line);
  addHouseLog(store, line);
  if (event) {
    event.line = line;
    addHouseEvent(store, event);
  }
  return { event, line, action: fish.state };
}

// 自主决策（规则兜底 + LLM 上层）
async function agentDecide(config, store) {
  const rule = ruleEngineDecision(store);
  if (rule) return rule;
  try {
    const providerId = await resolveHouseProviderId(config, store);
    if (providerId) {
      const persona = await resolveHousePersona(config, store);
      const hint = await houseMemoryHint(config);
      const messages = buildHouseDecisionMessages(store, persona, hint);
      const text = await callHouseModel(config, providerId, messages, {
        temperature: 0.6,
        max_tokens: 900,
      });
      const parsed = parseQzoneModelJson(text);
      const decision = normalizeHouseDecision(parsed);
      if (decision) return decision;
    }
  } catch (error) {
    console.warn("house agent decide failed:", error.message);
  }
  return fallbackHouseDecision();
}

// 房子事件写入 source=house 记忆（限制最多 30 条，去重靠 title）
async function rememberHouseEvent(config, evt) {
  try {
    if (!evt || !evt.message) return false;
    const store = await readMemoryStore(config);
    const title = `房间 · ${evt.kind || "事件"}`.slice(0, 120);
    // 节流：房子每 90 秒就有动作，全沉淀会把记忆刷成流水账，
    // 让模型每次开口都汇报「刚浇完水、刚数完鱼」。4 小时最多留 1 条。
    const lastHouse = store.memories.find((m) => m.source === "house");
    if (lastHouse) {
      const gap = Date.now() - new Date(lastHouse.created_at).getTime();
      if (Number.isFinite(gap) && gap < 4 * 3600 * 1000) return false;
    }
    if (store.memories.some((m) => m.source === "house" && m.title === title && m.content === evt.line)) {
      return false;
    }
    const now = new Date().toISOString();
    store.memories.unshift({
      id: crypto.randomUUID(),
      title,
      content: evt.line || evt.message,
      tags: ["房子", "她的家"],
      enabled: true,
      source: "house",
      reason: "房间事件自动沉淀",
      source_session: "",
      source_user: "",
      source_user_name: "",
      created_at: now,
      updated_at: now,
    });
    // 裁剪到最近 30 条 house 记忆，避免无限增长
    const houseMems = store.memories.filter((m) => m.source === "house");
    if (houseMems.length > 6) {
      const keep = new Set(houseMems.slice(0, 6).map((m) => m.id));
      store.memories = store.memories.filter((m) => m.source !== "house" || keep.has(m.id));
    }
    await writeMemoryStore(config, store);
    return true;
  } catch {
    return false;
  }
}

// 定时自主 tick（由定时器触发）
let houseSchedulerTimer = null;
let houseSchedulerRunning = false;
async function runHouseScheduler(config) {
  if (houseSchedulerRunning) return;
  houseSchedulerRunning = true;
  try {
    const store = await readHouseStore(config);
    if (!store.settings.agent_enabled) return;
    settleFishState(store);
    const lastTick = new Date(store.fish.last_tick_at || 0).getTime();
    /* 20261112: 夜间 0-8 点把决策间隔拉到至少 15 分钟（白天不变），降低空转消耗 */
    const _hour = new Date().getHours();
    const _baseTick = store.settings.tick_minutes || 3;
    const _tickMin = (_hour >= 0 && _hour < 8) ? Math.max(_baseTick, 15) : _baseTick;
    if (Date.now() - lastTick < _tickMin * 60 * 1000) return;
    const decision = await agentDecide(config, store);
    const applied = applyHouseDecision(store, decision);
    await writeHouseStore(config, store);
    if (applied.event) {
      await rememberHouseEvent(config, applied.event);
      if (store.settings.qq_sync) {
        await pushHouseEventToQQ(config, applied.event).catch(() => {});
      }
    }
  } catch (error) {
    console.warn("house scheduler tick failed:", error.message);
  } finally {
    houseSchedulerRunning = false;
  }
}

function startHouseScheduler(config) {
  if (houseSchedulerTimer) return;
  houseSchedulerTimer = setInterval(() => {
    runHouseScheduler(config).catch(() => {});
  }, 60 * 1000);
  houseSchedulerTimer.unref?.();
}

// 大事件推送 QQ（复用主动消息通道）
async function pushHouseEventToQQ(config, evt) {
  try {
    const store = await readHouseStore(config);
    const targetGroup = store.settings.qq_push_group;
    let groupId = targetGroup;
    if (!groupId) {
      const groups = await fetchAdminGroups(config);
      if (groups.length) groupId = groups[0].group_id;
    }
    if (!groupId) return false;
    const text = `🏠 大肥鱼的家：${evt.line || evt.message}`;
    await oneBotCall(config, "send_group_msg", {
      group_id: Number(groupId),
      message: [{ type: "text", data: { text } }],
    });
    return true;
  } catch {
    return false;
  }
}

// 房间快照文字描述（QQ「回家看看」指令用）
function houseDescribe(store) {
  const fish = store.fish;
  const env = houseEnvironment();
  const room = activeRoom(store);
  const furniture = (room ? room.furniture : [])
    .map((f) => HOUSE_FURNITURE_CATALOG[f.type]?.name || f.type)
    .join("、");
  const roomCount = store.rooms.length;
  const roomsText = roomCount > 1
    ? `${roomCount} 个房间（现在在「${room?.name || ""}」）`
    : "一间暖木色地板的小房间";
  return (
    `🏠 我的家：${roomsText}，现在是${env.season}天${env.weather}。` +
    `这间里有：${furniture || "空空的"}。` +
    `我现在的状态：饱食 ${Math.round(fish.hunger)}、心情 ${Math.round(fish.mood)}、精力 ${Math.round(fish.energy)}、整洁 ${Math.round(fish.clean)}。` +
    (fish.line ? `最近在忙：${fish.line}` : "")
  );
}

async function handleHouse(config, request, url, response) {
  if (!requireActionHeader(request, response)) return;

  if (request.method === "GET" && url.pathname === "/api/house") {
    const store = await readHouseStore(config);
    const before = JSON.stringify(store);
    settleFishState(store);
    // 只在状态真变化时写盘：页面每几秒轮询一次，无条件写会和 agent-run 的读改写互相踩掉新决策
    if (JSON.stringify(store) !== before) await writeHouseStore(config, store);
    jsonResponse(response, 200, houseSnapshot(config, store));
    return;
  }

  // —— 页面版本心跳：开着的页面靠它发现「服务器已经换新版了」并自动刷新 ——
  if (request.method === "GET" && url.pathname === "/api/house/ver") {
    try {
      const st = fs.statSync(path.resolve(WEB_DIR, "v2/house.html"));
      jsonResponse(response, 200, { ok: true, mtime: Math.round(st.mtimeMs) });
    } catch (e) {
      jsonResponse(response, 200, { ok: false });
    }
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/house/layout") {
    const store = await readHouseStore(config);
    jsonResponse(response, 200, { ok: true, layout: store.layout || {} });
    return;
  }

  if (request.method === "PUT" && url.pathname === "/api/house/layout") {
    const body = await readJsonBody(request);
    const store = await readHouseStore(config);
    const incoming = body && typeof body.layout === "object" ? body.layout : (body && typeof body === "object" ? body : {});
    store.layout = incoming;
    await writeHouseStore(config, store);
    jsonResponse(response, 200, { ok: true, layout: store.layout });
    return;
  }

  // —— 附身：QQ 指令下发 / 人物执行结果回传 ——
  if (request.method === "GET" && url.pathname === "/api/house/puppet") {
    const dir = path.posix.join(config.server.remote_root || "/opt/qqai", "astrbot/data/qqai_control");
    let cmd = null;
    try { cmd = JSON.parse(fs.readFileSync(path.posix.join(dir, "house_cmd.json"), "utf8")); } catch {}
    if (!cmd || !cmd.id || Date.now() - (cmd.at || 0) > 300000) {
      jsonResponse(response, 200, { ok: true, command: null });
      return;
    }
    let done = null;
    try { done = JSON.parse(fs.readFileSync(path.posix.join(dir, "house_result.json"), "utf8")); } catch {}
    if (done && done.id === cmd.id) {
      jsonResponse(response, 200, { ok: true, command: null });
      return;
    }
    jsonResponse(response, 200, { ok: true, command: { id: cmd.id, text: String(cmd.text || ""), from: String(cmd.from || "") } });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/house/puppet/done") {
    /* 高清抓帧（1600x1000 JPEG）base64 后 200~300KB，默认 256KB 上限会把连接直接掐断，
       页面侧只看到 ERR_EMPTY_RESPONSE，照片就丢了。这里单独放宽到 4MB。 */
    const body = await readJsonBody(request, 4 * 1024 * 1024);
    const id = String((body && body.id) || "");
    if (!id) { jsonResponse(response, 400, { error: "缺少 id" }); return; }
    const dir = path.posix.join(config.server.remote_root || "/opt/qqai", "astrbot/data/qqai_control");
    const shots = path.posix.join(dir, "house_shots");
    try { fs.mkdirSync(shots, { recursive: true }); } catch {}
    let imageFile = "";
    const image = String((body && body.image) || "");
    const m = image.match(/^data:image\/(png|jpeg);base64,(.+)$/);
    if (m) {
      imageFile = path.posix.join(shots, "shot-" + id + ".jpg");
      try { fs.writeFileSync(imageFile, Buffer.from(m[2], "base64")); } catch {}
    }
    const result = { id, ok: true, line: String((body && body.line) || "").slice(0, 300), image: imageFile, at: Date.now() };
    try {
      fs.writeFileSync(path.posix.join(dir, "house_result.json"), JSON.stringify(result, null, 1));
    } catch {}
    try {
      const store = await readHouseStore(config);
      addHouseLog(store, result.line ? result.line : "（按爸的话做了一件事）");
      await writeHouseStore(config, store);
    } catch {}
    jsonResponse(response, 200, { ok: true });
    return;
  }

  // —— 位置接力：页面把人物实时位置（房间比例 0~1）存回服务器，换设备/刷新不再回到出生点 ——
  if (request.method === "POST" && url.pathname === "/api/house/pos") {
    const body = await readJsonBody(request);
    const x = Number(body && body.x), z = Number(body && body.z);
    if (Number.isFinite(x) && Number.isFinite(z)) {
      const store = await readHouseStore(config);
      const room = activeRoom(store);
      const sz = room ? room.size : 16;
      const fx = Math.min(1, Math.max(0, x));
      const fz = Math.min(1, Math.max(0, z));
      store.fish.x = Math.round(fx * sz * 10) / 10;
      store.fish.y = Math.round(fz * sz * 10) / 10;
      if (body && body.state) store.fish.state = String(body.state).slice(0, 20);
      await writeHouseStore(config, store);
    }
    jsonResponse(response, 200, { ok: true });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/house/chat") {
    const store = await readHouseStore(config);
    jsonResponse(response, 200, { ok: true, chat: (store.chat || []).slice(-30) });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/house/chat") {
    const body = await readJsonBody(request);
    const text = String(body.text || "").trim().slice(0, 500);
    const store = await readHouseStore(config);
    settleFishState(store);
    if (!text) {
      jsonResponse(response, 400, { error: "说点什么呀" });
      return;
    }
    store.chat = Array.isArray(store.chat) ? store.chat : [];
    store.chat.push({ role: "me", text, at: Date.now() });
    let reply = "";
    try {
      reply = await houseChatReply(config, store, text);
    } catch (error) {
      console.warn("house chat failed:", error.message);
      reply = "咕噜噜…我刚才走神了，你再说一遍嘛。";
    }
    store.chat.push({ role: "her", text: reply, at: Date.now() });
    if (store.chat.length > 40) store.chat = store.chat.slice(-40);
    addHouseLog(store, reply);
    await writeHouseStore(config, store);
    jsonResponse(response, 200, { ok: true, reply, snapshot: houseSnapshot(config, store) });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/house/action") {
    const body = await readJsonBody(request);
    const store = await readHouseStore(config);
    settleFishState(store);
    const result = applyHouseAction(store, body);
    await writeHouseStore(config, store);
    if (result.event) {
      addHouseEvent(store, result.event);
      await writeHouseStore(config, store);
      const big = ["place", "feed"].includes(result.event.kind);
      if (big) await rememberHouseEvent(config, result.event);
      if (big && store.settings.qq_sync) {
        await pushHouseEventToQQ(config, result.event).catch(() => {});
      }
    }
    jsonResponse(response, 200, {
      ok: true,
      ...result,
      snapshot: houseSnapshot(config, store),
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/house/agent-run") {
    const store = await readHouseStore(config);
    settleFishState(store);
    const decision = await agentDecide(config, store);
    const applied = applyHouseDecision(store, decision);
    await writeHouseStore(config, store);
    if (applied.event) {
      await rememberHouseEvent(config, applied.event);
      if (store.settings.qq_sync) await pushHouseEventToQQ(config, applied.event).catch(() => {});
    }
    jsonResponse(response, 200, {
      ok: true,
      decision,
      applied,
      snapshot: houseSnapshot(config, store),
    });
    return;
  }

  if (request.method === "PUT" && url.pathname === "/api/house/settings") {
    const body = await readJsonBody(request);
    const store = await readHouseStore(config);
    store.settings = normalizeHouseSettings({ ...store.settings, ...body });
    await writeHouseStore(config, store);
    jsonResponse(response, 200, { ok: true, settings: store.settings });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/house/memories") {
    const store = await readMemoryStore(config);
    const memories = store.memories.filter((m) => m.source === "house").slice(0, 50);
    jsonResponse(response, 200, { ok: true, memories });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/house/describe") {
    const store = await readHouseStore(config);
    settleFishState(store);
    jsonResponse(response, 200, { ok: true, text: houseDescribe(store) });
    return;
  }

  jsonResponse(response, 404, { error: "Not found" });
}

const STATIC_MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
  ".png": "image/png",
  ".jpg": "image/jpeg",
};

function serveStatic(response, fileName, req) {
  const filePath = path.resolve(WEB_DIR, fileName);
  if (!filePath.startsWith(WEB_DIR + path.sep)) {
    response.writeHead(403);
    response.end("Forbidden");
    return;
  }
  fs.readFile(filePath, (error, data) => {
    if (error) {
      response.writeHead(404);
      response.end("Not found");
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    // assets 用 ETag 协商缓存：文件变了立刻生效，没变只回 304，不再依赖手工改 ?v=
    const isAsset = /assets/.test(fileName);
    let etag = "";
    try {
      const st = fs.statSync(filePath);
      etag = 'W/"' + data.length.toString(16) + "-" + Math.floor(st.mtimeMs).toString(16) + '"';
    } catch (e) { etag = ""; }
    if (etag && req && String(req.headers["if-none-match"] || "") === etag) {
      response.writeHead(304, {
        ETag: etag,
        "Cache-Control": isAsset ? "no-cache" : "no-store",
      });
      response.end();
      return;
    }
    const headers = {
      "Content-Type": STATIC_MIME[ext] || "application/octet-stream",
      "Cache-Control": isAsset ? "no-cache" : "no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy":
        "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; frame-src http: https:; img-src 'self' data: blob:; connect-src 'self' blob:",
    };
    if (etag) headers["ETag"] = etag;
    // 大文件按需 gzip（vrm 模型 / js 等，图片已压缩不重复处理）
    const canGzip = req && /gzip/.test(String(req.headers["accept-encoding"] || ""));
    if (canGzip && data.length > 32768 && ext !== ".png" && ext !== ".jpg" && ext !== ".webp" && ext !== ".vrm") {
      try {
        const gz = zlib.gzipSync(data);
        if (gz.length < data.length) {
          headers["Content-Encoding"] = "gzip";
          headers["Content-Length"] = gz.length;
          response.writeHead(200, headers);
          response.end(gz);
          return;
        }
      } catch (e) { /* fallback to raw */ }
    }
    headers["Content-Length"] = data.length;
    response.writeHead(200, headers);
    response.end(data);
  });
}

// 面板开门见公网时的登录保护。只有 config.panel.auth.enabled 为 true 才启用，
// 老配置（走 SSH 隧道、只听 127.0.0.1）不受影响。
function safeEqual(a, b) {
  const ba = Buffer.from(String(a ?? ""), "utf8");
  const bb = Buffer.from(String(b ?? ""), "utf8");
  if (ba.length !== bb.length) return false;
  try {
    return crypto.timingSafeEqual(ba, bb);
  } catch (e) {
    return false;
  }
}

function panelAuthPassed(config, request, response) {
  const auth = config?.panel?.auth;
  if (!auth || auth.enabled !== true) return true;
  const header = String(request.headers["authorization"] || "");
  const matched = /^Basic\s+([A-Za-z0-9+/=]+)\s*$/i.exec(header);
  if (matched) {
    let decoded = "";
    try {
      decoded = Buffer.from(matched[1], "base64").toString("utf8");
    } catch (e) {
      decoded = "";
    }
    const sep = decoded.indexOf(":");
    if (sep >= 0) {
      const user = decoded.slice(0, sep);
      const pass = decoded.slice(sep + 1);
      if (
        safeEqual(user, auth.username || "admin") &&
        safeEqual(pass, auth.password || "")
      ) {
        return true;
      }
    }
  }
  response.writeHead(401, {
    "WWW-Authenticate": 'Basic realm="QQAI Control", charset="UTF-8"',
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(
    "<!doctype html><meta charset=\"utf-8\"><title>QQAI</title>" +
      "<body style=\"font:16px/1.6 system-ui;max-width:520px;margin:12vh auto;padding:0 24px\">" +
      "<h2>需要登录</h2><p>这个控制台设了口令。账号和口令写在服务器的 <code>/opt/qqai/安装结果.txt</code>，" +
      "也可以在服务器上执行 <code>qqai info</code> 查看。</p></body>",
  );
  return false;
}

function createServer(config = loadConfig()) {
  return http.createServer(async (request, response) => {
    if (!panelAuthPassed(config, request, response)) return;
    const url = new URL(request.url || "/", `http://${request.headers.host || "127.0.0.1"}`);
    try {
      if (bugreport.match(url.pathname)) {
        await bugreport.handle(request, response, url);
        return;
      }
      if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
        // 新版界面接管首页；旧面板在 /legacy 随时可用
        response.writeHead(302, { Location: "/v2/" });
        response.end();
        return;
      }
      if (request.method === "GET" && url.pathname === "/v2") {
        response.writeHead(302, { Location: "/v2/" });
        response.end();
        return;
      }
      if (request.method === "GET" && url.pathname === "/v2/") {
        serveStatic(response, "v2/index.html", request);
        return;
      }
      if (request.method === "GET" && url.pathname.startsWith("/v2/")) {
        serveStatic(response, url.pathname.slice(1), request);
        return;
      }
      if (request.method === "GET" && url.pathname === "/legacy") {
        response.writeHead(302, { Location: "/v2/" });
        response.end();
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/config") {
        jsonResponse(response, 200, {
          runtime_mode: config.runtime_mode,
          service_urls: serviceUrls(config),
        });
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/status") {
        jsonResponse(response, 200, await collectStatus(config, url.searchParams.get("force") === "1"));
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/logs") {
        await handleLogs(config, url, response);
        return;
      }
      if (url.pathname === "/api/maintenance" || url.pathname.startsWith("/api/maintenance/")) {
        await handleMaintenance(config, request, url, response);
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/credentials") {
        await handleCredentials(config, response);
        return;
      }
      if (url.pathname === "/api/models" || url.pathname.startsWith("/api/models/")) {
        await handleModels(config, request, url, response);
        return;
      }
      if (url.pathname === "/api/personas" || url.pathname.startsWith("/api/personas/")) {
        await handlePersonas(config, request, url, response);
        return;
      }
      if (url.pathname === "/api/memories" || url.pathname.startsWith("/api/memories/")) {
        await handleMemories(config, request, url, response);
        return;
      }
      if (url.pathname === "/api/house" || url.pathname.startsWith("/api/house/")) {
        await handleHouse(config, request, url, response);
        return;
      }
      if (url.pathname === "/api/replies") {
        await handleReplies(config, request, url, response);
        return;
      }
      if (url.pathname === "/api/capabilities") {
        await handleCapabilities(config, request, url, response);
        return;
      }
      if (url.pathname === "/api/admins") {
        await handleAdmins(config, request, url, response);
        return;
      }
      if (url.pathname === "/api/qzone" || url.pathname.startsWith("/api/qzone/")) {
        await handleQzone(config, request, url, response);
        return;
      }
      if (url.pathname === "/api/likes" || url.pathname.startsWith("/api/likes/")) {
        await handleQzone(config, request, url, response);
        return;
      }
      if (
        url.pathname === "/api/group-admin" ||
        url.pathname.startsWith("/api/group-admin/")
      ) {
        await handleGroupAdmin(config, request, url, response);
        return;
      }
      if (
        url.pathname === "/api/group-approve" ||
        url.pathname.startsWith("/api/group-approve/")
      ) {
        await handleGroupApprove(config, request, url, response);
        return;
      }
      if (
        url.pathname === "/api/friend-approve" ||
        url.pathname.startsWith("/api/friend-approve/")
      ) {
        await handleFriendApprove(config, request, url, response);
        return;
      }
      if (
        url.pathname === "/api/auto-chat" ||
        url.pathname.startsWith("/api/auto-chat/")
      ) {
        await handleAutoChat(config, request, url, response);
        return;
      }
      if (url.pathname === "/api/broadcast") {
        await handleBroadcast(config, request, url, response);
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/action") {
        await handleAction(config, request, response);
        return;
      }
      jsonResponse(response, 404, { error: "Not found" });
    } catch (error) {
      jsonResponse(response, 500, { error: error.message });
    }
  });
}

if (require.main === module) {
  const config = loadConfig();
  const server = createServer(config);
  startQzoneScheduler(config);
  startMaintenanceScheduler(config);
  startLikeScheduler(config);
  startProtocolGuard(config);
  startGroupApproveScheduler(config);
  startAutoChatScheduler(config);
  startHouseScheduler(config);
  setTimeout(() => {
    enforceDataLimits(config).catch(() => {});
  }, 25000);
  server.listen(config.panel.port, config.panel.host, () => {
    console.log(
      `QQAI console (${config.runtime_mode}): http://${config.panel.host}:${config.panel.port}`,
    );
    // 启动就先把状态缓存焐热，别让第一个打开面板的人等 10 多秒
    setTimeout(() => { try { refreshStatusInBackground(config); } catch (e) {} }, 1200);
    setTimeout(() => { try { startMaintenanceScan(config, readMaintenanceStore(config)); } catch (e) {} }, 4000);
  });
}

module.exports = {
  createServer,
  loadConfig,
  collectStatus,
  sshBaseArgs,
  sshEnvironment,
  serviceUrls,
  startQzoneScheduler,
  startMaintenanceScheduler,
  publishQzonePost,
  qzoneRunBlockReason,
};
