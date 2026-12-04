import json
import math


def finite(v):
    if isinstance(v, bool) or not isinstance(v, (float, int)):
        return False
    try:
        return math.isfinite(v)
    except OverflowError:
        return False


def countable(v, default):
    if finite(v) and 0 <= v <= 2**53 - 1 and int(v) == v:
        return int(v)
    return default


def scalars(event):
    return {
        k: float(v) for k, v in event.items()
        if k and len(k) <= 200 and not k.startswith("_")
        and k != "trainer/global_step" and finite(v)
    }


def parse_record(line):
    try:
        result = json.loads(line)
    except (ValueError, TypeError) as exc:
        raise ValueError("Invalid NDJSON record") from exc
    if not isinstance(result, dict):
        raise ValueError("Expected a JSON object")
    return result
