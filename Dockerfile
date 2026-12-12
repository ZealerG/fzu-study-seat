FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HOST=0.0.0.0 \
    PORT=8765

WORKDIR /app

RUN pip install --no-cache-dir "pycryptodome>=3.20" && \
    adduser --disabled-password --gecos "" --no-create-home app

COPY --chown=app:app login_server.py reserve.html advanced.html app.js seat_layout.js ./
COPY --chown=app:app assets ./assets

USER app
EXPOSE 8765

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8765/api/health', timeout=3)" || exit 1

CMD ["python", "-u", "login_server.py"]
