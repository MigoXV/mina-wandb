import re
from time import time

from mina_wandb.services.credentials import constant_equal


def upload_url(base, auth, route, token_scope):
    expires = int(time()) + 1800
    token = auth.sign(f"sdk-upload:{expires}:{token_scope}")
    return f"{base}{route}?expires={expires}&grant={token}"


def upload_granted(auth, token_scope, expires, token):
    return (bool(re.fullmatch(r"[0-9]{1,12}", expires)) and int(expires) >= time()
            and constant_equal(token, auth.sign(f"sdk-upload:{expires}:{token_scope}")))
