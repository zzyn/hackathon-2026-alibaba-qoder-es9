from functools import lru_cache

from elasticsearch import Elasticsearch

from backend.config import settings


@lru_cache
def es() -> Elasticsearch:
    kw = {"request_timeout": 10}
    if settings.es_api_key:
        kw["api_key"] = settings.es_api_key
    return Elasticsearch(settings.es_url, **kw)
