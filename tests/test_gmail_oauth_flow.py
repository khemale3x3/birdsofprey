from urllib.parse import parse_qs, urlsplit

from ale.integrations.gmail import (
    SCOPE,
    _authorization_result_page,
    build_authorization_url,
)


def test_gmail_authorization_request_uses_desktop_loopback_values():
    url = build_authorization_url(
        "123456-example.apps.googleusercontent.com",
        "http://localhost:8765",
        SCOPE,
        "synthetic-state",
    )
    query = parse_qs(urlsplit(url).query)

    assert query["client_id"] == ["123456-example.apps.googleusercontent.com"]
    assert query["redirect_uri"] == ["http://localhost:8765"]
    assert query["response_type"] == ["code"]
    assert query["scope"] == [SCOPE]
    assert query["state"] == ["synthetic-state"]


def test_denied_gmail_callback_page_does_not_claim_connection():
    page = _authorization_result_page("Gmail", "access_denied").decode("utf-8")

    assert "Sign-in was not completed" in page
    assert "access_denied" in page
    assert "Ale is connected" not in page


def test_gmail_callback_page_escapes_untrusted_error_text():
    page = _authorization_result_page("Gmail", "<script>bad</script>").decode("utf-8")

    assert "&lt;script&gt;" in page
    assert "<script>" not in page
