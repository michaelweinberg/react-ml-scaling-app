# Build from the repository root, because the image also needs model/:
#   docker build -f pricing-api/Dockerfile -t pricing-api .
FROM python:3.13-slim

COPY --from=ghcr.io/astral-sh/uv:0.9 /uv /usr/local/bin/uv

WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    PATH="/app/.venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    MODEL_PATH=/app/price_model.onnx

# Dependencies first, so code changes do not reinstall them.
COPY pricing-api/pyproject.toml pricing-api/uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project

COPY pricing-api/main.py ./
COPY model/price_model.onnx ./

USER nobody
EXPOSE 8000
# One worker per pod: scaling is by replica count, and the Prometheus registry
# is per process.
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]
