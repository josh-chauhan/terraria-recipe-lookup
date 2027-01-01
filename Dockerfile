FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY app.py accounts.py migrate_sqlite_to_postgres.py terraria.db ./

EXPOSE 5000

# Threads keep slow wiki image requests from blocking searches.
CMD ["gunicorn", "--bind", "0.0.0.0:5000", "--threads", "8", "app:app"]
