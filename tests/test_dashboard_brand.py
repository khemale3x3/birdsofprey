import json
import re
import shutil
import subprocess
from pathlib import Path
from html.parser import HTMLParser

import pytest

WEB = Path(__file__).resolve().parents[1] / "ale" / "web"


def test_system_pages_stay_inside_the_dashboard_content_container():
    class PageContainerParser(HTMLParser):
        void_tags = {"area", "base", "br", "col", "embed", "hr", "img",
                     "input", "link", "meta", "param", "source", "track", "wbr"}

        def __init__(self):
            super().__init__()
            self.stack = []
            self.pages = {}

        def handle_starttag(self, tag, attrs):
            attributes = dict(attrs)
            if attributes.get("id") in {"controls", "settings", "ai", "knowledge", "studio", "help"}:
                self.pages[attributes["id"]] = list(self.stack)
            if tag not in self.void_tags:
                self.stack.append((tag, attributes))

        def handle_endtag(self, tag):
            for index in range(len(self.stack) - 1, -1, -1):
                if self.stack[index][0] == tag:
                    del self.stack[index:]
                    break

    parser = PageContainerParser()
    parser.feed((WEB / "index.html").read_text(encoding="utf-8"))
    assert set(parser.pages) == {"controls", "settings", "ai", "knowledge", "studio", "help"}
    for ancestors in parser.pages.values():
        classes = {
            class_name
            for _tag, attributes in ancestors
            for class_name in attributes.get("class", "").split()
        }
        assert {"app", "content", "content-inner"} <= classes


def test_brand_link_stays_in_the_dashboard_and_uses_skull_mark():
    html = (WEB / "index.html").read_text(encoding="utf-8")
    brand = re.search(r'<h1 class="brand-lockup">(.*?)</h1>', html, re.S)
    assert brand is not None
    assert 'id="skullnlogo"' in brand.group(1)
    assert 'href="#today"' in brand.group(1)
    assert 'onclick="goBrandHome(event)"' in brand.group(1)
    assert "sellbird.ai" not in brand.group(1)
    assert 'id="i-ale-mark"' in html
    assert 'href="/static/ale-mark.svg"' in html

    mark = (WEB / "ale-mark.svg").read_text(encoding="utf-8")
    assert 'viewBox="0 0 48 48"' in mark
    assert "<circle" in mark
    assert "m24 27" in mark.lower()


def test_brand_link_always_routes_to_today():
    node = shutil.which("node")
    if not node:
        pytest.skip("node is not installed")
    source = (WEB / "app.js").read_text(encoding="utf-8")
    match = re.search(
        r"^function goBrandHome\(event\) \{.*?^\}\n",
        source,
        re.S | re.M,
    )
    assert match is not None

    harness = r"""
let selected, prevented = false;
const buttons = ['today', 'settings', 'company'].map(tab => ({
  getAttribute: () => `showTab('${tab}', this)`,
}));
globalThis.document = {
  querySelectorAll: () => buttons,
};
globalThis.navButtonForTab = tab =>
  buttons.find(button => button.getAttribute('onclick').includes(`'${tab}'`));
globalThis.showTab = (tab, button) => { selected = {tab, button: !!button}; };
goBrandHome({preventDefault() { prevented = true; }});
process.stdout.write(JSON.stringify({selected, prevented}));
"""
    result = subprocess.run(
        [node, "-e", match.group(0) + harness],
        capture_output=True,
        text=True,
        check=True,
        timeout=30,
    )
    routes = json.loads(result.stdout)
    assert routes == {
        "selected": {"tab": "today", "button": True},
        "prevented": True,
    }


def test_system_pages_are_independent_and_addressable():
    node = shutil.which("node")
    if not node:
        pytest.skip("node is not installed")
    source = (WEB / "app.js").read_text(encoding="utf-8")
    names = ("showTab", "navButtonForTab", "tabFromLocation")
    functions = "".join(
        re.search(rf"^function {name}\(.*?^}}\n", source, re.S | re.M).group(0)
        for name in names
    )
    harness = r"""
const ids = ['controls', 'settings', 'ai', 'knowledge', 'studio', 'help'];
const makeClassList = initial => {
  const values = new Set(initial);
  return {add: value => values.add(value), remove: value => values.delete(value),
          contains: value => values.has(value)};
};
const sections = ids.map(id => ({id, classList: makeClassList(['section'])}));
const buttons = ids.map(id => ({
  classList: makeClassList([]),
  getAttribute: () => `showTab('${id}', this)`,
}));
const location = {origin: 'http://127.0.0.1:5555', pathname: '/',
                  search: '', hash: '#auth-fragment'};
Object.defineProperty(location, 'href', {
  get() { return location.origin + location.pathname + location.search + location.hash; },
});
globalThis.window = {location};
globalThis.document = {
  getElementById: id => sections.find(section => section.id === id),
  querySelectorAll: selector => selector === '.section' ? sections : buttons,
};
globalThis.history = {pushState: (_state, _title, url) => {
  const next = new URL(url, location.origin);
  location.pathname = next.pathname;
  location.search = next.search;
  location.hash = next.hash;
}};
let currentTab = 'today', companyDrill = false;
const loaded = [];
globalThis.loadCurrentTab = () => loaded.push(currentTab);
globalThis.showToast = () => {};
__FUNCTIONS__
for (const id of ids) showTab(id, buttons[ids.indexOf(id)]);
process.stdout.write(JSON.stringify({
  currentTab,
  activeSections: sections.filter(section => section.classList.contains('active')).map(s => s.id),
  activeButtons: buttons.map((button, index) => button.classList.contains('active') ? ids[index] : null)
    .filter(Boolean),
  loaded,
  route: new URLSearchParams(location.search).get('tab'),
  resolved: tabFromLocation(),
  hash: location.hash,
}));
""".replace("__FUNCTIONS__", functions)
    result = subprocess.run(
        [node, "-e", harness],
        capture_output=True,
        text=True,
        check=True,
        timeout=30,
    )
    state = json.loads(result.stdout)
    assert state == {
        "currentTab": "help",
        "activeSections": ["help"],
        "activeButtons": ["help"],
        "loaded": ["controls", "settings", "ai", "knowledge", "studio", "help"],
        "route": "help",
        "resolved": "help",
        "hash": "#auth-fragment",
    }


def test_system_page_loaders_show_loading_ready_and_retryable_error_states():
    node = shutil.which("node")
    if not node:
        pytest.skip("node is not installed")
    source = (WEB / "app.js").read_text(encoding="utf-8")
    match = re.search(r"^async function loadCurrentTab\(\) \{.*?^\}\n", source, re.S | re.M)
    assert match is not None
    harness = r"""
let currentTab = 'today';
const states = [];
globalThis.setPageLoadState = (_id, state) => states.push(state);
for (const name of ['loadActivity', 'loadUsage', 'loadAleStatus', 'loadLogs',
                    'loadAutomationMode', 'loadSettings', 'loadSendingModeCard',
                    'loadCalendarSettings', 'loadAiPage', 'loadKnowledge',
                    'loadAssetStudio']) {
  globalThis[name] = async () => true;
}
globalThis.loadActivity = async () => true;
globalThis.loadUsage = async () => true;
globalThis.loadAleStatus = async () => true;
globalThis.loadLogs = async () => true;
globalThis.loadAutomationMode = async () => true;
globalThis.loadSettings = async () => true;
globalThis.loadSendingModeCard = async () => true;
globalThis.loadCalendarSettings = async () => true;
globalThis.loadAiPage = async () => true;
globalThis.loadKnowledge = async () => true;
globalThis.loadAssetStudio = async () => true;
globalThis.console = {error() {}};
__FUNCTION__
(async () => {
  for (const id of ['activity', 'usage', 'controls', 'settings', 'ai',
                    'knowledge', 'studio', 'help']) {
    currentTab = id;
    await loadCurrentTab();
  }
  globalThis.loadKnowledge = async () => false;
  currentTab = 'knowledge';
  await loadCurrentTab();
  process.stdout.write(JSON.stringify(states));
})();
""".replace("__FUNCTION__", match.group(0))
    result = subprocess.run(
        [node, "-e", harness], capture_output=True, text=True, check=True, timeout=30
    )
    states = json.loads(result.stdout)
    assert states == [
        "loading", "ready", "loading", "ready", "loading", "ready",
        "loading", "ready", "loading", "ready", "loading", "ready",
        "loading", "ready", "loading", "ready",
        "loading", "error",
    ]
