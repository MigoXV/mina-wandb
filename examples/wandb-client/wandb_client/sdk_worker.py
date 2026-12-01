"""Run the pinned SDK in a temporary training directory and a separate process."""

from contextlib import redirect_stdout
import json
import sys
import signal
from threading import Event

import wandb


def init(fixture):
    settings = wandb.Settings(init_timeout=5, finish_timeout=10, x_disable_stats=True,
                             x_disable_meta=True, disable_git=True, disable_code=True,
                             x_file_stream_transmit_interval=1)
    return wandb.init(entity=fixture["entity"], project=fixture["project"], id=fixture["id"],
                      name=fixture["name"], settings=settings, config=fixture["config"])


def interactive():
    output = sys.stdout
    with redirect_stdout(sys.stderr):
        run = init(json.loads(sys.stdin.readline()))
        print("ready", file=output, flush=True)
        for line in sys.stdin:
            command = json.loads(line)
            if command["action"] == "finish":
                run.finish()
                print("finished", file=output, flush=True)
                return
            run.log(command["sample"])
            print("logged", file=output, flush=True)
        run.finish()


def main():
    from visual_samples import visual_samples

    fixture = json.load(sys.stdin)
    output = sys.stdout
    stopped = Event()
    signal.signal(signal.SIGTERM, lambda *_: stopped.set())
    with redirect_stdout(sys.stderr):
        run = init(fixture)
        incremental = wandb.Table(columns=["步数", "损失"], log_mode="INCREMENTAL")
        for index, sample in enumerate(fixture["samples"]):
            if stopped.is_set() or (index and stopped.wait(fixture["interval"])):
                break
            payload = {**sample, **visual_samples(run)} if not index else sample.copy()
            if index < 2:
                incremental.add_data(sample["trainer/global_step"], sample["train/loss"])
                payload["eval/incremental"] = incremental
            run.log(payload)
            print(json.dumps({"type": "sample", "sample": sample}), file=output, flush=True)
        run.summary["eval/score"] = fixture["score"]
        run.finish()


if __name__ == "__main__":
    if sys.argv[1:] == ["interactive"]:
        interactive()
    else:
        main()
