# -*- coding: utf-8 -*-
"""镜像兜底与同名序号（2026-11-26 下载报障根修）的契约测试。"""
from core.download_engine.http_engine import mirror_candidates, unique_filename


class TestMirrorCandidates:
    def test_github_yields_direct_then_mirrors(self):
        c = mirror_candidates("https://github.com/a/b/releases/download/v1/f.exe")
        assert c[0] == "https://github.com/a/b/releases/download/v1/f.exe"
        assert any(x.startswith("https://ghfast.top/") for x in c[1:])
        assert len(c) == 3

    def test_non_github_untouched(self):
        url = "https://example.com/f.exe"
        assert mirror_candidates(url) == [url]

    def test_direct_always_first(self):
        """可达网络零额外跳：直连永远是首候选。"""
        c = mirror_candidates("https://github.com/x/y")
        assert c[0] == "https://github.com/x/y"


class TestUniqueFilename:
    def test_free_name_untouched(self, tmp_path):
        assert unique_filename(str(tmp_path), "a.exe") == "a.exe"

    def test_disk_collision_numbers(self, tmp_path):
        (tmp_path / "a.exe").write_bytes(b"x")
        assert unique_filename(str(tmp_path), "a.exe") == "a (1).exe"
        (tmp_path / "a (1).exe").write_bytes(b"x")
        assert unique_filename(str(tmp_path), "a.exe") == "a (2).exe"

    def test_busy_collision_numbers(self, tmp_path):
        busy = {str(tmp_path / "a.exe")}
        assert unique_filename(str(tmp_path), "a.exe", busy) == "a (1).exe"

    def test_extension_kept(self, tmp_path):
        (tmp_path / "Insomnia.Setup.1.4.3.exe").write_bytes(b"x")
        assert (
            unique_filename(str(tmp_path), "Insomnia.Setup.1.4.3.exe")
            == "Insomnia.Setup.1.4.3 (1).exe"
        )
