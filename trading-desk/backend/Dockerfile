FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt && useradd --system --uid 10001 desk
COPY --chown=10001:10001 desk ./desk
USER 10001
CMD ["uvicorn", "desk.api:app_from_env", "--factory", "--host", "0.0.0.0", "--port", "8787", "--no-access-log"]
