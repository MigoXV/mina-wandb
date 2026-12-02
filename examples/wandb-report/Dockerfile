FROM python:3.10-slim-bookworm

WORKDIR /example
RUN python -m pip install --no-cache-dir wandb==0.28.0
COPY report.py ./

CMD ["python", "report.py"]
