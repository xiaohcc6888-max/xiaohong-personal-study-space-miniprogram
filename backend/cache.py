"""Redis is an optional optimization; authorization always uses PostgreSQL."""
import hashlib
import json
import os
import secrets
from typing import Callable

import redis


class UserCache:
    def __init__(self, url=None):
        url = url if url is not None else os.getenv("REDIS_URL", "")
        self.client = redis.Redis.from_url(url, socket_connect_timeout=.4, socket_timeout=.4, decode_responses=True) if url else None

    def _key(self, user_id, resource):
        # The database user id is obtained AFTER authenticating, never from user input.
        namespace = hashlib.sha256(user_id.encode()).hexdigest()
        version_key = f"learning:v1:version:{namespace}"
        version = self.client.get(version_key)
        if not version:
            self.client.set(version_key, secrets.token_hex(12), nx=True)
            version = self.client.get(version_key)
        if not version:
            raise redis.RedisError("cache epoch unavailable")
        digest = hashlib.sha256(resource.encode()).hexdigest()
        return f"learning:v1:data:{namespace}:{version}:{digest}"

    def read(self, user_id: str, resource: str, loader: Callable, ttl=30):
        if self.client:
            try:
                key = self._key(user_id, resource)
                stored = self.client.get(key)
                if stored is not None:
                    return json.loads(stored)
            except (redis.RedisError, ValueError):
                key = None
        else:
            key = None
        result = loader()
        if self.client and key:
            try:
                self.client.set(key, json.dumps(result, ensure_ascii=False), ex=ttl)
            except redis.RedisError:
                pass
        return result

    def invalidate(self, user_id):
        if not self.client:
            return
        namespace = hashlib.sha256(user_id.encode()).hexdigest()
        try:
            # Random versions avoid old keys becoming valid again if an epoch key expires.
            self.client.set(f"learning:v1:version:{namespace}", secrets.token_hex(12))
        except redis.RedisError:
            pass

    def rate_allowed(self, scope: str, limit=20, seconds=60):
        if not self.client:
            return True
        key = "learning:v1:rate:" + hashlib.sha256(scope.encode()).hexdigest()
        try:
            # INCR + expiry is atomic across API workers.
            count = self.client.eval("local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]) end; return n",1,key,seconds)
            return count <= limit
        except redis.RedisError:
            # Local deployment remains usable; publish only with gateway-level fallback limits.
            return True


cache = UserCache()
