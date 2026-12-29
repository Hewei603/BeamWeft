"""Short-lived checkpoints for editable, directed transverse-field chains.

Keep complete complex fields at registered interfaces. A spot size cannot
restart propagation. Each grid is keyed separately, including its pitch and
the entire upstream dependency tree. The caller still validates convergence.
"""
from collections import Counter, OrderedDict
from copy import deepcopy
from hashlib import sha256
import json
from threading import Lock
from weakref import ref

from ..models import ExperimentCase
from .authoring import layout_receipt


def _digest(value):
    return sha256(json.dumps(value, separators=(",", ":"), ensure_ascii=False,
                             allow_nan=False).encode()).hexdigest()


class _Store:
    """Process-wide budget across windows, cases, live previews and grids."""
    def __init__(self, capacity=64 * 1024**2):
        self.capacity = capacity
        self.lock = Lock()
        self.entries = OrderedDict()
        self.size = 0

    def get(self, key):
        with self.lock:
            if key not in self.entries:
                return None
            self.entries.move_to_end(key)
            return self.entries[key][1]

    def put(self, key, checkpoint, size):
        if size > self.capacity:
            return
        with self.lock:
            if key in self.entries:
                return
            while self.size + size > self.capacity or len(self.entries) >= 192:
                self.size -= self.entries.popitem(last=False)[1][0]
            self.entries[key] = size, checkpoint
            self.size += size


_store = _Store()
_lists = ("segments", "conversions", "interfaces", "receivers")


class SectionCheckpoints:
    """Per-execution fingerprints and accounting. Entries never enter packages."""

    @classmethod
    def for_case(cls, db, case_id, *, fresh=False):
        # An SQLite case number can be reused after deleting the previous case.
        created = db.query(ExperimentCase.created_at).filter_by(id=case_id).scalar()
        return cls(db.get_bind(), (case_id, created), fresh=fresh)

    def __init__(self, engine, case_id, *, fresh=False):
        # Live preview uses the owning engine, not its disposable scratch store.
        self.scope = ref(engine), case_id
        self.fresh = fresh
        self.reused = Counter()
        self.computed = Counter()
        self.fingerprints = {}
        self.records = {}

    def _study(self, state, uid):
        if uid not in self.records:
            record = state.records.get(uid)
            if not record or (record.get("solver_receipt") or {}).get("opaque_state"):
                return None
            # Preview-local record IDs may be reused for completely different
            # data. Include the actual resolved values and frozen result.
            self.records[uid] = _digest([record.get(k) for k in ("inputs", "output", "solver_receipt")])
        return self.records[uid]

    def key(self, state, section, studies, inputs, outputs, descriptor, parents):
        # Computed once per execution, shared by all attempted resolutions.
        uid = section.uid
        if uid not in self.fingerprints:
            dependencies = [node.uid for node in studies]
            if descriptor and descriptor.node not in dependencies:
                dependencies.append(descriptor.node)
            records = [self._study(state, name) for name in dependencies]
            upstream = [parents[link.from_.node] for link in inputs]
            receipt = layout_receipt(section.project)
            if None in upstream or None in records or receipt.get("opaque_state"):
                self.fingerprints[uid] = None
            else:
                relevant = {uid, *dependencies}
                edges = [edge.model_dump() for edge in state.graph.edges
                         if edge.from_node in relevant or edge.to_node in relevant]
                self.fingerprints[uid] = _digest([
                    section.model_dump(mode="json"), receipt["sha256"],
                    [node.model_dump(mode="json") for node in studies], edges,
                    vars(descriptor) if descriptor else None, records,
                    [link.model_dump() for link in inputs], upstream,
                    [link.from_.model_dump() for link in outputs],
                ])
        parents[uid] = fingerprint = self.fingerprints[uid]
        return (self.scope, fingerprint, state.cells, state.spacing) if fingerprint else None

    def restore(self, key, state, uid, stations):
        cached = _store.get(key) if key and not self.fresh else None
        if cached is None:
            self.computed[uid] += 1
            return False
        # Origin placement and receiver checks mutate the report after the
        # solve. Never let them alter the checkpoint or another active request.
        lists, endpoints, fields, unit, diagnostics = deepcopy(cached)
        for name, items in lists.items():
            getattr(state, name).extend(items)
        stations.update(endpoints)
        state.saved_fields.update(fields)
        if unit:
            state.unit_power_sources.add(uid)
        state.sampling_diagnostics.update(diagnostics)
        self.reused[uid] += 1
        return True

    @staticmethod
    def start(state):
        return {name: len(getattr(state, name)) for name in _lists}

    @staticmethod
    def save(key, state, uid, stations, start):
        if not key:
            return
        lists = {name: getattr(state, name)[offset:] for name, offset in start.items()}
        endpoints = {k: v for k, v in stations.items() if k[0] == uid}
        fields = {row["uid"]: state.saved_fields[row["uid"]] for row in lists["receivers"]}
        # Charge packed c64 payloads at actual size, plus a conservative
        # allowance for Python objects, numeric rows and short metadata.
        size = (8192 + 8 * len(json.dumps(lists))
                + sum(len(light.samples) + 4096 for values, _ in endpoints.values() for light in values.values())
                + sum(len(field["samples"]) + 4096 for field in fields.values()))
        checkpoint = lists, endpoints, fields, uid in state.unit_power_sources, state.sampling_diagnostics
        _store.put(key, deepcopy(checkpoint), size)

    def report(self):
        return {uid: {"reused": self.reused[uid], "computed": self.computed[uid]}
                for uid in self.fingerprints}
