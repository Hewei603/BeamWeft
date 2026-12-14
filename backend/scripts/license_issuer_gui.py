"""BeamWeft 商户离线许可证签发图形工具（调用官方 license_issuer.py 同源 Ed25519 签发内核）。"""

from __future__ import annotations

import argparse
from contextlib import closing
import ctypes
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import tkinter as tk
from tkinter import filedialog, messagebox, ttk

SCRIPT_DIR = Path(__file__).resolve().parent
BACKEND_DIR = SCRIPT_DIR.parent
for _p in (str(SCRIPT_DIR), str(BACKEND_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import license_issuer as issuer
from app.commercial_license import DEVICE_PATTERN, device_request, utc_today

DEVICE_SEARCH_RE = re.compile(r"BW1-[0-9a-fA-F]{64}")
ORDER_SAFE_RE = re.compile(r"[^A-Za-z0-9._-]+")


def enable_windows_dpi_awareness() -> None:
    if sys.platform != "win32":
        return
    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(1)
    except Exception:
        try:
            ctypes.windll.user32.SetProcessDPIAware()
        except Exception:
            pass


def default_output_dir() -> Path:
    return Path.home() / "Desktop" / "BeamWeft-已签发证书"


def make_order_id(prefix: str = "BW") -> str:
    now = datetime.now()
    return f"{prefix}-{now.strftime('%Y%m%d-%H%M%S')}"


def extract_device_code(raw: str) -> str:
    m = DEVICE_SEARCH_RE.search(raw or "")
    if m:
        return "BW1-" + m.group(0)[4:].lower()
    return (raw or "").strip()


def sanitize_filename_part(text: str) -> str:
    cleaned = ORDER_SAFE_RE.sub("_", text.strip()).strip("_")
    return cleaned or "order"


def add_months_or_years(base: date, *, days: int = 0, years: int = 0) -> date:
    if years:
        try:
            return base.replace(year=base.year + years)
        except ValueError:
            # Feb 29 -> Feb 28
            return base.replace(year=base.year + years, day=28)
    return base + timedelta(days=days)


class LicenseIssuerApp(tk.Tk):
    def __init__(self, publisher_dir: Path) -> None:
        super().__init__()
        self.publisher_dir = publisher_dir
        self.last_output_path: Path | None = None
        self.last_issued_meta: dict[str, str] = {}

        self.title("BeamWeft 商户离线许可证签发台")
        self.geometry("860x740")
        self.minsize(780, 660)
        self.configure(bg="#f4f6f9")

        self._setup_styles()
        self._build_ui()
        self._refresh_status_and_ledger()
        self._apply_preset("personal_combo_1y")

    def _setup_styles(self) -> None:
        style = ttk.Style(self)
        for theme in ("vista", "xpnative", "clam"):
            if theme in style.theme_names():
                style.theme_use(theme)
                break
        default_font = ("Microsoft YaHei UI", 10)
        self.option_add("*Font", default_font)
        style.configure("TFrame", background="#f4f6f9")
        style.configure("Card.TFrame", background="#ffffff")
        style.configure("TLabel", background="#f4f6f9", foreground="#0f172a")
        style.configure("Card.TLabel", background="#ffffff", foreground="#0f172a")
        style.configure("Muted.TLabel", background="#ffffff", foreground="#64748b", font=("Microsoft YaHei UI", 9))
        style.configure("Section.TLabel", background="#ffffff", foreground="#0f172a", font=("Microsoft YaHei UI", 10, "bold"))
        style.configure("Preset.TButton", padding=(10, 5), font=("Microsoft YaHei UI", 9))
        style.configure("Primary.TButton", padding=(18, 10), font=("Microsoft YaHei UI", 11, "bold"))
        style.configure("TCheckbutton", background="#ffffff")
        style.configure("TRadiobutton", background="#ffffff")
        style.configure("Treeview", rowheight=26, font=("Microsoft YaHei UI", 9))
        style.configure("Treeview.Heading", font=("Microsoft YaHei UI", 9, "bold"))

    def _build_ui(self) -> None:
        # Top header bar
        header = tk.Frame(self, bg="#0f172a", padx=18, pady=12)
        header.pack(fill="x")

        title_col = tk.Frame(header, bg="#0f172a")
        title_col.pack(side="left", fill="x", expand=True)
        tk.Label(
            title_col,
            text="BeamWeft 商户离线许可证签发台",
            bg="#0f172a",
            fg="#ffffff",
            font=("Microsoft YaHei UI", 13, "bold"),
        ).pack(anchor="w")
        self.status_var = tk.StringVar(value="正在检查本机签名密钥与账本...")
        self.status_lbl = tk.Label(
            title_col,
            textvariable=self.status_var,
            bg="#0f172a",
            fg="#5eead4",
            font=("Microsoft YaHei UI", 9),
        )
        self.status_lbl.pack(anchor="w", pady=(2, 0))

        btn_col = tk.Frame(header, bg="#0f172a")
        btn_col.pack(side="right")
        tk.Button(
            btn_col,
            text="读取本机测试码",
            command=self._fill_local_device,
            bg="#1e293b",
            fg="#e2e8f0",
            activebackground="#334155",
            activeforeground="#ffffff",
            relief="flat",
            padx=10,
            pady=5,
            cursor="hand2",
            font=("Microsoft YaHei UI", 9),
        ).pack(side="left", padx=(0, 8))
        tk.Button(
            btn_col,
            text="一键备份订单账本",
            command=self._backup_orders,
            bg="#0f766e",
            fg="#ffffff",
            activebackground="#115e59",
            activeforeground="#ffffff",
            relief="flat",
            padx=10,
            pady=5,
            cursor="hand2",
            font=("Microsoft YaHei UI", 9),
        ).pack(side="left")

        # Main notebook
        self.nb = ttk.Notebook(self)
        self.nb.pack(fill="both", expand=True, padx=14, pady=12)

        self.tab_issue = ttk.Frame(self.nb)
        self.tab_ledger = ttk.Frame(self.nb)
        self.nb.add(self.tab_issue, text="  一键签发许可证  ")
        self.nb.add(self.tab_ledger, text="  已发订单与席位账本  ")

        self._build_issue_tab()
        self._build_ledger_tab()

    def _build_issue_tab(self) -> None:
        container = tk.Frame(self.tab_issue, bg="#f4f6f9", padx=6, pady=6)
        container.pack(fill="both", expand=True)

        # Card 1: Device code
        c1 = tk.Frame(container, bg="#ffffff", bd=1, relief="solid", padx=16, pady=12)
        c1.configure(highlightbackground="#e2e8f0", highlightthickness=1, bd=0)
        c1.pack(fill="x", pady=(0, 10))

        tk.Label(c1, text="1. 粘贴客户设备码（支持直接粘贴整段聊天记录，自动提取 BW1- 设备码）", bg="#ffffff", fg="#0f172a", font=("Microsoft YaHei UI", 10, "bold")).pack(anchor="w")

        dev_row = tk.Frame(c1, bg="#ffffff")
        dev_row.pack(fill="x", pady=(8, 4))

        self.device_var = tk.StringVar()
        self.device_var.trace_add("write", lambda *_: self._validate_device_live())
        self.device_entry = ttk.Entry(dev_row, textvariable=self.device_var, font=("Consolas", 10))
        self.device_entry.pack(side="left", fill="x", expand=True, ipady=4)

        ttk.Button(dev_row, text="粘贴并提取", command=self._paste_device, width=11).pack(side="left", padx=(8, 4))
        ttk.Button(dev_row, text="清空", command=lambda: self.device_var.set(""), width=6).pack(side="left")

        self.device_hint_var = tk.StringVar(value="等待粘贴客户的 68 位 BW1-... 设备码")
        self.device_hint_lbl = tk.Label(c1, textvariable=self.device_hint_var, bg="#ffffff", fg="#64748b", font=("Microsoft YaHei UI", 9))
        self.device_hint_lbl.pack(anchor="w")

        # Card 2: Quick presets & parameters
        c2 = tk.Frame(container, bg="#ffffff", padx=16, pady=12)
        c2.configure(highlightbackground="#e2e8f0", highlightthickness=1)
        c2.pack(fill="x", pady=(0, 10))

        tk.Label(c2, text="2. 快捷套餐预设（点一下自动填好级别、产品与有效期）", bg="#ffffff", fg="#0f172a", font=("Microsoft YaHei UI", 10, "bold")).pack(anchor="w")

        preset_row = tk.Frame(c2, bg="#ffffff")
        preset_row.pack(fill="x", pady=(8, 12))
        presets = [
            ("7天免费体验", "trial_7d"),
            ("30天试用", "trial_30d"),
            ("个人1年·组合版", "personal_combo_1y"),
            ("个人1年·仅桌面", "personal_desktop_1y"),
            ("个人1年·仅工具箱", "personal_toolkit_1y"),
            ("实验室5席·1年组合", "lab_5_combo_1y"),
        ]
        for label, key in presets:
            ttk.Button(
                preset_row,
                text=label,
                style="Preset.TButton",
                command=lambda k=key: self._apply_preset(k),
            ).pack(side="left", padx=(0, 6))

        form = tk.Frame(c2, bg="#ffffff")
        form.pack(fill="x")
        form.columnconfigure(1, weight=1)
        form.columnconfigure(3, weight=1)

        # Row 0: Order ID
        tk.Label(form, text="订单流水号：", bg="#ffffff", fg="#334155").grid(row=0, column=0, sticky="w", pady=5)
        order_box = tk.Frame(form, bg="#ffffff")
        order_box.grid(row=0, column=1, columnspan=3, sticky="ew", pady=5)
        self.order_var = tk.StringVar(value=make_order_id("BW"))
        ttk.Entry(order_box, textvariable=self.order_var, font=("Consolas", 10)).pack(side="left", fill="x", expand=True, ipady=2)
        ttk.Button(order_box, text="生成新单号", command=self._regen_order_id, width=11).pack(side="left", padx=(8, 0))

        # Row 1: Tier & Seats
        tk.Label(form, text="授权级别：", bg="#ffffff", fg="#334155").grid(row=1, column=0, sticky="w", pady=5)
        tier_box = tk.Frame(form, bg="#ffffff")
        tier_box.grid(row=1, column=1, sticky="w", pady=5)
        self.tier_var = tk.StringVar(value="personal")
        ttk.Radiobutton(tier_box, text="个人单席 (personal)", variable=self.tier_var, value="personal", command=self._on_tier_change).pack(side="left", padx=(0, 12))
        ttk.Radiobutton(tier_box, text="多席/实验室 (lab)", variable=self.tier_var, value="lab", command=self._on_tier_change).pack(side="left")

        tk.Label(form, text="允许设备数(席位)：", bg="#ffffff", fg="#334155").grid(row=1, column=2, sticky="e", padx=(12, 4), pady=5)
        self.seats_var = tk.IntVar(value=1)
        self.seats_spin = ttk.Spinbox(form, from_=1, to=10000, textvariable=self.seats_var, width=8)
        self.seats_spin.grid(row=1, column=3, sticky="w", pady=5)

        # Row 2: Products
        tk.Label(form, text="解锁产品：", bg="#ffffff", fg="#334155").grid(row=2, column=0, sticky="w", pady=5)
        prod_box = tk.Frame(form, bg="#ffffff")
        prod_box.grid(row=2, column=1, columnspan=3, sticky="w", pady=5)
        self.prod_desktop_var = tk.BooleanVar(value=True)
        self.prod_toolkit_var = tk.BooleanVar(value=True)
        ttk.Checkbutton(prod_box, text="Windows 桌面工作台 (desktop)", variable=self.prod_desktop_var).pack(side="left", padx=(0, 18))
        ttk.Checkbutton(prod_box, text="AI MCP / CLI 工具箱 (toolkit)", variable=self.prod_toolkit_var).pack(side="left")

        # Row 3: Valid until
        tk.Label(form, text="到期日 (UTC)：", bg="#ffffff", fg="#334155").grid(row=3, column=0, sticky="w", pady=5)
        date_box = tk.Frame(form, bg="#ffffff")
        date_box.grid(row=3, column=1, columnspan=3, sticky="ew", pady=5)
        self.until_var = tk.StringVar()
        ttk.Entry(date_box, textvariable=self.until_var, width=16, font=("Consolas", 10)).pack(side="left", ipady=2)
        for txt, kwargs in [("+7天", {"days": 7}), ("+30天", {"days": 30}), ("+1年", {"years": 1}), ("+3年", {"years": 3})]:
            ttk.Button(
                date_box,
                text=txt,
                width=6,
                command=lambda kw=kwargs: self._set_duration(**kw),
            ).pack(side="left", padx=(6, 0))
        tk.Label(date_box, text="（格式 YYYY-MM-DD，包含当天）", bg="#ffffff", fg="#64748b", font=("Microsoft YaHei UI", 9)).pack(side="left", padx=(8, 0))

        # Row 4: Output directory
        tk.Label(form, text="证书保存目录：", bg="#ffffff", fg="#334155").grid(row=4, column=0, sticky="w", pady=5)
        out_box = tk.Frame(form, bg="#ffffff")
        out_box.grid(row=4, column=1, columnspan=3, sticky="ew", pady=5)
        self.outdir_var = tk.StringVar(value=str(default_output_dir()))
        ttk.Entry(out_box, textvariable=self.outdir_var, font=("Consolas", 10)).pack(side="left", fill="x", expand=True, ipady=2)
        ttk.Button(out_box, text="选择目录", command=self._choose_outdir, width=9).pack(side="left", padx=(8, 0))

        # Big action bar
        action_bar = tk.Frame(container, bg="#f4f6f9")
        action_bar.pack(fill="x", pady=(2, 10))
        self.issue_btn = tk.Button(
            action_bar,
            text="一键生成 .beamlicense 许可证",
            command=self._handle_issue,
            bg="#0f766e",
            fg="#ffffff",
            activebackground="#115e59",
            activeforeground="#ffffff",
            relief="flat",
            font=("Microsoft YaHei UI", 12, "bold"),
            pady=11,
            cursor="hand2",
        )
        self.issue_btn.pack(fill="x")

        # Card 3: Result box
        c3 = tk.Frame(container, bg="#ffffff", padx=16, pady=12)
        c3.configure(highlightbackground="#e2e8f0", highlightthickness=1)
        c3.pack(fill="both", expand=True)

        tk.Label(c3, text="3. 签发结果（生成后直接打开选中文件，拖进微信/邮件发给客户）", bg="#ffffff", fg="#0f172a", font=("Microsoft YaHei UI", 10, "bold")).pack(anchor="w")

        self.result_var = tk.StringVar(value="尚未签发。粘贴客户设备码后，点击上方绿色按钮即可秒出证书。")
        self.result_lbl = tk.Label(
            c3,
            textvariable=self.result_var,
            bg="#f8fafc",
            fg="#334155",
            justify="left",
            anchor="w",
            padx=12,
            pady=10,
            font=("Consolas", 10),
            wraplength=760,
        )
        self.result_lbl.pack(fill="x", pady=(8, 10))

        res_btns = tk.Frame(c3, bg="#ffffff")
        res_btns.pack(anchor="w")
        self.btn_open_folder = ttk.Button(res_btns, text="打开并选中证书文件（方便拖进微信）", command=self._open_last_file, state="disabled")
        self.btn_open_folder.pack(side="left", padx=(0, 8))
        self.btn_copy_reply = ttk.Button(res_btns, text="复制发给客户的激活话术", command=self._copy_customer_reply, state="disabled")
        self.btn_copy_reply.pack(side="left", padx=(0, 8))
        ttk.Button(res_btns, text="准备下一位客户（清空设备码+换单号）", command=self._reset_for_next).pack(side="left")

    def _build_ledger_tab(self) -> None:
        wrap = tk.Frame(self.tab_ledger, bg="#f4f6f9", padx=6, pady=6)
        wrap.pack(fill="both", expand=True)

        top = tk.Frame(wrap, bg="#f4f6f9")
        top.pack(fill="x", pady=(0, 8))
        tk.Label(top, text="搜索订单号：", bg="#f4f6f9").pack(side="left")
        self.search_var = tk.StringVar()
        self.search_var.trace_add("write", lambda *_: self._refresh_ledger_tables())
        ttk.Entry(top, textvariable=self.search_var, width=26).pack(side="left", padx=(4, 12))
        ttk.Button(top, text="刷新账本", command=self._refresh_status_and_ledger).pack(side="left", padx=(0, 8))
        ttk.Button(top, text="为选中订单加签下一台设备", command=self._load_selected_order_for_next_seat).pack(side="left", padx=(0, 8))
        ttk.Button(top, text="重新导出选中设备证书", command=self._reexport_selected_seat).pack(side="left")

        # Orders table
        tk.Label(wrap, text="已登记订单（双击或选中后可为多席位订单继续加签下一台设备）", bg="#f4f6f9", fg="#334155", font=("Microsoft YaHei UI", 10, "bold")).pack(anchor="w", pady=(0, 4))
        ord_frame = tk.Frame(wrap, bg="#ffffff")
        ord_frame.pack(fill="both", expand=True, pady=(0, 10))
        cols = ("id", "tier", "seats", "products", "valid_from", "valid_until")
        self.orders_tree = ttk.Treeview(ord_frame, columns=cols, show="headings", height=8)
        headings = {
            "id": ("订单号", 190),
            "tier": ("级别", 80),
            "seats": ("席位(已用/总)", 100),
            "products": ("解锁产品", 140),
            "valid_from": ("生效日", 100),
            "valid_until": ("到期日", 100),
        }
        for col, (text, w) in headings.items():
            self.orders_tree.heading(col, text=text)
            self.orders_tree.column(col, width=w, anchor="w")
        sb1 = ttk.Scrollbar(ord_frame, orient="vertical", command=self.orders_tree.yview)
        self.orders_tree.configure(yscrollcommand=sb1.set)
        self.orders_tree.pack(side="left", fill="both", expand=True)
        sb1.pack(side="right", fill="y")
        self.orders_tree.bind("<<TreeviewSelect>>", lambda *_: self._refresh_seats_for_selected_order())

        # Seats table
        tk.Label(wrap, text="已签发设备席位明细（双击可复制完整设备码）", bg="#f4f6f9", fg="#334155", font=("Microsoft YaHei UI", 10, "bold")).pack(anchor="w", pady=(0, 4))
        seat_frame = tk.Frame(wrap, bg="#ffffff")
        seat_frame.pack(fill="both", expand=True)
        scols = ("order_id", "device", "license_id")
        self.seats_tree = ttk.Treeview(seat_frame, columns=scols, show="headings", height=7)
        self.seats_tree.heading("order_id", text="订单号")
        self.seats_tree.column("order_id", width=180, anchor="w")
        self.seats_tree.heading("device", text="已绑设备码 (BW1-...)")
        self.seats_tree.column("device", width=360, anchor="w")
        self.seats_tree.heading("license_id", text="证书 ID")
        self.seats_tree.column("license_id", width=230, anchor="w")
        sb2 = ttk.Scrollbar(seat_frame, orient="vertical", command=self.seats_tree.yview)
        self.seats_tree.configure(yscrollcommand=sb2.set)
        self.seats_tree.pack(side="left", fill="both", expand=True)
        sb2.pack(side="right", fill="y")
        self.seats_tree.bind("<Double-1>", self._copy_selected_seat_device)

    def _apply_preset(self, preset: str) -> None:
        today = utc_today()
        if preset == "trial_7d":
            self.order_var.set(make_order_id("TRIAL"))
            self.tier_var.set("personal")
            self.seats_var.set(1)
            self.prod_desktop_var.set(True)
            self.prod_toolkit_var.set(True)
            self.until_var.set(add_months_or_years(today, days=7).isoformat())
        elif preset == "trial_30d":
            self.order_var.set(make_order_id("TRIAL"))
            self.tier_var.set("personal")
            self.seats_var.set(1)
            self.prod_desktop_var.set(True)
            self.prod_toolkit_var.set(True)
            self.until_var.set(add_months_or_years(today, days=30).isoformat())
        elif preset == "personal_combo_1y":
            self.order_var.set(make_order_id("BW"))
            self.tier_var.set("personal")
            self.seats_var.set(1)
            self.prod_desktop_var.set(True)
            self.prod_toolkit_var.set(True)
            self.until_var.set(add_months_or_years(today, years=1).isoformat())
        elif preset == "personal_desktop_1y":
            self.order_var.set(make_order_id("BW"))
            self.tier_var.set("personal")
            self.seats_var.set(1)
            self.prod_desktop_var.set(True)
            self.prod_toolkit_var.set(False)
            self.until_var.set(add_months_or_years(today, years=1).isoformat())
        elif preset == "personal_toolkit_1y":
            self.order_var.set(make_order_id("BW"))
            self.tier_var.set("personal")
            self.seats_var.set(1)
            self.prod_desktop_var.set(False)
            self.prod_toolkit_var.set(True)
            self.until_var.set(add_months_or_years(today, years=1).isoformat())
        elif preset == "lab_5_combo_1y":
            self.order_var.set(make_order_id("LAB"))
            self.tier_var.set("lab")
            self.seats_var.set(5)
            self.prod_desktop_var.set(True)
            self.prod_toolkit_var.set(True)
            self.until_var.set(add_months_or_years(today, years=1).isoformat())
        self._on_tier_change()

    def _on_tier_change(self) -> None:
        if self.tier_var.get() == "personal":
            self.seats_var.set(1)
            self.seats_spin.configure(state="disabled")
        else:
            self.seats_spin.configure(state="normal")
            if self.seats_var.get() < 2:
                self.seats_var.set(2)

    def _set_duration(self, *, days: int = 0, years: int = 0) -> None:
        target = add_months_or_years(utc_today(), days=days, years=years)
        self.until_var.set(target.isoformat())

    def _regen_order_id(self) -> None:
        prefix = "LAB" if self.tier_var.get() == "lab" else "BW"
        self.order_var.set(make_order_id(prefix))

    def _choose_outdir(self) -> None:
        chosen = filedialog.askdirectory(title="选择 .beamlicense 保存目录", initialdir=self.outdir_var.get())
        if chosen:
            self.outdir_var.set(chosen)

    def _paste_device(self) -> None:
        try:
            raw = self.clipboard_get()
        except tk.TclError:
            messagebox.showinfo("提示", "剪贴板里当前没有文本。")
            return
        extracted = extract_device_code(raw)
        self.device_var.set(extracted)

    def _fill_local_device(self) -> None:
        try:
            code = device_request()
        except Exception as exc:
            messagebox.showerror("读取失败", str(exc))
            return
        self.device_var.set(code)
        self.clipboard_clear()
        self.clipboard_append(code)
        messagebox.showinfo("已填入本机设备码", f"已填入并复制本机设备码：\n{code}\n\n（注意：正式签发给客户前请勿误签给本机）")

    def _validate_device_live(self) -> bool:
        val = extract_device_code(self.device_var.get())
        if not val:
            self.device_hint_var.set("等待粘贴客户的 68 位 BW1-... 设备码")
            self.device_hint_lbl.configure(fg="#64748b")
            return False
        if DEVICE_PATTERN.fullmatch(val):
            if val != self.device_var.get():
                self.device_var.set(val)
                return True
            self.device_hint_var.set(f"✓ 设备码格式合法（{val[:12]}...{val[-6:]}）")
            self.device_hint_lbl.configure(fg="#0f766e")
            return True
        self.device_hint_var.set("✗ 格式不对：必须是 BW1- 后跟 64 位小写十六进制字符")
        self.device_hint_lbl.configure(fg="#dc2626")
        return False

    def _handle_issue(self) -> None:
        key_file = issuer.private_file(self.publisher_dir)
        if not key_file.exists():
            messagebox.showerror(
                "缺少签发私钥",
                f"未找到正式签发私钥：\n{key_file}\n\n请先按 COMMERCIAL-LICENSE.md 初始化或恢复私钥。",
            )
            return

        device = extract_device_code(self.device_var.get())
        if not DEVICE_PATTERN.fullmatch(device):
            messagebox.showwarning("设备码无效", "请粘贴有效的 68 位 BW1-... 客户设备码。")
            self.device_entry.focus_set()
            return

        order_id = self.order_var.get().strip()
        if not order_id:
            messagebox.showwarning("缺少订单号", "请输入或生成一个唯一订单号。")
            return

        tier = self.tier_var.get()
        try:
            seats = 1 if tier == "personal" else int(self.seats_var.get())
        except (ValueError, tk.TclError):
            messagebox.showwarning("席位无效", "席位数必须是 1–10000 的整数。")
            return

        products = []
        if self.prod_desktop_var.get():
            products.append("desktop")
        if self.prod_toolkit_var.get():
            products.append("toolkit")
        if not products:
            messagebox.showwarning("未选产品", "请至少勾选一个产品（桌面工作台或 AI 工具箱）。")
            return

        until_str = self.until_var.get().strip()
        try:
            until_date = date.fromisoformat(until_str)
            if until_date < utc_today():
                messagebox.showwarning("日期已过期", f"到期日期 {until_str} 早于今日 UTC 日期 {utc_today().isoformat()}。")
                return
        except ValueError:
            messagebox.showwarning("日期格式错误", "到期日期格式必须为 YYYY-MM-DD（例如 2027-12-12）。")
            return

        out_dir = Path(self.outdir_var.get().strip() or str(default_output_dir()))
        out_dir.mkdir(parents=True, exist_ok=True)
        fname = f"{sanitize_filename_part(order_id)}-{device[-6:]}.beamlicense"
        out_path = out_dir / fname

        try:
            issuer.register(self.publisher_dir, order_id, tier, seats, products, None, until_str)
            signing_key = issuer.read_key(self.publisher_dir)
            license_text = issuer.issue(self.publisher_dir, order_id, device, signing_key)
            encoded = license_text.encode("utf-8")
            if out_path.exists():
                if out_path.read_bytes() != encoded:
                    alt_name = f"{sanitize_filename_part(order_id)}-{device[-6:]}-{datetime.now().strftime('%H%M%S')}.beamlicense"
                    out_path = out_dir / alt_name
                    issuer.write_new(out_path, encoded)
            else:
                issuer.write_new(out_path, encoded)
        except Exception as exc:
            messagebox.showerror("签发失败", str(exc))
            return

        # Query used seats for feedback
        used_seats = 1
        with closing(issuer.ledger(self.publisher_dir)) as db:
            row = db.execute("SELECT COUNT(*) FROM seats WHERE order_id=?", (order_id,)).fetchone()
            if row:
                used_seats = int(row[0])

        self.last_output_path = out_path
        prod_cn = " + ".join(
            ("Windows 桌面工作台" if p == "desktop" else "AI 工具箱 (MCP/CLI)") for p in sorted(products)
        )
        self.last_issued_meta = {
            "order": order_id,
            "device": device,
            "products_cn": prod_cn,
            "products_raw": ",".join(sorted(products)),
            "until": until_str,
            "seats": f"{used_seats}/{seats}",
            "path": str(out_path),
        }

        self.result_var.set(
            f"✓ 签发成功！\n"
            f"文件位置：{out_path}\n"
            f"订单号：{order_id}  ｜  已用席位：{used_seats} / {seats}  ｜  到期日：{until_str} (UTC)\n"
            f"解锁范围：{prod_cn}"
        )
        self.result_lbl.configure(bg="#ecfdf5", fg="#065f46")
        self.btn_open_folder.configure(state="normal")
        self.btn_copy_reply.configure(state="normal")
        self._refresh_status_and_ledger()

    def _open_last_file(self) -> None:
        if not self.last_output_path or not self.last_output_path.exists():
            messagebox.showinfo("提示", "文件不存在，请重新生成。")
            return
        if sys.platform == "win32":
            subprocess.Popen(["explorer.exe", f"/select,{self.last_output_path}"])
        else:
            messagebox.showinfo("证书路径", str(self.last_output_path))

    def _copy_customer_reply(self) -> None:
        m = self.last_issued_meta
        if not m:
            return
        prods = m["products_raw"].split(",")
        if "desktop" in prods and "toolkit" in prods:
            step = (
                "激活方法（全程离线，同一电脑导入一次同时解锁桌面版与 AI 工具箱）：\n"
                "打开 BeamWeft 桌面版 → 点击顶部「激活桌面版」（或 设置 → 桌面版授权）→ 点击「导入许可证」→ 选择刚发给您的 .beamlicense 文件即可立即生效。"
            )
        elif "desktop" in prods:
            step = (
                "激活方法（全程离线）：\n"
                "打开 BeamWeft 桌面版 → 点击顶部「激活桌面版」（或 设置 → 桌面版授权）→ 点击「导入许可证」→ 选择刚发给您的 .beamlicense 文件即可立即生效。"
            )
        else:
            step = (
                "激活方法（全程离线）：\n"
                "在命令行或 AI Agent 中调用 beamweft_license_activate（或工具箱授权导入命令）指向刚发给您的 .beamlicense 文件即可立即生效。"
            )
        reply = (
            f"您好，您的 BeamWeft 离线许可证已签发完成（见附件 .beamlicense）：\n"
            f"- 订单号：{m['order']}\n"
            f"- 解锁版本：{m['products_cn']}\n"
            f"- 有效期至：{m['until']}（UTC，含当天）\n\n"
            f"{step}\n\n"
            f"证书已绑定您提供的设备码（重装 BeamWeft 不影响授权）。使用过程中有任何光路仿真问题，随时直接联系我！"
        )
        self.clipboard_clear()
        self.clipboard_append(reply)
        messagebox.showinfo("已复制话术", "客户激活引导话术已复制到剪贴板，直接去微信/邮件 Ctrl+V 即可！")

    def _reset_for_next(self) -> None:
        self.device_var.set("")
        self._regen_order_id()
        self.result_var.set("已准备好为下一位客户签发。请粘贴新的 BW1-... 设备码。")
        self.result_lbl.configure(bg="#f8fafc", fg="#334155")
        self.device_entry.focus_set()

    def _backup_orders(self) -> None:
        orders_db = self.publisher_dir / "orders.sqlite"
        if not orders_db.is_file():
            messagebox.showinfo("提示", "当前还没有订单账本文件。")
            return
        chosen = filedialog.askdirectory(title="选择订单账本离线备份目录（建议选 U 盘或云盘加密目录）")
        if not chosen:
            return
        target = Path(chosen) / f"orders-{datetime.now().strftime('%Y%m%d-%H%M%S')}.sqlite"
        try:
            issuer.snapshot_ledger(orders_db, target)
        except Exception as exc:
            messagebox.showerror("备份失败", str(exc))
            return
        messagebox.showinfo("备份成功", f"已生成完整账本快照：\n{target}")

    def _refresh_status_and_ledger(self) -> None:
        key_ok = issuer.private_file(self.publisher_dir).exists()
        order_cnt, seat_cnt = 0, 0
        if (self.publisher_dir / "orders.sqlite").exists():
            try:
                with closing(issuer.ledger(self.publisher_dir)) as db:
                    order_cnt = int(db.execute("SELECT COUNT(*) FROM orders").fetchone()[0])
                    seat_cnt = int(db.execute("SELECT COUNT(*) FROM seats").fetchone()[0])
            except Exception:
                pass
        if key_ok:
            self.status_var.set(f"● 正式签发私钥已就绪 (DPAPI)  ｜  账本：{order_cnt} 笔订单 / {seat_cnt} 个已发设备席位")
            self.status_lbl.configure(fg="#5eead4")
        else:
            self.status_var.set(f"▲ 未检测到私钥文件：{issuer.private_file(self.publisher_dir)}")
            self.status_lbl.configure(fg="#fca5a5")
        self._refresh_ledger_tables()

    def _refresh_ledger_tables(self) -> None:
        for item in self.orders_tree.get_children():
            self.orders_tree.delete(item)
        for item in self.seats_tree.get_children():
            self.seats_tree.delete(item)
        if not (self.publisher_dir / "orders.sqlite").exists():
            return
        q = self.search_var.get().strip().lower()
        with closing(issuer.ledger(self.publisher_dir)) as db:
            rows = db.execute(
                """
                SELECT o.id, o.tier, o.seats, o.products, o.valid_from, o.valid_until,
                       (SELECT COUNT(*) FROM seats s WHERE s.order_id = o.id) AS used
                FROM orders o
                ORDER BY o.valid_from DESC, o.id DESC
                """
            ).fetchall()
            for r in rows:
                if q and q not in r["id"].lower():
                    continue
                self.orders_tree.insert(
                    "",
                    "end",
                    iid=r["id"],
                    values=(r["id"], r["tier"], f"{r['used']} / {r['seats']}", r["products"], r["valid_from"], r["valid_until"]),
                )
            seats = db.execute("SELECT order_id, device, license_id FROM seats ORDER BY order_id DESC").fetchall()
            for s in seats:
                if q and q not in s["order_id"].lower() and q not in s["device"].lower():
                    continue
                self.seats_tree.insert("", "end", values=(s["order_id"], s["device"], s["license_id"]))

    def _refresh_seats_for_selected_order(self) -> None:
        sel = self.orders_tree.selection()
        if not sel:
            return
        order_id = sel[0]
        for item in self.seats_tree.get_children():
            self.seats_tree.delete(item)
        with closing(issuer.ledger(self.publisher_dir)) as db:
            seats = db.execute("SELECT order_id, device, license_id FROM seats WHERE order_id=?", (order_id,)).fetchall()
            for s in seats:
                self.seats_tree.insert("", "end", values=(s["order_id"], s["device"], s["license_id"]))

    def _load_selected_order_for_next_seat(self) -> None:
        sel = self.orders_tree.selection()
        if not sel:
            messagebox.showinfo("提示", "请先在上方订单表选中一笔订单。")
            return
        order_id = sel[0]
        with closing(issuer.ledger(self.publisher_dir)) as db:
            row = db.execute("SELECT * FROM orders WHERE id=?", (order_id,)).fetchone()
            if not row:
                return
            used = int(db.execute("SELECT COUNT(*) FROM seats WHERE order_id=?", (order_id,)).fetchone()[0])
        if used >= int(row["seats"]):
            messagebox.showinfo("席位已满", f"订单 {order_id} 已用完全部 {row['seats']} 个席位。\n（如果是为同一台老设备重发证书，可在下方点「重新导出选中设备证书」。）")
            return
        self.order_var.set(row["id"])
        self.tier_var.set(row["tier"])
        self.seats_var.set(int(row["seats"]))
        self._on_tier_change()
        prods = set(row["products"].split(","))
        self.prod_desktop_var.set("desktop" in prods)
        self.prod_toolkit_var.set("toolkit" in prods)
        self.until_var.set(row["valid_until"])
        self.device_var.set("")
        self.nb.select(self.tab_issue)
        self.device_entry.focus_set()
        messagebox.showinfo("已载入多席位订单", f"已载入订单 {order_id}（当前 {used}/{row['seats']} 席），直接粘贴下一台电脑的设备码即可签发！")

    def _reexport_selected_seat(self) -> None:
        sel = self.seats_tree.selection()
        if not sel:
            messagebox.showinfo("提示", "请先在下方席位明细中选中一行设备记录。")
            return
        vals = self.seats_tree.item(sel[0], "values")
        order_id, device = vals[0], vals[1]
        out_dir = Path(self.outdir_var.get().strip() or str(default_output_dir()))
        out_dir.mkdir(parents=True, exist_ok=True)
        out_path = out_dir / f"{sanitize_filename_part(order_id)}-{device[-6:]}.beamlicense"
        try:
            text = issuer.issue(self.publisher_dir, order_id, device, issuer.read_key(self.publisher_dir))
            encoded = text.encode("utf-8")
            if not out_path.exists() or out_path.read_bytes() != encoded:
                out_path.write_bytes(encoded)
        except Exception as exc:
            messagebox.showerror("导出失败", str(exc))
            return
        self.last_output_path = out_path
        self._open_last_file()

    def _copy_selected_seat_device(self, _event=None) -> None:
        sel = self.seats_tree.selection()
        if not sel:
            return
        device = self.seats_tree.item(sel[0], "values")[1]
        self.clipboard_clear()
        self.clipboard_append(device)
        messagebox.showinfo("已复制", f"已复制设备码：\n{device}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--home", type=Path, default=issuer.publisher_home())
    args = parser.parse_args()
    enable_windows_dpi_awareness()
    app = LicenseIssuerApp(args.home)
    app.mainloop()


if __name__ == "__main__":
    main()
