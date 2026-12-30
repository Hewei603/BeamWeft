"""Schema metadata for existing library tables. No active agent reads or writes these records."""
from sqlalchemy import Column, DateTime, ForeignKey, Integer, JSON, String, Text
from sqlalchemy.orm import relationship
from sqlalchemy.sql import func

from ..database import Base


class AgentSessionSummary(Base):
    __tablename__ = "agent_session_summaries"

    id = Column(Integer, primary_key=True, index=True)
    session_id = Column(Integer, ForeignKey("agent_chat_sessions.id"), nullable=False, index=True)
    summary = Column(Text, nullable=False)
    message_count = Column(Integer, default=0)
    last_message_id = Column(Integer, ForeignKey("agent_chat_messages.id"), nullable=True)
    metadata_json = Column(JSON, default=dict)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), onupdate=func.now())

    session = relationship("AgentChatSession")


class AgentMemoryItem(Base):
    __tablename__ = "agent_memory_items"

    id = Column(Integer, primary_key=True, index=True)
    session_id = Column(Integer, ForeignKey("agent_chat_sessions.id"), nullable=True, index=True)
    case_id = Column(Integer, ForeignKey("experiment_cases.id"), nullable=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=True, index=True)
    memory_type = Column(String(50), default="fact", index=True)
    content = Column(Text, nullable=False)
    importance = Column(Integer, default=1, index=True)
    source_message_id = Column(Integer, ForeignKey("agent_chat_messages.id"), nullable=True)
    metadata_json = Column(JSON, default=dict)
    created_at = Column(DateTime(timezone=True), server_default=func.now())

    session = relationship("AgentChatSession")
