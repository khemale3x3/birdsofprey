"""Dashboard company setup supports editable, website-assisted product profiles."""

import yaml
import asyncio

import ale.dashboard as dash
import ale.trainer as trainer_module
from ale.models.prospect import Prospect
from ale.offer import company_view
from ale.config import load_config
from ale.state import StateManager
from tests.test_dashboard_signals import client  # noqa: F401


def _product(name, product_id):
    return {
        "id": product_id,
        "website": "https://example.com",
        "name": name,
        "description": f"{name} for example teams",
        "pricing": "$20",
        "key_benefits": ["Saves time"],
        "objection_responses": {"Too expensive": "Start with one team."},
    }


def test_company_view_exposes_all_configured_products(tmp_path):
    config_file = tmp_path / "ale.local.yaml"
    config_file.write_text(yaml.safe_dump({
        "persona": {"name": "Alex", "company": "Example Co", "role": "Owner",
                    "email": "alex@example.com", "linkedin": "", "tone": "clear"},
        "product": {"name": "First", "description": "First product", "pricing": "$20",
                    "key_benefits": ["Saves time"], "objection_responses": {}},
        "products": [_product("First", "product-a"), _product("Second", "product-b")],
        "icp": {"industries": ["Services"], "company_size": "1-20",
                "titles": ["Owner"], "geography": ["United States"]},
    }))

    view = company_view(load_config(str(config_file)), tmp_path)

    assert [product["id"] for product in view["products"]] == ["product-a", "product-b"]
    assert view["products"][1]["description"] == "Second for example teams"


def test_company_api_saves_multiple_products(tmp_path, monkeypatch, client):
    config_file = tmp_path / "ale.local.yaml"
    config_file.write_text(
        "product:\n  name: Old\n  description: Existing\n  offer:\n    entry: a free audit\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(dash, "_offer_config_file", lambda: config_file)
    response = client.post(
        "/api/company",
        json={"section": "products", "fields": {
            "products": [_product("First", "product-a"), _product("Second", "product-b")],
        }},
    )

    assert response.status_code == 200
    data = yaml.safe_load(config_file.read_text(encoding="utf-8"))
    assert [product["id"] for product in data["products"]] == ["product-a", "product-b"]
    assert data["product"]["name"] == "First"
    assert data["product"]["offer"]["entry"] == "a free audit"


def test_company_api_keeps_product_context_for_existing_prospects(tmp_path, monkeypatch, client):
    config_file = tmp_path / "ale.local.yaml"
    config_file.write_text(yaml.safe_dump({"product": {"name": "First", "description": "First"}}))
    monkeypatch.setattr(dash, "_offer_config_file", lambda: config_file)
    products = [_product("First", "product-a"), _product("Second", "product-b")]
    assert client.post("/api/company", json={
        "section": "products", "fields": {"products": products},
    }).status_code == 200

    state = StateManager(str(client.db_path))

    async def assign_existing():
        await state.init_db()
        prospect_id = await state.add_prospect(Prospect(
            first_name="Person", last_name="Example", email="person@example.com",
            title="Owner",
        ))
        await state.assign_products_round_robin([prospect_id], ["product-b"])

    asyncio.run(assign_existing())
    response = client.post("/api/company", json={
        "section": "products", "fields": {"products": [products[0]]},
    })

    assert response.status_code == 409
    assert "can't be removed" in response.json()["message"]
    assert len(yaml.safe_load(config_file.read_text())["products"]) == 2


def test_product_fetch_returns_reviewable_suggestions_without_saving(monkeypatch, client):
    product_url = "https://example.com/products/creator"

    class FakeState:
        async def init_db(self):
            return None

    class FakeTrainer:
        def __init__(self):
            self.state = FakeState()
            self.scraped_pages = {}

        async def _extract_product_info(self):
            return {
                "product_name": "Example service",
                "product_description": "A service for example teams.",
                "pricing": "$20",
                "key_benefits": ["Saves time", "Reduces errors"],
            }

    class FakeCrawler:
        async def crawl(self, url, max_pages):
            assert url == product_url
            assert max_pages == 8
            return {url: "Public example website"}

    monkeypatch.setattr(trainer_module, "Trainer", FakeTrainer)
    monkeypatch.setattr(trainer_module, "FallbackCrawler", FakeCrawler)
    response = client.post("/api/company/product/fetch", json={"url": product_url})

    assert response.status_code == 200
    assert response.json()["product"]["key_benefits"] == ["Saves time", "Reduces errors"]
    assert response.json()["product"]["website"] == product_url


def test_fallback_crawler_starts_at_requested_page_and_follows_its_links(monkeypatch):
    requested = []
    pages = {
        "https://example.com/products/creator": (
            '<html><body><h1>Creator tools</h1>'
            '<a href="/products/ugc">UGC</a></body></html>'
        ),
        "https://example.com/products/ugc": (
            "<html><body><h1>UGC tools</h1></body></html>"
        ),
    }

    class FakeResponse:
        status_code = 200
        headers = {"content-type": "text/html"}

        def __init__(self, text):
            self.text = text

    class FakeClient:
        async def get(self, url):
            requested.append(url)
            return FakeResponse(pages[url])

    class FakeHTTPContext:
        async def __aenter__(self):
            return FakeClient()

        async def __aexit__(self, *_args):
            pass

    monkeypatch.setattr(trainer_module, "public_http_client", lambda **_kwargs: FakeHTTPContext())
    crawler = trainer_module.FallbackCrawler()
    result = asyncio.run(crawler.crawl("https://example.com/products/creator", max_pages=2))

    assert requested == list(pages)
    assert list(result) == list(pages)


def test_product_fetch_rejects_non_http_urls(client):
    response = client.post("/api/company/product/fetch", json={"url": "file:///etc/passwd"})
    assert response.status_code == 400


def test_product_fetch_explains_ai_extraction_failure(monkeypatch, client):
    class FakeState:
        async def init_db(self):
            return None

    class FakeTrainer:
        def __init__(self):
            self.state = FakeState()
            self.scraped_pages = {}

        async def _extract_product_info(self):
            raise RuntimeError("provider unavailable")

    class FakeCrawler:
        async def crawl(self, url, max_pages):
            assert url == "https://example.com/product"
            assert max_pages == 8
            return {url: "Public product details"}

    monkeypatch.setattr(trainer_module, "Trainer", FakeTrainer)
    monkeypatch.setattr(trainer_module, "FallbackCrawler", FakeCrawler)
    response = client.post(
        "/api/company/product/fetch",
        json={"url": "https://example.com/product"},
    )

    assert response.status_code == 502
    assert "AI provider" in response.json()["message"]
    assert "provider unavailable" not in response.text


def test_product_fetch_returns_public_page_suggestions_without_ai(monkeypatch, client):
    product_url = "https://example.com/products/creator-collaborations"

    class FakeState:
        async def init_db(self):
            return None

    class FakeTrainer:
        def __init__(self):
            self.state = FakeState()
            self.scraped_pages = {}

        async def _extract_product_info(self):
            raise RuntimeError("provider unavailable")

    class FakeCrawler:
        async def crawl(self, url, max_pages):
            assert url == product_url
            assert max_pages == 8
            return {
                url: "\n".join([
                    "Page title: Creator Collaborations | Hire creators",
                    "Main heading: Run creator campaigns",
                    "Page description: Manage creator campaigns, content, and publishing from one workspace.",
                    "Discover verified creators and send briefs.",
                    "Track performance across social channels.",
                ])
            }

    monkeypatch.setattr(trainer_module, "Trainer", FakeTrainer)
    monkeypatch.setattr(trainer_module, "FallbackCrawler", FakeCrawler)
    response = client.post("/api/company/product/fetch", json={"url": product_url})

    assert response.status_code == 200
    result = response.json()
    assert result["product"]["name"] == "Creator Collaborations"
    assert result["product"]["description"].startswith("Manage creator campaigns")
    assert result["product"]["key_benefits"]
    assert "AI extraction was unavailable" in result["message"]
