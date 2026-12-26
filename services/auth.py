"""
ASAP Food Trailer - Authentication Service

Session administrateur signée (HMAC-SHA256), mots de passe hachés PBKDF2.
Aucun mot de passe par défaut, aucun jeton non vérifié.
"""

import base64
import hashlib
import hmac
import json
import os
import secrets
import time
from typing import Optional

from fastapi import HTTPException, Request
from fastapi.responses import RedirectResponse
from urllib.parse import quote

from config import settings

COOKIE_NAME = "admin_token"
_PBKDF2_PREFIX = "pbkdf2_sha256"
_PBKDF2_ITERATIONS = 260_000
_EPHEMERAL_SECRET = secrets.token_bytes(32)


def _b64e(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64d(value: str) -> bytes:
    padding = "=" * (-len(value) % 4)
    return base64.urlsafe_b64decode(value + padding)


def _secret() -> bytes:
    if settings.SESSION_SECRET:
        return settings.SESSION_SECRET.encode("utf-8")
    # Sans SESSION_SECRET, les sessions sont valides jusqu'au redémarrage.
    return _EPHEMERAL_SECRET


def create_session(identifier: str) -> str:
    """Create a signed, expiring session token."""
    now = int(time.time())
    payload = {
        "sub": identifier[:200],
        "iat": now,
        "exp": now + settings.SESSION_TTL_HOURS * 3600,
    }
    body = _b64e(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    sig = _b64e(hmac.new(_secret(), body.encode("ascii"), hashlib.sha256).digest())
    return f"{body}.{sig}"


def verify_session(token: Optional[str]) -> Optional[dict]:
    """Return the session payload when the signature and expiry are valid."""
    if not token or "." not in token:
        return None
    body, sig = token.split(".", 1)
    expected = _b64e(hmac.new(_secret(), body.encode("ascii"), hashlib.sha256).digest())
    if not hmac.compare_digest(sig, expected):
        return None
    try:
        payload = json.loads(_b64d(body))
    except Exception:
        return None
    if not isinstance(payload, dict):
        return None
    if int(payload.get("exp", 0)) < int(time.time()):
        return None
    if not payload.get("sub"):
        return None
    return payload


def get_admin_identifier(request: Request) -> Optional[str]:
    payload = verify_session(request.cookies.get(COOKIE_NAME))
    return payload.get("sub") if payload else None


def is_admin(request: Request) -> bool:
    return get_admin_identifier(request) is not None


def require_admin_api(request: Request) -> str:
    """FastAPI dependency for admin-only JSON endpoints."""
    identifier = get_admin_identifier(request)
    if not identifier:
        raise HTTPException(status_code=401, detail="Authentication required")
    return identifier


def require_admin_page(request: Request) -> Optional[RedirectResponse]:
    """Return a redirect when the browser has no valid admin session."""
    if is_admin(request):
        return None
    target = request.url.path or "/admin/dashboard"
    if not target.startswith("/admin"):
        target = "/admin/dashboard"
    return RedirectResponse(f"/admin?next={quote(target)}", status_code=303)


def set_session_cookie(response, identifier: str) -> None:
    token = create_session(identifier)
    response.set_cookie(
        COOKIE_NAME,
        token,
        max_age=settings.SESSION_TTL_HOURS * 3600,
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
        path="/",
    )


def clear_session_cookie(response) -> None:
    response.delete_cookie(COOKIE_NAME, path="/", httponly=True, samesite="lax")


# ─── Mots de passe ─────────────────────────────────────────────

def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, _PBKDF2_ITERATIONS)
    return f"{_PBKDF2_PREFIX}${_PBKDF2_ITERATIONS}${_b64e(salt)}${_b64e(digest)}"


def is_hashed(value: str) -> bool:
    return value.startswith(_PBKDF2_PREFIX + "$")


def verify_password(password: str, stored: str) -> bool:
    if not stored:
        return False
    if not is_hashed(stored):
        # Ancien format en clair : comparaison à temps constant, puis migration.
        return hmac.compare_digest(password, stored)
    try:
        _prefix, iterations, salt_b64, hash_b64 = stored.split("$", 3)
        digest = hashlib.pbkdf2_hmac(
            "sha256", password.encode("utf-8"), _b64d(salt_b64), int(iterations)
        )
        return hmac.compare_digest(_b64e(digest), hash_b64)
    except Exception:
        return False


def _passwords_file() -> str:
    return os.path.join(settings.DATA_DIR, "custom_passwords.json")


def load_custom_passwords() -> dict:
    path = _passwords_file()
    if not os.path.exists(path):
        return {}
    try:
        with open(path, "r", encoding="utf-8") as handle:
            data = json.load(handle)
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _write_custom_passwords(passwords: dict) -> None:
    os.makedirs(settings.DATA_DIR, exist_ok=True)
    path = _passwords_file()
    tmp = f"{path}.tmp"
    with open(tmp, "w", encoding="utf-8") as handle:
        json.dump(passwords, handle, indent=2)
    os.replace(tmp, path)
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass


def save_custom_password(identifier: str, password: str) -> None:
    passwords = load_custom_passwords()
    passwords[identifier.lower()] = hash_password(password)
    _write_custom_passwords(passwords)


def verify_admin_password(identifier: str, password: str) -> bool:
    """Check env password first, then stored custom passwords."""
    if settings.ADMIN_PASSWORD and hmac.compare_digest(password, settings.ADMIN_PASSWORD):
        return True

    identifier = (identifier or "").strip().lower()
    passwords = load_custom_passwords()
    candidates = [
        identifier,
        "default",
        "admin@asapfoodtrailer.com",
    ]
    for key in candidates:
        stored = passwords.get(key)
        if stored and verify_password(password, stored):
            if not is_hashed(stored):
                # Migration silencieuse des anciens mots de passe en clair.
                save_custom_password(key, password)
            return True
    return False


def admin_configured() -> bool:
    """True when at least one login path exists."""
    if settings.ADMIN_PASSWORD:
        return True
    return bool(load_custom_passwords())


# ─── Compatibilité avec l'ancienne API du service ──────────────

class AuthService:
    """Façade de compatibilité (ancien service Firebase).

    Les routes utilisent désormais les fonctions de session ci-dessus.
    """

    def __init__(self):
        self.admin_emails = settings.ADMIN_EMAILS
        self.mode = settings.APP_MODE

    def verify_admin_token(self, token: str) -> dict:
        payload = verify_session(token)
        if not payload:
            return None
        return {"uid": payload["sub"], "email": payload["sub"], "is_admin": True}

    def is_admin_email(self, email: str) -> bool:
        return email in self.admin_emails


auth_service = AuthService()
