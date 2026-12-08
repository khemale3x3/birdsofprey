"""Designing the first-email offer: suggestions, a preview, saving it."""

from types import SimpleNamespace

import pytest
import yaml

from ale.offer import save_company, save_offer, suggest_offers


def _config():
    return SimpleNamespace(
        product=SimpleNamespace(name="Brightline", description="Dental websites", pricing="$6,500",
                                key_benefits=["Online booking"], offer=SimpleNamespace(entry="", entry_ideas=[])),
        icp=SimpleNamespace(titles=["Practice owner"], industries=["Dental"], company_size="1-20"))


class Brain:
    def __init__(self, answer):
        self.answer, self.prompts = answer, []

    async def think_json(self, prompt, **kw):
        self.prompts.append(prompt)
        return self.answer


@pytest.mark.asyncio
async def test_suggestions_come_with_their_finding_and_why():
    brain = Brain([{"offer": "a homepage mockup with booking", "finding": "no online booking", "why": "they see it"},
                   {"offer": ""}, "junk"])
    ideas = await suggest_offers(brain, _config())
    assert ideas == [{"offer": "a homepage mockup with booking", "finding": "no online booking", "why": "they see it"}]
    assert "never a discount" in brain.prompts[0] and "Dental websites" in brain.prompts[0]


@pytest.mark.asyncio
async def test_suggestions_survive_a_wrapped_answer():
    ideas = await suggest_offers(Brain({"offers": [{"offer": "a ranking report"}]}), _config())
    assert [i["offer"] for i in ideas] == ["a ranking report"]


def test_saving_writes_the_offer_and_keeps_everything_else(tmp_path):
    f = tmp_path / "ale.local.yaml"
    f.write_text("persona:\n  name: Maya\nproduct:\n  name: Brightline\n  offer:\n    goal: book_call\n")
    save_offer(f, "  a written plan   for page one ", ["a plan", "", "a mockup"])
    data = yaml.safe_load(f.read_text())
    assert data["product"]["offer"] == {"goal": "book_call", "entry": "a written plan for page one",
                                        "entry_ideas": ["a plan", "a mockup"]}
    assert data["persona"]["name"] == "Maya"
    assert (tmp_path / "ale.local.yaml.bak").read_text().startswith("persona:")


def test_saving_multiple_products_keeps_legacy_runtime_config_and_offer(tmp_path):
    f = tmp_path / "ale.local.yaml"
    f.write_text(
        "product:\n  name: Old\n  offer:\n    entry: a free audit\npersona:\n  name: Maya\n",
        encoding="utf-8",
    )
    profiles = [
        {"id": "site-a", "website": "example.com", "name": "First service",
         "description": "First service for small teams", "pricing": "$20",
         "key_benefits": ["Saves time"], "objection_responses": {"Too costly": "Start small."}},
        {"id": "site-b", "website": "", "name": "Second service",
         "description": "Second service for growing teams", "pricing": "",
         "key_benefits": [], "objection_responses": {}},
    ]

    saved = save_company(f, "products", {"products": profiles})

    data = yaml.safe_load(f.read_text(encoding="utf-8"))
    assert saved["products"][0]["website"] == "https://example.com"
    assert [product["id"] for product in data["products"]] == ["site-a", "site-b"]
    assert data["product"]["name"] == "First service"
    assert data["product"]["description"] == "First service for small teams"
    assert data["product"]["offer"]["entry"] == "a free audit"
    assert data["persona"]["name"] == "Maya"


def test_saving_products_rejects_empty_descriptions_and_duplicate_ids(tmp_path):
    f = tmp_path / "ale.local.yaml"
    f.write_text("product: {name: Old, description: Existing}\n")
    invalid_products = [
        [{"id": "one", "name": "Product", "description": ""}],
        [{"id": "same", "name": "One", "description": "Description"},
         {"id": "same", "name": "Two", "description": "Description"}],
    ]
    for products in invalid_products:
        with pytest.raises(ValueError):
            save_company(f, "products", {"products": products})
