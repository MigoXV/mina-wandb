import os
from pathlib import Path

WORKER = Path(__file__).with_name("sdk_worker.py").resolve()


def sdk_environment(target, key, directory):
    env = {name: value for name, value in os.environ.items()
           if not name.startswith("WANDB_") and name != "MINA_WANDB_ADMIN_KEY"}
    env.update(WANDB_BASE_URL=target, WANDB_API_KEY=key, WANDB_MODE="online", WANDB_DIR=directory,
               WANDB_CONFIG_DIR=directory, WANDB_CACHE_DIR=directory, WANDB_DATA_DIR=directory,
               WANDB_CONSOLE="off")
    return env
