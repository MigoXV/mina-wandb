import hashlib
import hmac
from secrets import token_bytes

from mina_wandb.services.errors import AccessDenied

SDK_PLACEHOLDER_KEY = "0" * 40


def constant_equal(value, expected):
    return hmac.compare_digest(value.encode(), expected.encode())


class Credentials:
    def __init__(self, secret: str | None, admin: str | None):
        if (secret is not None or admin is not None) and (len(secret or "") < 32 or len(admin or "") < 24):
            raise ValueError("配置至少 32 字符的签名密钥和至少 24 字符的管理凭据")
        self.secret = secret.encode() if secret is not None else token_bytes(32)
        self.admin = admin

    def sign(self, value):
        return hmac.new(self.secret, value.encode(), hashlib.sha256).hexdigest()

    def writer(self, run_id):
        if self.admin is None:
            return SDK_PLACEHOLDER_KEY
        return self.sign("writer:" + run_id)[:40]

    def allows_admin(self, key: str) -> bool:
        return self.admin is None or constant_equal(key, self.admin)

    def run_writer(self, key: str, run_id: str | None = None):
        if self.admin is None:
            return
        if run_id and constant_equal(key, self.writer(run_id)):
            return key
        if not run_id and len(key) == 40:
            return key
        raise AccessDenied("Run 写入凭据无效")
