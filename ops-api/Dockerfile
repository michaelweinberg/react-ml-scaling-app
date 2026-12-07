# Build from the repository root, because the image also needs load/job.yaml:
#   docker build -f ops-api/Dockerfile -t ops-api .
FROM python:3.13-slim

COPY --from=ghcr.io/astral-sh/uv:0.9 /uv /usr/local/bin/uv

WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    PATH="/app/.venv/bin:$PATH" \
    PYTHONUNBUFFERED=1

# Dependencies first, so code changes do not reinstall them.
COPY ops-api/pyproject.toml ops-api/uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project

COPY ops-api/main.py ops-api/queries.json load/job.yaml ./

USER nobody
EXPOSE 8000
CMD ["uvicorn", "--factory", "main:in_cluster_app", "--host", "0.0.0.0", "--port", "8000"]
