"""Chat (OpenAI-compatible, DeepSeek by default) and embeddings (local fastembed by default)."""
from functools import lru_cache

from openai import AsyncOpenAI, OpenAI

from backend.config import settings


@lru_cache
def chat_client() -> AsyncOpenAI:
    if not settings.llm_api_key:
        raise RuntimeError("未配置 LLM_API_KEY（见 .env.example）")
    return AsyncOpenAI(api_key=settings.llm_api_key, base_url=settings.llm_base_url, timeout=60)


@lru_cache
def _local_model():
    from fastembed import TextEmbedding

    return TextEmbedding(settings.embed_model)


def embed(texts: list[str]) -> list[list[float]]:
    if settings.embed_provider == "local":
        vecs = [v.tolist() for v in _local_model().embed(texts, batch_size=16)]
    else:
        if not settings.embed_api_key:
            raise RuntimeError("EMBED_PROVIDER=openai 需要 EMBED_API_KEY")
        client = OpenAI(api_key=settings.embed_api_key, base_url=settings.embed_base_url, timeout=30)
        vecs = []
        for i in range(0, len(texts), 10):
            r = client.embeddings.create(model=settings.embed_model, input=texts[i:i + 10],
                                         dimensions=settings.embed_dims, encoding_format="float")
            vecs += [d.embedding for d in sorted(r.data, key=lambda d: d.index)]
    if vecs and len(vecs[0]) != settings.embed_dims:
        raise RuntimeError(f"嵌入维度 {len(vecs[0])} 与 EMBED_DIMS={settings.embed_dims} 不一致")
    return vecs
