"""
ASAP Food Trailer - Configuration centralisée
"""

import os
from dotenv import load_dotenv

load_dotenv()


class Settings:
    # App mode
    APP_MODE = os.getenv("APP_MODE", "postgres")  # "postgres" or "local"
    DEBUG = os.getenv("DEBUG", "true").lower() == "true"

    # Database (Supabase PostgreSQL)
    DATABASE_URL = os.getenv("DATABASE_URL", "")


    # Stream Chat
    STREAM_API_KEY = os.getenv("STREAM_API_KEY", "")
    STREAM_API_SECRET = os.getenv("STREAM_API_SECRET", "")

    # Web Push (VAPID keys)
    VAPID_PUBLIC_KEY = os.getenv("VAPID_PUBLIC_KEY", "")
    VAPID_PRIVATE_KEY = os.getenv("VAPID_PRIVATE_KEY", "")
    VAPID_CLAIMS_EMAIL = os.getenv("VAPID_CLAIMS_EMAIL", "mailto:admin@asapfoodtrailer.com")

    # Admin
    ADMIN_EMAILS = [
        e.strip()
        for e in os.getenv("ADMIN_EMAILS", "admin@asapfoodtrailer.com").split(",")
    ]
    # Mot de passe administrateur unique (env). Vide = connexion refusée sauf
    # mot de passe personnalisé déjà enregistré (data/custom_passwords.json).
    ADMIN_PASSWORD = os.getenv("ADMIN_PASSWORD", "")
    SESSION_SECRET = os.getenv("SESSION_SECRET", "")
    SESSION_TTL_HOURS = int(os.getenv("SESSION_TTL_HOURS", "8"))
    LOGIN_MAX_ATTEMPTS = int(os.getenv("LOGIN_MAX_ATTEMPTS", "5"))
    LOGIN_WINDOW_MINUTES = int(os.getenv("LOGIN_WINDOW_MINUTES", "15"))

    # Site public (canonique). Remplaçable par le domaine de staging.
    SITE_URL = os.getenv("SITE_URL", "https://asapfoodtrucks.site").rstrip("/")

    # Server
    HOST = os.getenv("HOST", "0.0.0.0")
    PORT = int(os.getenv("PORT", "8000"))

    @property
    def cookie_secure(self) -> bool:
        """Secure cookies whenever the public site is served over HTTPS."""
        return self.SITE_URL.startswith("https://")

    # Business Info
    BUSINESS_NAME = os.getenv("BUSINESS_NAME", "ASAP Food Trucks")
    BUSINESS_PHONE = os.getenv("BUSINESS_PHONE", "+12016453364")
    BUSINESS_EMAIL = os.getenv(
        "BUSINESS_EMAIL", "ffoodtruckandtrailerforsaleand@gmail.com"
    )
    BUSINESS_ADDRESS = os.getenv("BUSINESS_ADDRESS", "Houston, TX")
    BUSINESS_CITY = os.getenv("BUSINESS_CITY", "Houston")
    BUSINESS_WHATSAPP = os.getenv("BUSINESS_WHATSAPP", "12104607427")

    # Social Media
    SOCIAL_TIKTOK = os.getenv(
        "SOCIAL_TIKTOK", "https://www.tiktok.com/@baiyeopwu9q?_r=1&_t=ZS-98Id027oVUe"
    )
    SOCIAL_FACEBOOK = os.getenv(
        "SOCIAL_FACEBOOK", "https://www.facebook.com/share/14kEVy1Qsun/?mibextid=wwXIfr"
    )
    SOCIAL_INSTAGRAM = os.getenv(
        "SOCIAL_INSTAGRAM",
        "https://www.instagram.com/asap_trailers?igsh=MTB5ZjNiajFqNGtm&utm_source=qr",
    )
    SOCIAL_X = os.getenv(
        "SOCIAL_X", "https://x.com/asapfoodtrucks?s=11"
    )

    # Paths
    BASE_DIR = os.path.dirname(os.path.abspath(__file__))
    TEMPLATES_DIR = os.path.join(BASE_DIR, "templates")
    STATIC_DIR = os.path.join(BASE_DIR, "assets")
    DATA_DIR = os.path.join(BASE_DIR, "data")
    UPLOAD_DIR = os.path.join(BASE_DIR, "uploads")


settings = Settings()
