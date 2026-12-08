"""New prospects rotate products while every campaign stays product-specific."""

from types import SimpleNamespace

import pytest

import ale.config as config_module
from ale.agents.writer import Writer
from ale.models.prospect import Prospect
from ale.state import StateManager


class Brain:
    def __init__(self):
        self.prompts = []

    def load_skills_for_agent(self, name):
        return ""

    def load_prompt(self, name, **values):
        if name == "writer":
            self.prompts.append(values)
        return "prompt"

    async def think_json(self, prompt, **kwargs):
        return [{"step": 1, "subject": "A question", "body": "Hi {{first_name}}, can we help?",
                 "delay_days": 0}]


@pytest.mark.asyncio
async def test_round_robin_writes_separate_campaign_context_for_each_product(tmp_path, monkeypatch):
    state = StateManager(str(tmp_path / "rotation.db"))
    await state.init_db()
    prospects = []
    for index in range(2):
        prospect = Prospect(
            first_name=f"Person{index}", last_name="Example",
            email=f"person{index}@example.com", email_status="verified",
            title="Owner", industry="Services",
        )
        prospects.append(await state.add_prospect(prospect))
    products = [
        SimpleNamespace(id="product-a", enabled=True, name="Service A",
                        description="Service A description", key_benefits=["A benefit"], pricing="$10"),
        SimpleNamespace(id="product-b", enabled=True, name="Service B",
                        description="Service B description", key_benefits=["B benefit"], pricing="$20"),
    ]
    config = SimpleNamespace(
        products=products,
        product=SimpleNamespace(name="Service A", description="Service A description",
                                key_benefits=["A benefit"], pricing="$10",
                                offer=SimpleNamespace(entry="a free review")),
        channels=SimpleNamespace(email=SimpleNamespace(provider="instantly", require_approval=False)),
        persona=SimpleNamespace(name="Alex", company="Example Co", role="Owner", tone="clear"),
    )
    monkeypatch.setattr(
        config_module, "load_config",
        lambda: SimpleNamespace(product=config.product, products=products),
    )
    brain = Brain()

    await Writer(brain, state, config, None).run()

    records = [await state.get_prospect(prospect_id) for prospect_id in prospects]
    assert {record.product_id for record in records} == {"product-a", "product-b"}
    assert {prompt["product_name"] for prompt in brain.prompts} == {"Service A", "Service B"}
    campaigns = await state.get_campaigns_by_status("draft")
    assert len(campaigns) == 2
