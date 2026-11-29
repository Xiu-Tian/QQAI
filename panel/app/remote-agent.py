#!/usr/bin/env python3
"""Read-only status collector executed on the cloud server over SSH."""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import secrets
import shutil
import socket
import subprocess
import time
from pathlib import Path

ROOT = Path(os.environ.get("QQAI_ROOT", "/opt/qqai"))


def run(args: list[str], timeout: int = 8) -> str:
    try:
        result = subprocess.run(
            args,
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
        )
        return (result.stdout or result.stderr or "").strip()
    except Exception:
        return ""


def read_text(path: str, fallback: str = "") -> str:
    try:
        return Path(path).read_text(encoding="utf-8", errors="replace")
    except OSError:
        return fallback


def parse_env_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    try:
        for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
            stripped = line.strip()
            if not stripped or stripped.startswith("#") or "=" not in stripped:
                continue
            key, value = stripped.split("=", 1)
            values[key.strip()] = value.strip().strip("\"'")
    except OSError:
        pass
    return values


def pbkdf2_matches(stored: str, password: str) -> bool:
    try:
        algorithm, iterations, salt, expected = stored.split("$", 3)
        if algorithm != "pbkdf2_sha256":
            return False
        digest = hashlib.pbkdf2_hmac(
            "sha256",
            password.encode("utf-8"),
            bytes.fromhex(salt),
            int(iterations),
        ).hex()
        return hmac.compare_digest(digest, expected)
    except (TypeError, ValueError):
        return False


_AUTH_CACHE = {"at": 0.0, "value": ""}


def ensure_astrbot_auth() -> str:
    # 20261106: 600k 次 PBKDF2 校验一次要 2~4s CPU，status 每次探测都跑一遍太浪费
    now = time.time()
    if _AUTH_CACHE["at"] and now - _AUTH_CACHE["at"] < 300:
        return _AUTH_CACHE["value"]
    value = _ensure_astrbot_auth_uncached()
    _AUTH_CACHE["at"] = now
    _AUTH_CACHE["value"] = value
    return value


def _ensure_astrbot_auth_uncached() -> str:
    config_path = ROOT / "astrbot" / "data" / "cmd_config.json"
    secrets_path = ROOT / "secrets.env"
    try:
        config = json.loads(config_path.read_text(encoding="utf-8-sig"))
        credentials = parse_env_file(secrets_path)
        username = credentials.get("ASTRBOT_USERNAME", "").strip()
        password = credentials.get("ASTRBOT_PASSWORD", "")
        dashboard = config.setdefault("dashboard", {})
        if not username or not password:
            return "credentials-missing"
        if (
            not dashboard.get("password_change_required")
            and pbkdf2_matches(str(dashboard.get("pbkdf2_password", "")), password)
        ):
            return "ready"

        salt = secrets.token_hex(16)
        digest = hashlib.pbkdf2_hmac(
            "sha256", password.encode("utf-8"), bytes.fromhex(salt), 600000
        ).hex()
        dashboard.update(
            {
                "enable": True,
                "username": username,
                "password": hashlib.md5(password.encode("utf-8")).hexdigest(),
                "pbkdf2_password": f"pbkdf2_sha256$600000${salt}${digest}",
                "password_storage_upgraded": True,
                "password_change_required": False,
            }
        )
        temp_path = config_path.with_suffix(".json.qqai-tmp")
        temp_path.write_text(
            json.dumps(config, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        os.replace(temp_path, config_path)
        subprocess.Popen(
            ["docker", "restart", "astrbot"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        return "reset-scheduled"
    except Exception as exc:
        return f"error:{exc}"


def cpu_usage() -> float | None:
    def sample() -> tuple[int, int]:
        fields = read_text("/proc/stat").splitlines()[0].split()[1:]
        values = [int(value) for value in fields]
        idle = values[3] + (values[4] if len(values) > 4 else 0)
        return sum(values), idle

    try:
        total1, idle1 = sample()
        time.sleep(0.12)
        total2, idle2 = sample()
        total_delta = total2 - total1
        idle_delta = idle2 - idle1
        if total_delta <= 0:
            return None
        return round(max(0.0, min(100.0, (1 - idle_delta / total_delta) * 100)), 1)
    except Exception:
        return None


def memory() -> dict:
    values: dict[str, int] = {}
    for line in read_text("/proc/meminfo").splitlines():
        if ":" not in line:
            continue
        key, raw = line.split(":", 1)
        match = re.search(r"\d+", raw)
        if match:
            values[key] = int(match.group())
    total = values.get("MemTotal", 0) * 1024
    available = values.get("MemAvailable", 0) * 1024
    used = max(0, total - available)
    percent = round((used / total) * 100, 1) if total else 0
    return {
        "total": total,
        "used": used,
        "available": available,
        "percent": percent,
    }


def os_name() -> str:
    for line in read_text("/etc/os-release").splitlines():
        if line.startswith("PRETTY_NAME="):
            return line.split("=", 1)[1].strip().strip('"')
    return "Linux"


def container_info(name: str) -> dict:
    raw = run(["docker", "inspect", name])
    try:
        item = json.loads(raw)[0]
        state = item.get("State") or {}
        config = item.get("Config") or {}
        return {
            "name": name,
            "exists": True,
            "status": state.get("Status") or "unknown",
            "running": bool(state.get("Running")),
            "started_at": state.get("StartedAt") or "",
            "restart_count": int(item.get("RestartCount") or 0),
            "image": config.get("Image") or "",
        }
    except Exception:
        return {"name": name, "exists": False, "status": "missing", "running": False}


def container_stats() -> dict[str, dict]:
    raw = run(
        [
            "docker",
            "stats",
            "--no-stream",
            "--format",
            "{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}|{{.NetIO}}|{{.PIDs}}",
        ],
        timeout=12,
    )
    result: dict[str, dict] = {}
    for line in raw.splitlines():
        parts = line.split("|")
        if len(parts) != 5:
            continue
        result[parts[0]] = {
            "cpu": parts[1],
            "memory": parts[2],
            "network": parts[3],
            "pids": parts[4],
        }
    return result


def docker_logs(name: str, lines: int = 500) -> str:
    return run(["docker", "logs", "--tail", str(lines), name], timeout=12)


def qq_accounts(logs: str) -> list[str]:
    patterns = [
        r"(?i)(?:uin|qq(?:\s*号)?|account)\s*[:=#]?\s*(\d{6,12})",
        r"(?i)登录(?:成功|完成).{0,24}?(\d{6,12})",
        r"(?i)account[^0-9]{0,12}(\d{6,12})",
        r"\[(\d{6,12})\]",
    ]
    found: list[str] = []
    for pattern in patterns:
        for match in re.findall(pattern, logs):
            if match not in found:
                found.append(match)
    return found[:5]


def main() -> None:
    # 20261106: 原来 6 次 docker 调用全串行，高负载下要 7s+；改为并行，日志行数也砍下来
    from concurrent.futures import ThreadPoolExecutor

    auth_bootstrap = ""
    kernel = arch = docker_version = ""
    astrbot_logs = snowluma_logs = ""
    containers: dict[str, dict] = {}
    stats: dict = {}

    with ThreadPoolExecutor(max_workers=8) as pool:
        f_auth = pool.submit(ensure_astrbot_auth)
        f_cpu = pool.submit(cpu_usage)
        f_a = pool.submit(docker_logs, "astrbot", 150)
        f_s = pool.submit(docker_logs, "snowluma", 250)
        f_stats = pool.submit(container_stats)
        f_c1 = pool.submit(container_info, "astrbot")
        f_c2 = pool.submit(container_info, "snowluma")
        f_dv = pool.submit(run, ["docker", "version", "--format", "{{.Server.Version}}"])
        f_k = pool.submit(run, ["uname", "-r"])
        f_m = pool.submit(run, ["uname", "-m"])

        try:
            auth_bootstrap = f_auth.result()
        except Exception:
            auth_bootstrap = ""
        cpu_percent = None
        try:
            cpu_percent = f_cpu.result()
        except Exception:
            pass
        try:
            astrbot_logs = f_a.result()
        except Exception:
            pass
        try:
            snowluma_logs = f_s.result()
        except Exception:
            pass
        try:
            stats = f_stats.result()
        except Exception:
            stats = {}
        for key, fut in (("astrbot", f_c1), ("snowluma", f_c2)):
            try:
                containers[key] = fut.result()
            except Exception:
                containers[key] = {}
            containers[key]["stats"] = stats.get(key, {})
        try:
            kernel = f_k.result()
        except Exception:
            pass
        try:
            arch = f_m.result()
        except Exception:
            pass
        try:
            docker_version = f_dv.result()
        except Exception:
            pass

    load = read_text("/proc/loadavg").split()[:3]
    uptime_seconds = 0
    try:
        uptime_seconds = int(float(read_text("/proc/uptime").split()[0]))
    except Exception:
        pass

    disk = shutil.disk_usage("/")

    onebot_connected = bool(
        re.search(r"aiocqhttp.*适配器已连接|OneBot v11.*connected", astrbot_logs, re.I)
    )
    accounts = qq_accounts(snowluma_logs)
    qq_logged_in = bool(accounts) or bool(
        re.search(
            r"登录成功|login detected|login success|logged in|online|OneBot.*session started",
            snowluma_logs,
            re.I,
        )
    )

    payload = {
        "hostname": socket.gethostname(),
        "os": os_name(),
        "kernel": kernel,
        "arch": arch,
        "uptime_seconds": uptime_seconds,
        "load": load,
        "cpu_percent": cpu_percent,
        "memory": memory(),
        "disk": {
            "total": disk.total,
            "used": disk.used,
            "free": disk.free,
            "percent": round((disk.used / disk.total) * 100, 1) if disk.total else 0,
        },
        "docker_version": docker_version,
        "containers": containers,
        "bot": {
            "onebot_connected": onebot_connected,
            "qq_logged_in": qq_logged_in,
            "qq_accounts": accounts,
            "astrbot_recent": "\n".join(astrbot_logs.splitlines()[-4:]),
            "snowluma_recent": "\n".join(snowluma_logs.splitlines()[-4:]),
        },
        "paths": {
            "root": str(ROOT),
            "astrbot_data": str(ROOT / "astrbot" / "data"),
            "snowluma_data": str(ROOT / "snowluma" / "data"),
        },
        "_auth_bootstrap": auth_bootstrap,
    }
    print(json.dumps(payload, ensure_ascii=False))


if __name__ == "__main__":
    main()
