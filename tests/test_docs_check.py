from ale.docs_check import check_docs


def test_docs_check_passes_with_local_links(tmp_path):
    (tmp_path / "docs").mkdir()
    (tmp_path / "README.md").write_text("[Guide](docs/guide.md)\n", encoding="utf-8")
    (tmp_path / "docs" / "guide.md").write_text("# Guide\n", encoding="utf-8")

    result = check_docs(tmp_path)

    assert result.ok
    assert result.markdown_files == 2
    assert result.local_links == 1


def test_docs_check_reports_missing_local_target(tmp_path):
    (tmp_path / "README.md").write_text("[Missing](docs/missing.md)\n", encoding="utf-8")

    result = check_docs(tmp_path)

    assert not result.ok
    assert result.local_links == 1
    assert "README.md: missing link target 'docs/missing.md'" in result.failures


def test_docs_check_ignores_external_and_fragment_links(tmp_path):
    (tmp_path / "README.md").write_text(
        "[Web](https://example.com) [Mail](mailto:user@example.com) [Top](#top)\n",
        encoding="utf-8",
    )

    result = check_docs(tmp_path)

    assert result.ok
    assert result.local_links == 0
