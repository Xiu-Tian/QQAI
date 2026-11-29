#!/usr/bin/env python3
"""Whitelisted maintenance scanner and cleaner for the QQAI server."""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import time
from pathlib import Path

ROOT = Path(os.environ.get("QQAI_ROOT", "/opt/qqai")).resolve(strict=False)
TEMP_DIR = ROOT / "astrbot" / "data" / "temp"
SNOWLUMA_LOG_DIR = ROOT / "snowluma" / "data" / "logs"
DOCKER_LOG_ROOT = Path("/var/lib/docker/containers").resolve(strict=False)
CONTAINERS = ("astrbot", "snowluma")

# 备份文件（*.bak / *.bak.<时间戳>）统一在整棵 ROOT 下扫描，
# 但补丁目录、临时目录、日志目录各自有独立策略，不重复计入。
BACKUP_ROOT = ROOT
BACKUP_EXCLUDE_DIRS = {
    (ROOT / "patches").resolve(strict=False),
    (ROOT / "astrbot" / "data" / "temp").resolve(strict=False),
    (ROOT / "snowluma" / "data" / "logs").resolve(strict=False),
    (ROOT / "panel" / "node_modules").resolve(strict=False),
}


def is_backup_name(name: str) -> bool:
    """匹配 a.json.bak、a.json.bak.20261025 这类部署备份。"""
    return ".bak" in name.lower()


def run(args: list[str], timeout: int = 12) -> str:
    try:
        result = subprocess.run(
            args,
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
        )
        return (result.stdout or "").strip()
    except Exception:
        return ""


def path_within(path: Path, root: Path) -> bool:
    try:
        path.resolve(strict=False).relative_to(root.resolve(strict=False))
        return True
    except (OSError, ValueError):
        return False


def iter_files(base: Path, suffixes: set[str] | None = None):
    if not base.is_dir():
        return
    for current_root, dir_names, file_names in os.walk(base, followlinks=False):
        current = Path(current_root)
        dir_names[:] = [
            name
            for name in dir_names
            if not (current / name).is_symlink()
            and path_within(current / name, base)
        ]
        for file_name in file_names:
            file_path = current / file_name
            if file_path.is_symlink() or not path_within(file_path, base):
                continue
            if suffixes and file_path.suffix.lower() not in suffixes:
                continue
            try:
                stat = file_path.stat()
            except OSError:
                continue
            if not file_path.is_file():
                continue
            yield file_path, stat.st_mtime, stat.st_size


def iter_backup_files(base: Path):
    if not base.is_dir():
        return
    for current_root, dir_names, file_names in os.walk(base, followlinks=False):
        current = Path(current_root)
        dir_names[:] = [
            name
            for name in dir_names
            if not (current / name).is_symlink()
            and path_within(current / name, base)
            and (current / name).resolve(strict=False) not in BACKUP_EXCLUDE_DIRS
        ]
        for file_name in file_names:
            if not is_backup_name(file_name):
                continue
            file_path = current / file_name
            if file_path.is_symlink() or not path_within(file_path, base):
                continue
            try:
                stat = file_path.stat()
            except OSError:
                continue
            if not file_path.is_file():
                continue
            yield file_path, stat.st_mtime, stat.st_size


def backup_snapshot(retention_days: int) -> dict:
    cutoff = time.time() - retention_days * 86400
    total_bytes = 0
    total_files = 0
    expired_bytes = 0
    expired_files = 0
    for _, modified_at, size in iter_backup_files(BACKUP_ROOT):
        total_files += 1
        total_bytes += size
        if modified_at < cutoff:
            expired_files += 1
            expired_bytes += size
    return {
        "path": str(BACKUP_ROOT),
        "exists": BACKUP_ROOT.is_dir(),
        "total_bytes": total_bytes,
        "total_files": total_files,
        "expired_bytes": expired_bytes,
        "expired_files": expired_files,
        "retention_days": retention_days,
    }


def clean_backups(retention_days: int) -> dict:
    cutoff = time.time() - retention_days * 86400
    deleted_files = 0
    deleted_bytes = 0
    errors = []
    for file_path, modified_at, size in list(iter_backup_files(BACKUP_ROOT)):
        if modified_at >= cutoff:
            continue
        try:
            if file_path.is_symlink() or not path_within(file_path, BACKUP_ROOT):
                continue
            file_path.unlink()
            deleted_files += 1
            deleted_bytes += size
        except OSError as exc:
            errors.append(f"{file_path.name}: {exc}")
    return {
        "deleted_files": deleted_files,
        "deleted_bytes": deleted_bytes,
        "errors": errors,
    }


def directory_snapshot(
    base: Path,
    retention_days: int,
    suffixes: set[str] | None = None,
) -> dict:
    now = time.time()
    cutoff = now - retention_days * 86400
    total_bytes = 0
    total_files = 0
    expired_bytes = 0
    expired_files = 0
    for _, modified_at, size in iter_files(base, suffixes):
        total_files += 1
        total_bytes += size
        if modified_at < cutoff:
            expired_files += 1
            expired_bytes += size
    return {
        "path": str(base),
        "exists": base.is_dir(),
        "total_bytes": total_bytes,
        "total_files": total_files,
        "expired_bytes": expired_bytes,
        "expired_files": expired_files,
        "retention_days": retention_days,
    }


def docker_log_snapshot() -> dict:
    files = []
    errors = []
    for container in CONTAINERS:
        raw_path = run(
            ["docker", "inspect", "--format", "{{.LogPath}}", container],
            timeout=8,
        )
        if not raw_path:
            errors.append(f"{container}: log path unavailable")
            continue
        log_path = Path(raw_path)
        if not path_within(log_path, DOCKER_LOG_ROOT):
            errors.append(f"{container}: log path rejected")
            continue
        try:
            size = log_path.stat().st_size if log_path.is_file() else 0
        except OSError:
            size = 0
        files.append(
            {
                "container": container,
                "path": str(log_path),
                "bytes": size,
            }
        )
    return {
        "exists": any(item["bytes"] > 0 for item in files),
        "total_bytes": sum(item["bytes"] for item in files),
        "files": files,
        "errors": errors,
        "manual_only": True,
    }


def clean_directory(
    base: Path,
    retention_days: int,
    suffixes: set[str] | None = None,
) -> dict:
    cutoff = time.time() - retention_days * 86400
    deleted_files = 0
    deleted_bytes = 0
    errors = []
    for file_path, modified_at, size in list(iter_files(base, suffixes)):
        if modified_at >= cutoff:
            continue
        try:
            if file_path.is_symlink() or not path_within(file_path, base):
                continue
            file_path.unlink()
            deleted_files += 1
            deleted_bytes += size
        except OSError as exc:
            errors.append(f"{file_path.name}: {exc}")

    if base.is_dir():
        for current_root, dir_names, _ in os.walk(base, topdown=False, followlinks=False):
            current = Path(current_root)
            for name in dir_names:
                directory = current / name
                if directory == base or directory.is_symlink():
                    continue
                try:
                    directory.rmdir()
                except OSError:
                    pass
    return {
        "deleted_files": deleted_files,
        "deleted_bytes": deleted_bytes,
        "errors": errors,
    }


def clean_docker_logs() -> dict:
    deleted_files = 0
    deleted_bytes = 0
    errors = []
    snapshot = docker_log_snapshot()
    for item in snapshot["files"]:
        log_path = Path(item["path"])
        try:
            if not path_within(log_path, DOCKER_LOG_ROOT) or not log_path.is_file():
                continue
            size = log_path.stat().st_size
            with log_path.open("r+b") as handle:
                handle.truncate(0)
            deleted_files += 1
            deleted_bytes += size
        except OSError as exc:
            errors.append(f"{item['container']}: {exc}")
    return {
        "deleted_files": deleted_files,
        "deleted_bytes": deleted_bytes,
        "errors": errors,
    }


def scan(
    temp_retention_days: int,
    log_retention_days: int,
    backup_retention_days: int,
) -> dict:
    disk = shutil.disk_usage(ROOT)
    temp = directory_snapshot(TEMP_DIR, temp_retention_days)
    snowluma_logs = directory_snapshot(
        SNOWLUMA_LOG_DIR,
        log_retention_days,
        {".log"},
    )
    backups = backup_snapshot(backup_retention_days)
    docker_logs = docker_log_snapshot()
    return {
        "ok": True,
        "scanned_at": int(time.time()),
        "disk": {
            "total": disk.total,
            "used": disk.used,
            "free": disk.free,
            "percent": round((disk.used / disk.total) * 100, 1) if disk.total else 0,
        },
        "categories": {
            "temp": temp,
            "snowluma_logs": snowluma_logs,
            "backups": backups,
            "docker_logs": docker_logs,
        },
        "safe_reclaim_bytes": (
            temp["expired_bytes"]
            + snowluma_logs["expired_bytes"]
            + backups["expired_bytes"]
        ),
        "safe_reclaim_files": (
            temp["expired_files"]
            + snowluma_logs["expired_files"]
            + backups["expired_files"]
        ),
    }


def cleanup(args: argparse.Namespace) -> dict:
    categories = {}
    if args.clean_temp:
        categories["temp"] = clean_directory(
            TEMP_DIR,
            args.temp_retention_days,
        )
    if args.clean_snowluma_logs:
        categories["snowluma_logs"] = clean_directory(
            SNOWLUMA_LOG_DIR,
            args.log_retention_days,
            {".log"},
        )
    if args.clean_backups:
        categories["backups"] = clean_backups(args.backup_retention_days)
    if args.clean_docker_logs:
        categories["docker_logs"] = clean_docker_logs()

    deleted_bytes = sum(item["deleted_bytes"] for item in categories.values())
    deleted_files = sum(item["deleted_files"] for item in categories.values())
    errors = [
        error
        for item in categories.values()
        for error in item.get("errors", [])
    ]
    return {
        "ok": not errors,
        "action": "cleanup",
        "cleaned_at": int(time.time()),
        "deleted_bytes": deleted_bytes,
        "deleted_files": deleted_files,
        "categories": categories,
        "errors": errors[:20],
    }


def parser() -> argparse.ArgumentParser:
    root = argparse.ArgumentParser()
    subparsers = root.add_subparsers(dest="command", required=True)

    scan_parser = subparsers.add_parser("scan")
    scan_parser.add_argument("--temp-retention-days", type=int, default=7)
    scan_parser.add_argument("--log-retention-days", type=int, default=14)
    scan_parser.add_argument("--backup-retention-days", type=int, default=14)

    clean_parser = subparsers.add_parser("cleanup")
    clean_parser.add_argument("--temp-retention-days", type=int, default=7)
    clean_parser.add_argument("--log-retention-days", type=int, default=14)
    clean_parser.add_argument("--backup-retention-days", type=int, default=14)
    clean_parser.add_argument("--clean-temp", action="store_true")
    clean_parser.add_argument("--clean-snowluma-logs", action="store_true")
    clean_parser.add_argument("--clean-backups", action="store_true")
    clean_parser.add_argument("--clean-docker-logs", action="store_true")
    return root


def main() -> None:
    args = parser().parse_args()
    args.temp_retention_days = max(1, min(30, args.temp_retention_days))
    args.log_retention_days = max(1, min(90, args.log_retention_days))
    args.backup_retention_days = max(1, min(365, args.backup_retention_days))
    if args.command == "scan":
        payload = scan(
            args.temp_retention_days,
            args.log_retention_days,
            args.backup_retention_days,
        )
    else:
        payload = cleanup(args)
    print(json.dumps(payload, ensure_ascii=False))


if __name__ == "__main__":
    main()
