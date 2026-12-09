"""PostgreSQL bağlantısı ve işlem yaşam döngüsü."""

from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

import psycopg
from dotenv import dotenv_values


ENV_PATH = Path(__file__).with_name(".env")


class DatabaseConfigurationError(RuntimeError):
    """Uygulama bağlantı ayarları eksik veya geçersiz."""


@contextmanager
def transaction() -> Iterator[psycopg.Connection]:
    """Bir bağlantı açar ve işlemi sonuçlandırdıktan sonra kapatır."""
    config = dotenv_values(ENV_PATH, interpolate=False, encoding="utf-8")
    required = ("PGHOST", "PGPORT", "PGDATABASE", "PGUSER", "PGPASSWORD")
    missing = [name for name in required if not config.get(name)]
    if missing:
        raise DatabaseConfigurationError(
            "backend/.env dosyasında eksik ayarlar: " + ", ".join(missing)
        )
    if config["PGUSER"] != "kuafor_backend":
        raise DatabaseConfigurationError("PGUSER kuafor_backend olmalıdır.")

    with psycopg.connect(
        host=config["PGHOST"],
        port=config["PGPORT"],
        dbname=config["PGDATABASE"],
        user=config["PGUSER"],
        password=config["PGPASSWORD"],
        connect_timeout=3,
        options="-c timezone=Europe/Istanbul",
    ) as connection:
        connection.isolation_level = psycopg.IsolationLevel.READ_COMMITTED
        # Commit iç kapsamda çalışır. Hatası dış kapsama ulaşır ve bağlantı kapanır.
        with connection.transaction():
            yield connection
