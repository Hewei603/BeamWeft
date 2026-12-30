"""Validated agent requests, conclusions and interruption receipts."""
from typing import Any, Literal

from pydantic import Field, model_validator

from ..study_api import StrictInput
from ..inventory.crystals import ManualItemCreate, ManualItemPatch


class InventoryEvidence(StrictInput):
    source_quote: str = Field(min_length=1, max_length=2000, description="Literal inventory creation/correction instruction from this run's human request, not a generated plan or old chat.")
    source_attachment_ids: list[int] = Field(default_factory=list, max_length=20, description="Actual case attachment IDs supporting the component specification.")
    unverified_fields: list[str] = Field(default_factory=list, max_length=30, description="Top-level inventory fields to withdraw. Within a partially known crystal, store each reported section in order, leave its unknown properties null and retain its other measurements. Mark crystal_spec here only when the entire structure has no evidentiary basis.")
    uncertainty_notes: list[str] = Field(default_factory=list, max_length=30, description="Uncertain readings and hypotheses, never confirmed physical specifications. Preserve literal label text in raw_spec.")
    stock_confirmed: bool = Field(default=False, description="True only when current user evidence establishes actual owned stock/quantity. Otherwise a new record has quantity 0; it is not an available laboratory part.")


class AgentInventoryItem(ManualItemCreate):
    """Keep the published tool schema reference while using the shared inventory fields."""


class CreateInventoryItem(InventoryEvidence):
    item: AgentInventoryItem


class UpdateInventoryItem(InventoryEvidence):
    inventory_id: int = Field(gt=0)
    patch: ManualItemPatch


class Question(StrictInput):
    question: str = Field(min_length=1)
    why: str = Field(min_length=1, description="Which decision or calculation this unlocks")
    how_to_obtain: str = Field(min_length=1, description="Practical measurement, label, datasheet, or observation to obtain the information")
    expected_format: str = Field(min_length=1, description="Units and an example reply")


class Fact(StrictInput):
    statement: str
    source: str = Field(default="", description="User message, attachment id, inventory id, or actual tool call id; never fabricated")
    kind: Literal["user_stated", "document", "calculated", "hypothesis"]


class Finish(StrictInput):
    status: Literal["completed", "partial", "needs_input", "unsupported"]
    summary: str = Field(min_length=1, max_length=16000)
    explanation_only: bool = Field(default=False, strict=True, exclude_if=lambda value: not value,
        description="True only for a conceptual or help answer with no requested computation, measurement, or project change.")
    findings: list[str] = Field(default_factory=list, max_length=30)
    facts: list[Fact] = Field(default_factory=list, max_length=50)
    assumptions: list[str] = Field(default_factory=list, max_length=30)
    questions: list[Question] = Field(default_factory=list, max_length=6)
    next_steps: list[str] = Field(default_factory=list, max_length=20)
    evidence_tool_call_ids: list[int] = Field(default_factory=list, description="Persisted call ids returned by executed tools, not model call ids")
    diagnostic_tool_call_ids: list[int] = Field(default_factory=list, exclude_if=lambda ids: not ids,
        description="Failed, partial or needs-input calls that establish why an input or calculation could not be verified.")

    @model_validator(mode="after")
    def outcome(self):
        if self.status == "needs_input" and not self.questions:
            raise ValueError("needs_input requires an actionable question including how to obtain the missing information")
        if self.status == "completed" and self.questions:
            raise ValueError("Required unanswered questions mean partial or needs_input, not completed")
        if self.status == "unsupported" and not self.next_steps:
            raise ValueError("unsupported requires a concrete alternative or next step")
        return self


class HandoffRecord(StrictInput):
    tool_call_id: int
    summary: str


class HandoffProgress(HandoffRecord):
    kind: Literal["discovery", "source", "snapshot", "calculation", "operation"]


class HandoffAction(StrictInput):
    actor: str
    action: str
    kind: Literal["review_settings", "inspect_record", "supply_information", "check_owner", "continue_after_fix", "external_action"]


class FailureHandoff(StrictInput):
    category: str
    reason: str
    basis: str = ""
    progress: list[HandoffProgress]
    progress_summary: str
    diagnostics: list[HandoffRecord]
    remaining: str
    next_steps: list[HandoffAction]


class InterruptedResult(Finish):
    """Outcome persisted by the host when there is no final model answer."""
    status: Literal["partial", "failed", "cancelled", "unverified"]
    failure_handoff: FailureHandoff


class InventoryQuery(StrictInput):
    query: str = ""
    category: str | None = None
    offset: int = Field(default=0, ge=0)
    limit: int = Field(default=40, ge=1, le=100)


class AttachmentQuery(StrictInput):
    attachment_id: int | None = Field(None, gt=0, description="Read this original. Omit to browse archived files.")
    offset: int = Field(default=0, ge=0)
    limit: int = Field(default=12000, ge=100, le=20000)
    query: str = Field("", max_length=255, description="Match all space-separated text fragments in the archived path or filename.")
    before_id: int | None = Field(None, gt=0, description="Continue a directory listing before this ID.")
    page_size: int = Field(16, ge=1, le=24)

    @model_validator(mode="after")
    def read_or_browse(self):
        if self.attachment_id is not None and (self.query.strip() or self.before_id is not None):
            raise ValueError("按编号读取原件时无需填写目录搜索条件。")
        if self.attachment_id is None and self.offset:
            raise ValueError("读取原件内容的偏移量需要原件编号，目录翻页请用 before_id。")
        return self


class ArtifactQuery(StrictInput):
    content_id: int | None = Field(default=None, gt=0)
    path: str | list[str | int] = Field(default="", description="Path within the stored content. Dot-separated shorthand or an exact array of keys and zero-based indices. Use an array for port names containing dots.")
    offset: int | None = Field(default=None, ge=0, description="Read a page of a stored list or object. For scientific studies, path=['available_outputs'] enumerates the exact connectable port keys.")
    limit: int = Field(default=24, ge=1, le=24, description="Page size when offset is supplied.")
    content_type: str | None = Field(default=None, max_length=50, description="When listing case records, optionally filter by kind, e.g. scientific_study.")
    before_id: int | None = Field(default=None, gt=0, description="Cursor for earlier case records")

    @model_validator(mode="after")
    def lookup_or_list(self):
        if (self.path or self.offset is not None) and self.content_id is None:
            raise ValueError("读取结果字段时请指定记录编号。")
        if self.content_id is not None and (self.content_type is not None or self.before_id is not None):
            raise ValueError("请按编号读取，或通过筛选条件列出记录。")
        return self


class ToolResultQuery(StrictInput):
    tool_call_id: int
    path: str | list[str | int] = Field(default="", description="Path within saved output. Copy the path from read_original, or give dot-separated keys/indices. An array preserves literal keys containing dots. The message wrapper result is outside the saved output.")
    offset: int | None = Field(default=None, ge=0, description="Read a page of a saved list, or of an object's fields in sorted key order, starting at this zero-based index.")
    limit: int = Field(default=24, ge=1, le=24, description="Number of original items when offset is supplied.")


class HistoryQuery(StrictInput):
    before_id: int | None = None
    limit: int = Field(default=20, ge=1, le=50)


class KnowledgeQuery(StrictInput):
    query: str = Field(min_length=1)
    top_k: int = Field(default=5, ge=1, le=10)


class LiteratureQuery(StrictInput):
    query: str = Field(min_length=1)
    max_results: int = Field(default=8, ge=1, le=20)
    year_from: int | None = None
    sort: Literal["relevance", "citations", "year"] = "relevance"


class ComponentMatch(StrictInput):
    requirement: dict[str, Any] = Field(description="Inventory evaluator requirement: category, quantity, roc_mm ('flat' or signed mm), roc_tol_pct, min_diameter_mm, surfaces=[{wavelength_nm:1064, function:'HR', min_R_pct:99.8}]. Unknown properties remain unverified, not automatically matched.")


class LinearDesign(StrictInput):
    message: str = Field(default="", description="Optional purpose of this call. The user's original request supplies the evidence.")
    assumption_policy: Literal["evidence_only", "exploratory"] = Field(
        default="evidence_only",
        description="Use evidence_only for calculations on documented inputs. Choose exploratory when the goal calls for proposing and comparing conditional designs with stated engineering assumptions.",
    )


class SavedAnalysis(StrictInput):
    content_id: int
    candidate: int = Field(default=1, ge=1, le=5)
    mode: Literal["cavity", "pump"] = "cavity"
    output_gap_mm: float | None = Field(default=None, ge=.001, le=2000)
    thermal_focal_mm: float | None = Field(default=None, gt=0, allow_inf_nan=False, description="Air-equivalent thermal focal length in mm.")
    thermal_f_mm: float | None = Field(default=None, ge=1, le=1e7, description="Physical focal length inside crystal; general analyze_optical_system uses air-equivalent f=thermal_f_mm/n instead.")
    samples: int = Field(default=900, ge=100, le=5000)


class ToolHelp(StrictInput):
    name: str
