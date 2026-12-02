import wandb


# The official SDK requires a key. Mina ignores it for internal reporting.
settings = wandb.Settings(api_key="0" * 40)
with wandb.init(project="mina-example", settings=settings) as run:
    for step in range(5):
        run.log({"loss": 1 / (step + 1)}, step=step)
print(run.url)
