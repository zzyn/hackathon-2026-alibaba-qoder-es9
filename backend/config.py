"""Runtime configuration. Secrets come only from environment variables (需求 N2)."""
import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent.parent
load_dotenv(ROOT / ".env")


def _llm_key(base_url: str) -> str:
    # Never send the DashScope key to another provider.
    key = os.getenv("LLM_API_KEY", "")
    if not key and "dashscope" in base_url:
        key = os.getenv("DASHSCOPE_API_KEY", "")
    return key


_LLM_BASE = os.getenv("LLM_BASE_URL") or os.getenv("DASHSCOPE_BASE_URL") or "https://api.deepseek.com"


@dataclass
class Settings:
    # Chat model: any OpenAI-compatible endpoint (DeepSeek by default)
    llm_base_url: str = _LLM_BASE
    llm_api_key: str = _llm_key(_LLM_BASE)
    llm_model: str = os.getenv("LLM_MODEL") or os.getenv("QWEN_MODEL") or "deepseek-chat"
    # Embeddings: "local" (fastembed, no API) or "openai" (OpenAI-compatible embeddings endpoint)
    embed_provider: str = os.getenv("EMBED_PROVIDER", "local")
    embed_model: str = os.getenv("EMBED_MODEL", "jinaai/jina-embeddings-v2-base-zh")
    embed_dims: int = int(os.getenv("EMBED_DIMS", "768"))
    embed_base_url: str = os.getenv("EMBED_BASE_URL", "")
    embed_api_key: str = os.getenv("EMBED_API_KEY", "")
    es_url: str = os.getenv("ES_URL", "http://localhost:9200")
    es_api_key: str = os.getenv("ES_API_KEY", "")
    mode: str = os.getenv("STARWARP_MODE", "live")  # live | replay
    tool_timeout_s: float = 10.0
    max_steps: int = 6


settings = Settings()

# Index / data stream names
IDX_EXOPLANETS = "exoplanets"
IDX_PAPERS = "papers"
IDX_LIGHTCURVES = "lightcurves"  # TSDB index (time_series mode), 设计 3.7
DS_ALERTS = "logs-starwarp.alerts-default"
DS_PROPOSALS = "logs-starwarp.proposals-default"
DS_TRACE = "logs-starwarp.trace-default"
