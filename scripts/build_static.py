#!/usr/bin/env python3
"""
ASAP Food Trucks — static site generator for GitHub Pages.

Renders the existing Jinja templates with live data read from Supabase
(public anon key + RLS: trucks, testimonials, settings are public read).
The output lands in ./dist and is deployed by GitHub Actions.

No secret is required: every value in site.config.json is public by design
(Supabase anon key, VAPID public key, Cloudinary cloud name).
"""
import json
import os
import shutil
import sys
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

DIST = ROOT / "dist"
TEMPLATES = ROOT / "templates"
ASSETS = ROOT / "assets"


def load_config() -> dict:
    cfg = {}
    cfg_path = ROOT / "site.config.json"
    if cfg_path.exists():
        cfg = json.loads(cfg_path.read_text(encoding="utf-8"))

    # Local .env support (only fills values not already supplied)
    env_file = ROOT / ".env"
    env_vals = {}
    if env_file.exists():
        for line in env_file.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            env_vals[k.strip()] = v.strip().strip('"').strip("'")

    def pick(env_keys, cfg_key, default=""):
        for k in env_keys:
            if os.environ.get(k):
                return os.environ[k]
        if cfg_key in cfg and cfg.get(cfg_key):
            return cfg[cfg_key]
        for k in env_keys:
            if env_vals.get(k):
                return env_vals[k]
        return default

    resolved = {
        "siteUrl": pick(["SITE_URL", "siteUrl"], "siteUrl", "https://asapfoodtrucks.site").rstrip("/"),
        "supabaseUrl": pick(["SUPABASE_URL", "supabaseUrl"], "supabaseUrl").rstrip("/"),
        "supabaseAnonKey": pick(["SUPABASE_ANON_KEY", "supabaseAnonKey"], "supabaseAnonKey"),
        "cloudinaryCloudName": pick(["CLOUDINARY_CLOUD_NAME", "cloudinaryCloudName"], "cloudinaryCloudName"),
        "vapidPublicKey": pick(["VAPID_PUBLIC_KEY", "vapidPublicKey"], "vapidPublicKey"),
    }
    if not resolved["supabaseUrl"] or not resolved["supabaseAnonKey"]:
        raise SystemExit("SUPABASE_URL / SUPABASE_ANON_KEY manquants (site.config.json ou variables d'environnement).")

    # Make config values visible to services.seo / config.py
    os.environ["SITE_URL"] = resolved["siteUrl"]
    if resolved["cloudinaryCloudName"]:
        os.environ.setdefault("CLOUDINARY_CLOUD_NAME", resolved["cloudinaryCloudName"])
    return resolved


def supabase_get(cfg: dict, table: str, params: dict) -> list:
    qs = urllib.parse.urlencode(params)
    url = f"{cfg['supabaseUrl']}/rest/v1/{table}?{qs}"
    req = urllib.request.Request(
        url,
        headers={
            "apikey": cfg["supabaseAnonKey"],
            "Authorization": "Bearer " + cfg["supabaseAnonKey"],
            "Accept": "application/json",
        },
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def fresh_seo():
    # Imported after SITE_URL has been set in os.environ.
    from services.seo import seo_service
    return seo_service


def optimize_cloudinary_url(url: str, width: int = 600, fmt: str = "webp", quality: str = "auto") -> str:
    if not url:
        return ""
    if "res.cloudinary.com" in url and "/image/upload/" in url:
        if "/image/upload/f_" in url or "/image/upload/w_" in url:
            return url
        parts = url.split("/image/upload/", 1)
        transform = f"f_{fmt},q_{quality},w_{width},c_limit"
        return f"{parts[0]}/image/upload/{transform}/{parts[1]}"
    if "images.unsplash.com" in url:
        sep = "&" if "?" in url else "?"
        return f"{url}{sep}w={width}&q=75&fm=webp"
    return url


class FakeURL:
    def __init__(self, path: str):
        self.path = path
        self.query = ""
        self.scheme = "https"
        self.netloc = ""


class FakeRequest:
    def __init__(self, path: str):
        self.url = FakeURL(path)
        self.query_params = {}
        self.path_params = {}
        self.headers = {}


def main() -> None:
    cfg = load_config()
    seo_service = fresh_seo()

    from jinja2 import Environment, FileSystemLoader, select_autoescape
    from config import settings as app_settings

    env = Environment(
        loader=FileSystemLoader(str(TEMPLATES)),
        autoescape=select_autoescape(["html", "htm", "xml"]),
        trim_blocks=False,
        lstrip_blocks=False,
    )
    env.filters["optimize_cloudinary"] = optimize_cloudinary_url

    # ── Data from Supabase (public read via RLS) ─────────────
    trucks = supabase_get(cfg, "trucks", {"select": "*", "order": "created_at.desc"})
    testimonials = supabase_get(cfg, "testimonials", {"select": "*", "order": "created_at.desc"})
    settings_rows = supabase_get(cfg, "settings", {"select": "key,value"})
    phone_settings = {r["key"]: (r["value"] or "") for r in settings_rows}

    by_category = {
        "truck": [t for t in trucks if t.get("category") == "truck"],
        "trailer": [t for t in trucks if t.get("category") == "trailer"],
    }
    fleet_stats = {
        "total": len(trucks),
        "available": sum(1 for t in trucks if t.get("status") == "available"),
        "rented": sum(1 for t in trucks if t.get("status") == "rented"),
        "sold": sum(1 for t in trucks if t.get("status") == "sold"),
    }
    featured_trucks = [t for t in trucks if t.get("featured") and t.get("status") == "available"][:6]

    business = {
        "name": app_settings.BUSINESS_NAME,
        "phone": phone_settings.get("phone_call") or app_settings.BUSINESS_PHONE,
        "email": app_settings.BUSINESS_EMAIL,
        "address": app_settings.BUSINESS_ADDRESS,
        "city": app_settings.BUSINESS_CITY,
        "whatsapp": phone_settings.get("whatsapp") or app_settings.BUSINESS_WHATSAPP,
        "sms": phone_settings.get("phone_sms") or "",
    }
    social = {
        "tiktok": app_settings.SOCIAL_TIKTOK,
        "facebook": app_settings.SOCIAL_FACEBOOK,
        "instagram": app_settings.SOCIAL_INSTAGRAM,
        "x": app_settings.SOCIAL_X,
    }

    def base_ctx(path: str, page_name: str = "", admin_public: bool = False) -> dict:
        return {
            "request": FakeRequest(path),
            "business": business,
            "social": social,
            "app_mode": "supabase",
            "site_url": cfg["siteUrl"],
            "admin_logged_in": False,
            "supabase_url": cfg["supabaseUrl"],
            "supabase_anon_key": cfg["supabaseAnonKey"],
            "cloudinary_cloud_name": cfg["cloudinaryCloudName"],
            "vapid_public_key": cfg["vapidPublicKey"],
            "page_name": page_name,
            "admin_public": admin_public,
        }

    # ── Clean output ─────────────────────────────────────────
    def _on_rm_error(func, path, _exc_info):
        try:
            os.chmod(path, 0o700)
            func(path)
        except Exception:
            pass

    if DIST.exists():
        shutil.rmtree(DIST, onerror=_on_rm_error)
    DIST.mkdir(parents=True, exist_ok=True)

    def write(rel_path: str, content: str) -> None:
        out = DIST / rel_path
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(content, encoding="utf-8")

    def render(template: str, context: dict, rel_path: str) -> None:
        write(rel_path, env.get_template(template).render(**context))

    # ── Public pages ─────────────────────────────────────────
    ctx = base_ctx("/", "home")
    ctx["meta"] = seo_service.generate_meta_tags(page="home")
    ctx["business_jsonld"] = json.dumps(seo_service.generate_business_jsonld())
    ctx["featured_trucks"] = featured_trucks
    ctx["fleet_stats"] = fleet_stats
    ctx["testimonials"] = testimonials
    ctx["category_counts"] = {"truck": len(by_category["truck"]), "trailer": len(by_category["trailer"])}
    render("index.html", ctx, "index.html")

    def catalog_page(path: str, page_key: str, list_trucks: list, filters: dict, crumbs: list) -> None:
        c = base_ctx(path, page_key)
        c["meta"] = seo_service.generate_meta_tags(page=page_key)
        c["breadcrumbs_jsonld"] = json.dumps(seo_service.generate_breadcrumbs_jsonld(crumbs))
        c["trucks"] = list_trucks
        c["filters"] = filters
        render("catalog.html", c, path.lstrip("/") + ".html")

    catalog_page("/catalog", "catalog", trucks, {}, [("Home", "/"), ("Inventory", "/catalog")])
    catalog_page(
        "/food-trucks", "food_trucks", by_category["truck"], {"category": "truck"},
        [("Home", "/"), ("Food Trucks", "/food-trucks")],
    )
    catalog_page(
        "/food-trailers", "food_trailers", by_category["trailer"], {"category": "trailer"},
        [("Home", "/"), ("Food Trailers", "/food-trailers")],
    )

    c = base_ctx("/about", "about")
    c["meta"] = seo_service.generate_meta_tags(page="about")
    c["breadcrumbs_jsonld"] = json.dumps(seo_service.generate_breadcrumbs_jsonld([("Home", "/"), ("About Us", "/about")]))
    c["fleet_stats"] = fleet_stats
    render("about.html", c, "about.html")

    c = base_ctx("/contact", "contact")
    c["meta"] = seo_service.generate_meta_tags(page="contact")
    c["breadcrumbs_jsonld"] = json.dumps(seo_service.generate_breadcrumbs_jsonld([("Home", "/"), ("Contact", "/contact")]))
    render("contact.html", c, "contact.html")

    # Truck detail pages
    for cat in ("truck", "trailer"):
        peers = by_category[cat]
        for truck in peers:
            path = f"/{truck['category']}/{truck['slug']}"
            c = base_ctx(path, "truck_detail")
            c["truck"] = truck
            c["meta"] = seo_service.generate_meta_tags(truck=truck)
            c["product_jsonld"] = json.dumps(seo_service.generate_product_jsonld(truck))
            c["breadcrumbs_jsonld"] = json.dumps(seo_service.generate_breadcrumbs_jsonld([
                ("Home", "/"),
                ("Inventory", "/catalog"),
                (truck["title"], path),
            ]))
            c["related_trucks"] = [t for t in peers if t["id"] != truck["id"]][:4]
            render("truck_detail.html", c, f"{truck['category']}/{truck['slug']}.html")

    # 404
    c = base_ctx("/404", "not_found")
    c["meta"] = {"title": "Page Not Found | " + app_settings.BUSINESS_NAME}
    render("error.html", c, "404.html")

    # ── Admin pages (static shells; data loaded client-side) ──
    admin_pages = [
        ("admin/login.html", "admin.html", "/admin", "admin_login", True),
        ("admin/dashboard.html", "admin/dashboard.html", "/admin/dashboard", "admin_dashboard", False),
        ("admin/inventory.html", "admin/inventory.html", "/admin/inventory", "admin_inventory", False),
        ("admin/leads.html", "admin/leads.html", "/admin/leads", "admin_leads", False),
        ("admin/chat.html", "admin/chat.html", "/admin/chat", "admin_chat", False),
        ("admin/testimonials.html", "admin/testimonials.html", "/admin/testimonials", "admin_testimonials", False),
        ("admin/settings.html", "admin/settings.html", "/admin/settings", "admin_settings", False),
    ]
    for template, out_path, path, page_name, public in admin_pages:
        render(template, base_ctx(path, page_name, admin_public=public), out_path)

    # ── SEO files ────────────────────────────────────────────
    write("sitemap.xml", seo_service.generate_sitemap(trucks))
    write(
        "robots.txt",
        "User-agent: *\nAllow: /\nDisallow: /admin\n\nSitemap: " + cfg["siteUrl"] + "/sitemap.xml\n",
    )
    write("CNAME", cfg["siteUrl"].replace("https://", "").replace("http://", "").strip("/") + "\n")
    write(".nojekyll", "")

    # ── Static assets ────────────────────────────────────────
    shutil.copytree(ASSETS, DIST / "assets", dirs_exist_ok=True)
    sw_src = ASSETS / "js" / "sw.js"
    if sw_src.exists():
        shutil.copy2(sw_src, DIST / "sw.js")

    # ── Smoke checks ─────────────────────────────────────────
    problems = []
    for html in DIST.rglob("*.html"):
        text = html.read_text(encoding="utf-8")
        if "/api/" in text:
            problems.append(f"{html.relative_to(DIST)} still references /api/")
        if "StreamChat" in text or "stream-chat@" in text:
            problems.append(f"{html.relative_to(DIST)} still references Stream Chat")
    if problems:
        print("WARNINGS:")
        for p in problems[:20]:
            print("  -", p)

    print(
        "Static build OK:",
        f"{len(trucks)} trucks,",
        f"{len(testimonials)} testimonials,",
        f"{len(featured_trucks)} featured,",
        "->", DIST,
    )


if __name__ == "__main__":
    main()
