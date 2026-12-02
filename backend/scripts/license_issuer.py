"""Offline merchant utility. Run on the publisher's machine; never distribute the signing state."""
import argparse
import base64
from contextlib import closing
from datetime import date
import getpass
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import uuid

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.commercial_license import DEVICE_PATTERN, PRODUCTS, signed_bytes, utc_today


def publisher_home():
    base = Path(os.environ.get("LOCALAPPDATA") or Path.home() / ".local/share")
    return base / "BeamWeft-Publisher"


def dpapi(raw, decrypt=False):
    """Use .NET's Windows DPAPI. Bytes are passed only on private redirected pipes."""
    cmd = ("Add-Type -AssemblyName System.Security;"
           "$b=[Convert]::FromBase64String([Console]::In.ReadToEnd());"
           "$o=[Security.Cryptography.ProtectedData]::" + ("Unprotect" if decrypt else "Protect") +
           "($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);"
           "[Console]::Out.Write([Convert]::ToBase64String($o))")
    result = subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", cmd],
                            input=base64.b64encode(raw), capture_output=True, check=True,
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    return base64.b64decode(result.stdout.strip(), validate=True)


def private_file(home):
    return home / ("issuer.dpapi" if os.name == "nt" else "issuer-encrypted.pem")


def raw_private(key):
    return key.private_bytes(serialization.Encoding.Raw, serialization.PrivateFormat.Raw,
                             serialization.NoEncryption())


def write_new(path, data):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with os.fdopen(os.open(path, os.O_EXCL | os.O_CREAT | os.O_WRONLY, 0o600), "wb") as f:
        f.write(data)


def new_password():
    first = getpass.getpass("Backup/private key passphrase (at least 12 characters): ")
    if len(first) < 12 or first != getpass.getpass("Repeat passphrase: "):
        raise ValueError("Passphrases did not match or were too short.")
    return first.encode()


def store_key(home, key):
    if os.name == "nt":
        content = dpapi(raw_private(key))
    else:
        content = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                    serialization.BestAvailableEncryption(new_password()))
    write_new(private_file(home), content)


def read_key(home):
    data = private_file(home).read_bytes()
    if os.name == "nt":
        return Ed25519PrivateKey.from_private_bytes(dpapi(data, decrypt=True))
    return serialization.load_pem_private_key(data, getpass.getpass("Signing key passphrase: ").encode())


def public_pem(key):
    return key.public_key().public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo)


def ensure_public(home, out):
    key = read_key(home)
    pem = public_pem(key)
    if out.exists() and out.read_bytes() != pem:
        raise ValueError("The existing public key belongs to a different issuer.")
    if not out.exists():
        write_new(out, pem)


def ledger(home):
    home.mkdir(mode=0o700, parents=True, exist_ok=True)
    db = sqlite3.connect(home / "orders.sqlite", timeout=20)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    db.execute("CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, tier TEXT NOT NULL, seats INTEGER NOT NULL, "
               "products TEXT NOT NULL, valid_from TEXT NOT NULL, valid_until TEXT NOT NULL)")
    db.execute("CREATE TABLE IF NOT EXISTS seats (order_id TEXT REFERENCES orders(id), device TEXT, "
               "license_id TEXT NOT NULL UNIQUE, PRIMARY KEY(order_id,device))")
    return db


def snapshot_ledger(source, destination):
    if not source.is_file():
        raise ValueError("Order ledger file does not exist.")
    with closing(sqlite3.connect(source.resolve().as_uri() + "?mode=ro", uri=True)) as db:
        if db.execute("PRAGMA quick_check").fetchone()[0] != "ok":
            raise ValueError("Ledger integrity check failed.")
        db.execute("SELECT id, tier, seats, products, valid_from, valid_until FROM orders LIMIT 0")
        db.execute("SELECT order_id, device, license_id FROM seats LIMIT 0")
        write_new(destination, b"")
        try:
            with closing(sqlite3.connect(destination)) as target:
                db.backup(target)
        except Exception:
            destination.unlink(missing_ok=True)
            raise


def register(home, order, tier, seats, products, start, end):
    today = utc_today()
    if (not 1 <= seats <= 10000 or (tier == "personal" and seats != 1) or not products or
            not set(products) <= PRODUCTS or not order.strip() or order.strip() != order or len(order) > 120):
        raise ValueError("Check order number, products and seats (personal = 1).")
    with closing(ledger(home)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT * FROM orders WHERE id=?", (order,)).fetchone()
        if start is None:
            start = row["valid_from"] if row else today.isoformat()
        if date.fromisoformat(start) > date.fromisoformat(end) or date.fromisoformat(end) < today:
            raise ValueError("Check the authorization dates (UTC).")
        spec = (order, tier, seats, ",".join(sorted(set(products))), start, end)
        if row is None:
            db.execute("INSERT INTO orders VALUES(?,?,?,?,?,?)", spec)
        elif tuple(row) != spec:
            raise ValueError("This order already exists with different entitlements. Renewals need a new order number.")


def issue(home, order, device, key):
    if not DEVICE_PATTERN.fullmatch(device):
        raise ValueError("Invalid BW1 device request.")
    with closing(ledger(home)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        terms = db.execute("SELECT * FROM orders WHERE id=?", (order,)).fetchone()
        if terms is None:
            raise ValueError("Record the verified paid order first.")
        if terms["valid_until"] < utc_today().isoformat():
            raise ValueError("This order has expired.")
        seat = db.execute("SELECT license_id FROM seats WHERE order_id=? AND device=?", (order, device)).fetchone()
        if seat is None:
            used, = db.execute("SELECT COUNT(*) FROM seats WHERE order_id=?", (order,)).fetchone()
            if used >= terms["seats"]:
                raise ValueError("All purchased seats have been issued. Reissuing for an existing device is allowed.")
            license_id = str(uuid.uuid4())
            db.execute("INSERT INTO seats VALUES(?,?,?)", (order, device, license_id))
        else:
            license_id = seat["license_id"]
        data = {"format": "beamweft-license-v1", "license_id": license_id, "order": order, "device": device,
                "tier": terms["tier"], "products": terms["products"].split(","),
                "valid_from": terms["valid_from"], "valid_until": terms["valid_until"]}
        sig = key.sign(signed_bytes(data))
        return json.dumps({"entitlement": data, "signature": base64.b64encode(sig).decode("ascii")},
                          ensure_ascii=False, indent=2) + "\n"


def stage(public, output):
    key = serialization.load_pem_public_key(public.read_bytes())
    if not isinstance(key, Ed25519PublicKey):
        raise ValueError("Expected an Ed25519 public key.")
    encoded = base64.b64encode(key.public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)).decode()
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text('"""Generated commercial edition trust anchor."""\nCOMMERCIAL_BUILD = True\n'
                      + 'ISSUER_PUBLIC_KEY = "' + encoded + '"\n', encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--home", type=Path, default=publisher_home(), help="Private issuer key and paid-order ledger directory")
    cmd = parser.add_subparsers(dest="cmd", required=True)
    k = cmd.add_parser("keygen", help="Create the merchant key once, or export the existing public key")
    k.add_argument("--public-key", type=Path, required=True)
    s = cmd.add_parser("stage", help="Write commercial edition manifest into a distribution staging directory")
    s.add_argument("--public-key", type=Path, required=True)
    s.add_argument("--output", type=Path, required=True)
    b = cmd.add_parser("backup-key", help="Create a password-encrypted private key backup on offline storage")
    b.add_argument("--output", type=Path, required=True)
    r = cmd.add_parser("restore-key", help="Restore an encrypted backup into an empty signing-key location")
    r.add_argument("--input", type=Path, required=True)
    bdb = cmd.add_parser("backup-orders", help="Write a consistent SQLite snapshot of all orders and issued seats")
    bdb.add_argument("--output", type=Path, required=True)
    rdb = cmd.add_parser("restore-orders", help="Restore an order and seat snapshot into an empty ledger location")
    rdb.add_argument("--input", type=Path, required=True)
    o = cmd.add_parser("order", help="Register one verified payment idempotently")
    o.add_argument("--id", required=True)
    o.add_argument("--tier", choices=("personal", "lab"), required=True)
    o.add_argument("--seats", type=int, default=1)
    o.add_argument("--products", nargs="+", choices=sorted(PRODUCTS), required=True)
    o.add_argument("--from", dest="start")
    o.add_argument("--until", required=True)
    i = cmd.add_parser("issue", help="Allocate one device seat or reissue the same certificate")
    i.add_argument("--order", required=True)
    i.add_argument("--device", required=True)
    i.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.cmd == "stage":
        stage(args.public_key, args.output)
    elif args.cmd == "keygen":
        if not private_file(args.home).exists():
            if args.public_key.exists() or (args.home / "orders.sqlite").exists():
                raise ValueError("Missing private key for an existing issuer. Restore the original key from backup.")
            store_key(args.home, Ed25519PrivateKey.generate())
        ensure_public(args.home, args.public_key)
    elif args.cmd == "backup-key":
        key = read_key(args.home)
        write_new(args.output, key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                                  serialization.BestAvailableEncryption(new_password())))
    elif args.cmd == "restore-key":
        if private_file(args.home).exists():
            raise ValueError("A signing key already exists at this destination.")
        key = serialization.load_pem_private_key(args.input.read_bytes(), getpass.getpass("Backup passphrase: ").encode())
        if not isinstance(key, Ed25519PrivateKey):
            raise ValueError("Expected an Ed25519 private key.")
        store_key(args.home, key)
    elif args.cmd == "backup-orders":
        snapshot_ledger(args.home / "orders.sqlite", args.output)
    elif args.cmd == "restore-orders":
        snapshot_ledger(args.input, args.home / "orders.sqlite")
    elif args.cmd == "order":
        register(args.home, args.id, args.tier, args.seats, args.products, args.start, args.until)
    else:
        text = issue(args.home, args.order, args.device, read_key(args.home))
        if args.output.exists():
            if args.output.read_bytes() != text.encode():
                raise ValueError("Destination already contains a different license. Choose a new output path.")
        else:
            write_new(args.output, text.encode())
    print("OK")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, sqlite3.Error, subprocess.SubprocessError) as exc:
        sys.exit(str(exc))
