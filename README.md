# ASAP Food Trailer

Catalog website for ASAP Food Trailer, with a FastAPI application serving the trailer catalog, individual listings and contact pages. The repository includes Jinja templates and administration views alongside public assets.

## Repository guide

- `main.py`: FastAPI entry point and routes.
- `templates/`: public and administration views.
- `services/`: integrations and application services.
- `render.yaml` and `railway.json`: deployment configuration.

## Local setup

Use Python 3.11.6 (see `.python-version`) in a virtual environment. Install dependencies with `python -m pip install -r requirements.txt`, configure local test settings with the repository’s example configuration as a template, then run `python -m uvicorn main:app --reload`. Optional integrations may need their own test credentials. Do not use production credentials or customer data for a local demo.
