"""Saved credentials are cleared from browser inputs after the local save."""

import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest


WEB = Path(__file__).resolve().parents[1] / "ale" / "web"


def _function(source, name, async_function=False):
    prefix = "async function" if async_function else "function"
    match = re.search(
        rf"^{prefix} {name}\(.*?^\}}\n",
        source,
        re.S | re.M,
    )
    assert match is not None
    return match.group(0)


def test_secret_input_is_cleared_and_hidden_after_save():
    node = shutil.which("node")
    if not node:
        pytest.skip("node is not installed")
    source = (WEB / "app.js").read_text(encoding="utf-8")
    functions = _function(source, "toggleVisibility") + _function(source, "saveEnv", True)
    harness = r"""
const button = {
  textContent: 'Show',
  attrs: {},
  setAttribute(name, value) { this.attrs[name] = value; },
};
const input = {
  value: 'fictional-test-secret',
  type: 'text',
  placeholder: '',
  parentElement: {querySelector() { return button; }},
};
globalThis.document = {getElementById(id) { return id === 'smtp-pass' ? input : null; }};
globalThis.api = async (_path, options) => ({success: true, request: options.body});
globalThis.showToast = () => {};
(async () => {
  await saveEnv({SMTP_PASSWORD: input.value}, 'Saved');
  const afterSave = {value: input.value, type: input.type, placeholder: input.placeholder,
    button: button.textContent, pressed: button.attrs['aria-pressed']};
  toggleVisibility('smtp-pass');
  const shown = {type: input.type, button: button.textContent};
  toggleVisibility('smtp-pass');
  process.stdout.write(JSON.stringify({afterSave, shown, hidden: input.type === 'password'}));
})();
"""
    result = subprocess.run(
        [node, "-e", functions + harness],
        capture_output=True,
        text=True,
        check=True,
        timeout=30,
    )
    result_data = json.loads(result.stdout)
    assert result_data["afterSave"] == {
        "value": "",
        "type": "password",
        "placeholder": "Saved — enter a new value to replace",
        "button": "Show",
        "pressed": "false",
    }
    assert result_data["shown"] == {"type": "text", "button": "Hide"}
    assert result_data["hidden"] is True
