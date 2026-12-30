"""Task permissions are bound to the submitted request, never a model's rationale."""
import json
import re
import unicodedata
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, PositiveInt

from ..project_details import DetailName, DetailValue
from .editable_results import MODEL_WRITE_TOOLS


class ScopeError(ValueError):
    pass


class TaskAccess(BaseModel):
    """A ceiling independent of the prompt. A structured request defaults to inspection."""

    model_config = ConfigDict(extra="forbid", strict=True)
    mode: Literal["inspect", "run_only", "save_only", "execute"] = "inspect"
    save_limit: int | None = Field(default=None, ge=0, le=144)
    chain_ids: list[PositiveInt] | None = Field(default=None, max_length=144)
    project_updates: dict[DetailName, DetailValue] | None = None
    write_tools: list[str] | None = Field(default=None, max_length=64)


_READ = {
    "read_system_chain", "read_optical_project", "read_tool_result", "read_history", "read_artifact", "read_workspace",
    "read_inventory_item", "list_inventory", "read_attachment", "read_project_outputs",
    "read_component_library", "read_power_measurements", "read_beam_readings", "read_beam_studies",
    "search_capabilities", "inspect_tool", "find_study_usage", "compare_project_inputs",
    "inspect_study_tolerance", "inspect_adjustment_policy", "find_replacement_candidates",
}


def is_read_batch(calls, remaining):
    """One bounded research decision. Tool permissions still apply per call."""
    return (1 < len(calls) <= min(8, remaining) and
            all(isinstance(call, dict) and isinstance(call.get("name"), str)
                and call["name"] in _READ for call in calls))


_REVISIONS = MODEL_WRITE_TOOLS | {"save_system_chain", "update_system_chain_layout", "begin_optical_study"}
_WRITES = _REVISIONS | {
    "edit_project_details", "capture_component_model", "create_inventory_item", "update_inventory_item",
    "record_beam_reading", "save_adjustment_evaluation", "design_linear_laser",
}
_FIELDS = {"title": r"\b(?:rename|name|title)\b|名称|标题|改名|重命名",
           "goal": r"\b(?:goal|objective)\b|目标|目的",
           "description": r"\b(?:notes?|description)\b|备注|描述|说明"}
_EDIT = re.compile(r"\b(?:rename|set|change|modify|edit|update|clear)\b|改为|改成|改名|设置|设为|换为|清空|修改|重命名")
_WRITE = re.compile(r"\b(?:save|create|store|persist|write|edit|rename|change|modify|update|alter|adopt|unlock)\b"
                    r"|保存|另存|存(?:[一二两三]|\d+)版|写入|修改|编辑|改动|改名|创建|新建|更新|采用|解锁")
_EXPORT = re.compile(r"\b(?:export|write|save|create|generate)\b|导出|写入|写回|另存|保存|生成|新建|创建")
_FILE = re.compile(r"\b(?:workspace|files?|markdown|csv|json|txt|md)\b|工作区|文件|文档|归档", re.ASCII)
_DESIGN_OBJECT = re.compile(r"\b(?:design|layout|model|optical project)\b|光路|设计|模型|方案")
_READ_ONLY = re.compile(r"\bread[ -]only\b|只读|(?:只|仅)查阅|仅供讨论")
_SOURCE_FILES = r"原(?:始)?(?:文件|资料|文档|件)"
_LEAVE_ALONE = r"(?:不要|别|勿|禁止)(?:动|改动?|修改|更改|覆盖|删除)"
_KEEP_ORIGINALS = re.compile(
    rf"(?:请)?(?:{_SOURCE_FILES}{_LEAVE_ALONE}|{_LEAVE_ALONE}{_SOURCE_FILES})"
    r"|(?:please )?(?:do not|don't|never) (?:change|edit|modify|overwrite|touch) (?:the )?"
    r"(?:original|source) (?:files?|documents?)")
_BUILD = re.compile(
    r"\b(?:design|build|rebuild|recreate|reproduce|replicate|optimize|assemble|replace|import|insert|adjust|apply|place|bind)\b"
    r"|设计(?!的|思路|建议|分析|方法|过程|说明)|建模|优化|替换|更换|换成|换为|导入|插入|调整|设置|改为|改成|放置|绑定"
    # Chinese result complements and classifiers also express a build request.
    # Do not treat a bare 搭 (as in 搭配) or a reference to past work as an action.
    r"|(?:复现|重建|还原|搭(?:建|起来|出来|好|一下|一遍|一搭|一?套|一?个|一?条))"
    r"(?!(?:了|的|过|结果|方法|过程|步骤|建议|方案|思路))"
)
_RECORD = re.compile(r"\b(?:record|register|capture|add|archive)\b|登记|录入|记录|归档|入库|添加")
_REQUEST = re.compile(r"^\s*(?:(?:please|only|just|then|first|next|also|separately|now|directly|"
                      r"i (?:authorize you to|want you to)|(?:could|can|would) you)\s+|"
                      r"(?:请|先|只|仅|再|帮我|接着|然后|直接|给我|立即|分别|正式|实际|现在|从零开始|从零|重新)\s*)*")
_INQUIRY = re.compile(r"\b(?:should|whether|what|why|how|if|would it|can i)\b|"
                      r"是否|应不应该|能否|如何|怎么|什么|要不要|可否|好吗|吗\s*$|合适|如果|假如")
_RUN = re.compile(r"\b(?:run|execute|simulate|compute|calculate|execution|simulation|calculation)\b|执行|运行|计算|仿真|复算|跑")
_DENY = re.compile(r"\b(?:not|never|don't|cannot|no|without)\b|禁止|不要|不准|不得|不许|不允许|不做|不运行|不执行|不保存|不换|不存|不用|无需|不必|勿|(?<!分)别")
_RETRACT = re.compile(r"\b(?:withdraw|revoke|cancel|retract)\b|撤回|撤销|取消")
_ADVICE = re.compile(r"\b(?:read[ -]only|advice|advise|suggest\w*|propos\w*|discuss|explain|review|analy[sz]e|analysis|summari[sz]e)\b"
                     r"|只读|分析|讨论|建议|解释|仅查看|仅核对")
_QUOTED = re.compile(r'''“[^”]*”|‘[^’]*’|"[^"]*"|《[^》]*》|「[^」]*」|『[^』]*』|(?<!\w)'[^'\n]+'(?!\w)''')
_SYSTEM = re.compile(r"(?:\bsystems?(?: chains?)?|\bchains?|整机(?:版本)?|方案|系统链?)\s*#\s*\d+")
_COUNT = re.compile(r"\b(?:save|create|store|write)\s+(?:(?:only|exactly|at most|just|a)\s+)*(one|single|two|three|\d+)\b"
                    r"|\b(?:save|store|write)\b[^.;]{0,70}?\b(once|twice)\b"
                    r"|(?:保存|另存|创建|新建|存)[^。；,]{0,32}?([一二两三]|\d+)(?:个|份|条|次|版)")
_NUMBERS = dict.fromkeys(("one", "single", "once", "一"), 1) | dict.fromkeys(("two", "twice", "二", "两"), 2) | {"three": 3, "三": 3}


def _assignment(clause, value):
    """Only a complete replacement value counts, never a substring of an old name."""
    if not value:
        return bool(re.search(r"\bclear\b|清空", clause, re.I))
    target = re.escape(unicodedata.normalize("NFKC", value))
    return bool(re.search(r"(?i:\bto\b|\bas\b|为|改成|=)\s*[“‘\"'《]?" + target
                          + r"[”’\"'》]?\s*(?i:now|in one update|please)?\s*$", clause))


def _request(words):
    """Only action clauses may grant a permission. A reference to an action is insufficient."""
    clause = _REQUEST.sub("", words)
    # A trailing request to see the outcome is not a question about *how*
    # to perform the action. Keep every earlier inquiry and any negation.
    action = re.sub(r"(?:再|并)?看看(?:效果|结果|表现)?怎么样\s*$", "", clause)
    if _INQUIRY.search(action) and not re.search(r"并报告|and report", clause):
        return False
    if any(p.match(action) for p in (_EDIT, _WRITE, _BUILD, _RECORD, _RUN)):
        return not re.match(r"(?:design|model)\s+(?:review|advice|analysis)\b|设计(?:建议|分析|思路)", clause)
    # A Chinese request can put its direct object before the verb.
    return bool(re.match(r"(?:把|将|做(?:一次|一个)|按|照着|照|根据|基于|参照)", action)
                and not re.search(r"概括|总结|介绍|讲解|翻译", action)
                and not _ADVICE.search(re.split(r"为|改成", clause)[0]))


def _file_export(words):
    """Locate the requested file action so its save verb cannot grant design access."""
    if _INQUIRY.search(words) or _READ_ONLY.search(words):
        return None
    export = _EXPORT.search(words.replace("已保存", "   "))
    if not export or not _FILE.search(words):
        return None
    if _BUILD.search(words) and not _FILE.search(words, export.end()):
        return None
    if (_EXPORT.match(_REQUEST.sub("", words)) or _request(words)
            or re.search(r"(?:并|然后|再|\band\s+)$", words[:export.start()])):
        return export
    return None


def _instructions(message):
    """Separate quoted values and attached models from active user instructions."""
    graphs = []
    decoder = json.JSONDecoder()
    end = 0
    chunks = []
    for pos in re.finditer(r"[\[{]", message):
        if pos.start() < end:
            continue
        try:
            value, tail = decoder.raw_decode(message, pos.start())
        except (ValueError, RecursionError):
            continue
        chunks.append(message[end:pos.start()])
        end = tail
        for item in value if isinstance(value, list) else [value]:
            if isinstance(item, dict):
                graph = item.get("graph", item)
                if isinstance(graph, dict) and "nodes" in graph and "title" in graph:
                    graphs.append(graph)
    chunks.append(message[end:])
    text = unicodedata.normalize("NFKC", " ".join(chunks))
    active = []
    # A comma or period inside a note must not expose a second instruction.
    masked = _QUOTED.sub(lambda m: " " * len(m[0]), text)
    cursor = 0
    # Keep a comma-separated verb list under its original negation.
    # A file extension belongs to its action, including names next to CJK text.
    period = r"(?!(?a:\.(?:csv|md|txt|json)\b))(?:(?<!\d)\.|\.(?!\d))"
    boundary = rf"[;。；!！?？\n]|{period}|,(?!\s*(?:#|(?:or |and )?(?:edit|run|save)\b))"
    boundary += r"|\s+and\s+(?=change|set|rename|edit|update)|$"
    for delimiter in re.finditer(boundary, masked, re.I):
        clause = text[cursor:delimiter.start()]
        words = masked[cursor:delimiter.start()].casefold().replace("’", "'")
        cursor = delimiter.end()
        if _RETRACT.search(words):
            # A later sentence may have supplied a label, qualification or
            # explanation. Do not let an earlier grant survive the withdrawal.
            active = [line for line in active if _DENY.search(line[1])]
            continue
        if words.strip():
            active.append((clause, words))
    return active, graphs, bool(_RETRACT.search(masked))


class TaskScope:
    def __init__(self, message, access=None, *, workspace=False):
        # String modes preserve older clients. Unknown modes fail closed.
        if isinstance(access, str):
            access = {"mode": access if access in ("execute", "save_only", "run_only") else "inspect"}
        spec = TaskAccess.model_validate(access if access is not None else {"mode": "execute"})
        self.access = spec
        self.remaining = spec.save_limit
        self.edited = set()
        clauses, self.graphs, self.retracted = _instructions(message)
        positive = []
        export_requested = False
        denied = set()
        self.targets = set()
        self.excluded = set()
        self.named_system = False
        self.fields = {}
        self.protected = set()
        for original, words in clauses:
            negative = _DENY.search(words)
            if negative and re.search(r"\b(?:text|note|attachment|quotation|document)s? cannot\b", words):
                # Limits on what supplied material can authorize are not edits
                # to the user's fields. Never extract a grant from that material.
                continue
            # A limit on additional copies is not a veto on the first save.
            if negative and re.search(r"\b(?:extra|additional|another|second)\b|额外|其他版本|第二份", words):
                self.remaining = min(1, self.remaining) if self.remaining is not None else 1
                if _RUN.search(words):
                    denied.add("run")
                continue
            fields = {k for k, pat in _FIELDS.items() if re.search(pat, words)}
            reference = _SYSTEM.search(words)
            ids = set()
            if reference:
                self.named_system = True
                targets = words[reference.start():].split("instead of")[0]
                ids = {int(n) for n in re.findall(r"#\s*(\d{1,19})\b", targets)}
            if negative or re.search(r"\b(?:unchanged|untouched|intact)\b|保持不变|保留原样|维持原状", words):
                self.protected.update(fields)
                if _RUN.search(words) and ids:
                    self.excluded.update(ids)
                elif _RUN.search(words):
                    denied.add("run")
                if not fields and (_WRITE.search(words) or not _RUN.search(words)):
                    # Leaving source documents alone does not prohibit a separate
                    # simulation or its evidence receipts in the case archive.
                    if workspace and _KEEP_ORIGINALS.fullmatch(words.strip()):
                        denied.add("export")
                        continue
                    # Keeping the layout unchanged still allows an explicitly
                    # requested data export. A general write ban covers both.
                    design_only = (workspace and _DESIGN_OBJECT.search(words) and _EDIT.search(words)
                                   and not (_FILE.search(words) or _READ_ONLY.search(words) or _EXPORT.search(words)))
                    denied.add("design" if design_only else "write")
                if re.search(r"\b(?:authori[sz]e|permission)\b|授权", words):
                    denied.update(("write", "run"))
                continue
            # A missing folder must not turn an export into permission to edit.
            if export := _file_export(words):
                export_requested = True
                words = words[:export.start()]
            if not _request(words):
                if _READ_ONLY.search(words) or (
                        _ADVICE.search(words) and re.search(r"\bonly\b|只|仅", words)):
                    denied.update(("write", "run"))
                continue
            positive.append(words)
            if _RUN.search(words):
                self.targets.update(ids)
            if _EDIT.search(words):
                for key in fields:
                    self.fields.setdefault(key, []).append(original)
            for count in _COUNT.finditer(words):
                token = count[count.lastindex]
                amount = int(token[:5]) if token.isdecimal() else _NUMBERS[token]
                self.remaining = amount if self.remaining is None else min(self.remaining, amount)
        text = " ".join(positive)
        has_run = bool(_RUN.search(text))
        has_write = bool(_WRITE.search(text.replace("已保存", "")) or _RECORD.search(text) or self.fields)
        design = bool(_BUILD.search(text))
        ask_only = bool(_READ_ONLY.search(text) or re.search(r"只分析|仅分析|只建议|仅建议", text))
        if self.retracted and not (has_run or has_write):
            ask_only = True
        self.write = (spec.mode in ("execute", "save_only") and not denied.intersection({"write", "design"}) and not ask_only
                      and (has_write or design or bool(re.search(r"\b(?:run|execute) all\b|执行全部|运行全部", text))))
        self.run = (spec.mode in ("execute", "run_only") and "run" not in denied and not ask_only
                    and not (not has_run and (has_write or _ADVICE.search(text) and re.search(r"\bonly\b|仅|只", text))))
        self.metadata_only = bool(self.fields and not has_run and not re.search(r"\b(?:save|create)\b|保存|新建", text))
        self.exact_graph = len(self.graphs) == 1 and self.remaining == 1
        # Historical free-form clients need to be able to build and execute
        # multi-stage designs. A quoted instruction, bare reference or proposed
        # tool call alone does not select an operation.
        self.revision_requested = bool(_WRITE.search(text) or design or has_run)
        self.chain_run_requested = bool(has_run or design)
        self.record_requested = bool(_RECORD.search(text) or re.search(r"\binventory\b|库存|入库|测量|读数|元件库", text))
        self.evaluation_requested = bool(re.search(r"\b(?:evaluation|adjustment|qualification)\b|评估|装调|调节", text))
        self.persist_design = self.write and design and self.remaining != 0 and not self.metadata_only
        self.adoption_requested = bool(re.search(r"\b(?:adopt|apply)\b|采用", text))
        self.adoption_ids = {int(v) for v in re.findall(r"#\s*(\d{1,19})\b", text)} if self.adoption_requested else set()
        # A request to save an optical revision is not permission to write a file.
        # Use the same quotation and withdrawal filtering as other task operations.
        unrestricted = spec.mode == "execute" and spec.write_tools is None and spec.save_limit is None
        self.capture_files = workspace and unrestricted and (self.run or self.write) and "write" not in denied
        self.export_files = (workspace and export_requested and spec.mode == "execute" and not ({"write", "export"} & denied) and not ask_only
                             and not self.retracted and spec.save_limit is None
                             and (spec.write_tools is None or "write_workspace" in spec.write_tools))

    def check(self, name, args):
        if name == "write_workspace":
            if not self.export_files:
                raise ScopeError("请在任务中明确要求将文件写入工作区。")
            return
        if name in _READ or (name == "edit_project_details" and not args.changes):
            return
        if name == "design_linear_laser" and not self.persist_design:
            if self.run:
                return  # Calculate without changing project facts or storing a design.
            raise ScopeError("本轮未授权计算设计。")
        if name not in _WRITES:
            if not self.run:
                raise ScopeError("本轮不允许执行计算。请保留已有记录。")
            if name == "run_system_chain":
                target = args.chain_id
                ids = self.access.chain_ids
                if (not self.chain_run_requested or (self.named_system and not self.targets)
                        or target in self.excluded or (ids is not None and target not in ids)
                        or (self.targets and target not in self.targets)
                        or (self.retracted and not self.targets)):
                    raise ScopeError("拟执行的整机版本不在本轮授权范围内。")
            return
        allowed = self.access.write_tools
        if (not self.write or (allowed is not None and name not in allowed)
                or (self.metadata_only and name != "edit_project_details")):
            raise ScopeError("本轮不允许这项修改或保存。")
        if name in _REVISIONS and not self.revision_requested:
            raise ScopeError("本轮未指定设计变更。")
        if name in {"create_inventory_item", "update_inventory_item", "record_beam_reading",
                    "capture_component_model"} and not self.record_requested:
            raise ScopeError("本轮未授权记录库存、元件或测量。")
        if name == "save_adjustment_evaluation" and not self.evaluation_requested:
            raise ScopeError("本轮未授权保存调节评估。")
        if name == "adopt_optical_snapshot" and (not self.adoption_requested or
                self.adoption_ids and self.adoption_ids != {args.snapshot_id}):
            raise ScopeError("请明确指定本轮要采用的唯一草稿版本。")
        if name in _REVISIONS and self.remaining == 0:
            raise ScopeError("本轮已达到允许保存的版本数。")
        if name == "edit_project_details":
            for key, value in args.changes.items():
                bound = self.access.project_updates
                authorized = (key in bound and bound[key] == value if bound is not None else
                              any(_assignment(line, value) for line in self.fields.get(key, [])))
                if not authorized or key in self.protected or key in self.edited:
                    raise ScopeError("只允许修改本轮明确指定的工程字段和新值。")
        if name == "save_system_chain" and self.graphs:
            candidates = [g for g in self.graphs if g["title"] == args.graph.title]
            if not candidates and self.exact_graph:
                raise ScopeError("提交的整机名称与本轮给出的模型不同。")
            if candidates and not any(type(args.graph).model_validate(g) == args.graph for g in candidates):
                raise ScopeError("提交的整机参数与本轮给出的模型不同。")

    def applied(self, name, args):
        if name in _REVISIONS and self.remaining is not None:
            self.remaining -= 1
        if name == "edit_project_details":
            self.edited.update(args.changes)
