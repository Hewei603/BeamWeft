"""Device-bound BeamWeft licenses. Only the issuing office has the signing key."""
import base64
from datetime import date, datetime, timezone
from functools import lru_cache
import hashlib
import hmac
import secrets
from .local_secrets import protect, unprotect
import json
import os
from pathlib import Path
import platform
import re
import subprocess
import sqlite3
from contextlib import closing

from . import license_edition as edition

PRODUCTS = {"desktop", "toolkit"}
DEVICE_PATTERN = re.compile(r"BW1-[0-9a-f]{64}")
DOMAIN = b"BeamWeft signed commercial entitlement v1\x00"
MAX_LICENSE_SIZE = 16384


class LicenseError(ValueError):
    def __init__(self, reason, message):
        super().__init__(message)
        self.reason = reason


def signed_bytes(payload):
    text = json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
    return DOMAIN + text.encode("utf-8")


@lru_cache(maxsize=1)
def device_request():
    """A privacy-preserving digest. Commercial releases never transmit the hardware identifier."""
    try:
        system = platform.system()
        if system == "Windows":
            import winreg
            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Cryptography",
                                0, winreg.KEY_READ | winreg.KEY_WOW64_64KEY) as handle:
                identifier = winreg.QueryValueEx(handle, "MachineGuid")[0]
        elif system == "Darwin":
            result = subprocess.run(["/usr/sbin/ioreg", "-rd1", "-c", "IOPlatformExpertDevice"],
                                    check=True, capture_output=True, timeout=8)
            match = re.search(rb'"IOPlatformUUID"\s*=\s*"([^"]+)"', result.stdout)
            identifier = match.group(1).decode("ascii") if match else ""
        else:
            identifier = Path("/etc/machine-id").read_text(encoding="ascii")
        identifier = identifier.strip().lower()
        if not re.fullmatch(r"[a-f0-9-]{32,36}", identifier):
            raise ValueError("Invalid device identifier")
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        raise LicenseError("device_unavailable", "无法读取本机设备标识。请在安装 BeamWeft 的系统本机运行，并核对系统设备标识是否可读。") from exc
    return "BW1-" + hashlib.sha256(("BeamWeft/device/v1/" + system + "/" + identifier).encode()).hexdigest()


def license_dir():
    if os.name == "nt":
        base = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData/Local")
    elif platform.system() == "Darwin":
        base = Path.home() / "Library/Application Support"
    else:
        base = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share")
    return base / "BeamWeft" / "licenses"


def utc_today():
    return datetime.now(timezone.utc).date()


def _observe_clock():
    """Atomically advance the device's authenticated UTC high-water mark."""
    now = datetime.now(timezone.utc)
    directory = license_dir()
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    with closing(sqlite3.connect(directory / "entitlements.sqlite", timeout=15)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("CREATE TABLE IF NOT EXISTS guard_key (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL)")
        db.execute("CREATE TABLE IF NOT EXISTS clock_guard (id INTEGER PRIMARY KEY CHECK(id=1), max_seen_utc TEXT NOT NULL, mac TEXT NOT NULL)")
        key = db.execute("SELECT value FROM guard_key WHERE id=1").fetchone()
        row = db.execute("SELECT max_seen_utc, mac FROM clock_guard WHERE id=1").fetchone()
        if key is None:
            if row is not None:
                raise LicenseError("clock_guard", "本机授权时钟记录校验失败。")
            secret = secrets.token_hex(32)
            db.execute("INSERT INTO guard_key VALUES(1,?)", (protect(secret) if os.name == "nt" else secret,))
        else:
            secret = unprotect(key[0]) if os.name == "nt" else key[0]
        def mac(stamp):
            return hmac.new(secret.encode(), (device_request() + "/" + stamp).encode(), "sha256").hexdigest()
        if row is not None:
            if not hmac.compare_digest(mac(row[0]), row[1]):
                raise LicenseError("clock_guard", "本机授权时钟记录校验失败。")
            last = datetime.fromisoformat(row[0])
            if (last - now).total_seconds() > 86400:
                raise LicenseError("clock_rollback", "系统时间比已记录时间提前超过 24 小时。请校准系统时间。")
            if now <= last:
                return
        stamp = now.isoformat()
        db.execute("INSERT OR REPLACE INTO clock_guard VALUES (1,?,?)", (stamp, mac(stamp)))


def checked_payload(text, product, *, observe_clock=True):
    if product not in PRODUCTS:
        raise ValueError("Unknown BeamWeft product")
    if not isinstance(text, str) or len(text.encode("utf-8")) > MAX_LICENSE_SIZE:
        raise LicenseError("invalid", "请选择小于 16 KB 的 .beamlicense 授权文件。")
    from cryptography.exceptions import InvalidSignature
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
    try:
        key = Ed25519PublicKey.from_public_bytes(base64.b64decode(edition.ISSUER_PUBLIC_KEY, validate=True))
    except (TypeError, ValueError) as exc:
        raise LicenseError("damaged_build", "此发行包的授权公钥无效。请重新安装同一发行方的正式版本。") from exc
    try:
        document = json.loads(text)
        data = document["entitlement"]
        key.verify(base64.b64decode(document["signature"], validate=True), signed_bytes(data))
        valid_from = date.fromisoformat(data["valid_from"])
        expires = date.fromisoformat(data["valid_until"])
        if (data["format"] != "beamweft-license-v1" or valid_from > expires
                or not isinstance(data["products"], list) or not data["products"]
                or not set(data["products"]).issubset(PRODUCTS)
                or not DEVICE_PATTERN.fullmatch(data["device"]) or data["tier"] not in {"personal", "lab"}
                or not isinstance(data["license_id"], str) or not isinstance(data["order"], str)):
            raise ValueError("Invalid entitlement fields")
    except (InvalidSignature, KeyError, ValueError, TypeError, UnicodeError, RecursionError) as exc:
        raise LicenseError("invalid", "许可证签名或格式无效。请导入购买后收到的原始 .beamlicense 文件。") from exc
    if product not in data["products"]:
        raise LicenseError("wrong_product", "此许可证没有所选产品的权益，请核对订单中的桌面版或 AI 工具箱。")
    if data["device"] != device_request():
        raise LicenseError("wrong_device", "许可证属于另一台设备。请使用本机设备码申请相应席位。")
    if observe_clock:
        _observe_clock()
    if utc_today() < valid_from:
        raise LicenseError("not_started", "许可证尚未生效。请核对系统日期与授权开始日期 " + valid_from.isoformat() + "（UTC）。")
    if utc_today() > expires:
        raise LicenseError("expired", "授权已于 " + expires.isoformat() + "（UTC）结束。可继续读取、导出已有工程，续期后导入新许可证即可继续计算。")
    return data


def license_status(product):
    if product not in PRODUCTS:
        raise ValueError("Unknown BeamWeft product")
    info = {"edition": "commercial" if edition.COMMERCIAL_BUILD else "source", "product": product,
            "active": not edition.COMMERCIAL_BUILD, "reason": "source", "device": None, "valid_until": None}
    if not edition.COMMERCIAL_BUILD:
        return {**info, "message": "源码版本"}
    try:
        info["device"] = device_request()
        db_file = license_dir() / "entitlements.sqlite"
        if not db_file.is_file():
            raise LicenseError("missing", "此设备尚未激活。复制设备码，在购买时提交，收到许可证后导入。")
        with closing(sqlite3.connect(db_file.resolve().as_uri() + "?mode=ro", uri=True)) as db:
            row = db.execute("SELECT certificate FROM licenses WHERE product=?", (product,)).fetchone()
        if row is None:
            raise LicenseError("missing", "此设备尚未激活该产品，请核对购买的席位并导入许可证。")
        data = checked_payload(row[0], product)
    except LicenseError as exc:
        return {**info, "active": False, "reason": exc.reason, "message": str(exc)}
    except (OSError, UnicodeError, sqlite3.Error):
        return {**info, "active": False, "reason": "unreadable", "message": "本机许可证无法读取，请核对访问权限或重新导入文件。"}
    return {**info, "active": True, "reason": "active", "message": "此设备已激活。", "tier": data["tier"],
            "order": data["order"], "valid_until": data["valid_until"], "license_id": data["license_id"]}


def require_entitlement(product):
    result = license_status(product)
    if not result["active"]:
        raise LicenseError(result["reason"], result["message"])
    return result


def install_license(text, product):
    """Store each purchased product separately so single-product renewals do not erase other rights."""
    if not edition.COMMERCIAL_BUILD:
        raise LicenseError("source", "源码版无需导入商业授权。请使用正式发行版激活。")
    data = checked_payload(text, product)
    folder = license_dir()
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    with closing(sqlite3.connect(folder / "entitlements.sqlite", timeout=10)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("CREATE TABLE IF NOT EXISTS licenses (product TEXT PRIMARY KEY, certificate TEXT NOT NULL)")
        for included in data["products"]:
            row = db.execute("SELECT certificate FROM licenses WHERE product=?", (included,)).fetchone()
            if row:
                try:
                    existing = checked_payload(row[0], included, observe_clock=False)
                    if existing["valid_until"] > data["valid_until"]:
                        continue
                except LicenseError:
                    pass  # A valid renewal replaces an expired or damaged entitlement.
            db.execute("INSERT OR REPLACE INTO licenses VALUES (?,?)", (included, text))
    return license_status(product)
