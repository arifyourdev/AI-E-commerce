# syntax=docker/dockerfile:1
# Chat service (Module 9). Build context: the repository root (see compose.yaml).
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_DEFAULT_TIMEOUT=60

WORKDIR /srv/chat
COPY apps/chat/requirements.lock ./
RUN pip install -r requirements.lock

COPY apps/chat/app ./app

RUN useradd --system --uid 10001 chat
USER chat

EXPOSE 8000
HEALTHCHECK --interval=10s --timeout=3s --retries=5 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=2).status == 200 else 1)"

# One worker per container; scale with replicas (architecture §2: stateless, history in Redis).
ENV CHAT_HOST=0.0.0.0 CHAT_PORT=8000
CMD ["python", "-m", "app.main"]
