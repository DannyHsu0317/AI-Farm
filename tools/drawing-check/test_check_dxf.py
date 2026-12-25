#!/usr/bin/env python3
"""tools/drawing-check 单元测试（全部使用合成 DXF，不依赖任何真实图纸）。"""

from __future__ import annotations

import csv
import hashlib
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

TOOL_DIR = Path(__file__).resolve().parent
SCRIPT_PATH = TOOL_DIR / "check_dxf.py"
if str(TOOL_DIR) not in sys.path:
    sys.path.insert(0, str(TOOL_DIR))

import check_dxf  # noqa: E402


def _build_dxf(layers: list[str], entities: list[tuple[str, list[tuple[int, str]]]]) -> str:
    """构造最小可用的合成 ASCII DXF 字符串。"""
    lines: list[str] = [
        "0", "SECTION",
        "2", "TABLES",
        "0", "TABLE",
        "2", "LAYER",
    ]
    for lname in layers:
        lines.extend(["0", "LAYER", "2", lname, "70", "0", "62", "7"])
    lines.extend([
        "0", "ENDTAB",
        "0", "ENDSEC",
        "0", "SECTION",
        "2", "ENTITIES",
    ])
    for etype, pairs in entities:
        lines.extend(["0", etype])
        for code, val in pairs:
            lines.extend([str(code), str(val)])
    lines.extend([
        "0", "ENDSEC",
        "0", "EOF",
    ])
    return "\n".join(lines) + "\n"


def _make_sample_dxf() -> str:
    return _build_dxf(
        layers=["0", "HOLES", "NOTES", "TITLE", "UNUSED"],
        entities=[
            ("CIRCLE", [(8, "HOLES"), (10, "10.0"), (20, "20.0"), (30, "0.0"), (40, "3.0")]),
            ("CIRCLE", [(8, "HOLES"), (10, "30.0"), (20, "20.0"), (30, "0.0"), (40, "3.0")]),
            ("CIRCLE", [(8, "HOLES"), (10, "50.5"), (20, "15.25"), (30, "5.0"), (40, "5.0")]),
            ("CIRCLE", [(8, "EXTRA_LAYER"), (10, "0.0"), (20, "0.0"), (40, "2.5")]),
            ("TEXT", [(8, "TITLE"), (10, "100"), (20, "10"), (1, "图号: A-001")]),
            ("TEXT", [(8, "TITLE"), (10, "100"), (20, "20"), (1, "材料: 6061")]),
            ("TEXT", [(8, "TITLE"), (10, "100"), (20, "30"), (1, "比例: 1:1")]),
            ("TEXT", [(8, "TITLE"), (10, "100"), (20, "40"), (1, "日期: 2026-12-25")]),
            ("MTEXT", [(8, "NOTES"), (10, "10"), (20, "80"), (3, "{\\fArial|b0;未注公差}"), (1, " %%p0.1\\P表面粗糙度 Ra 1.6")]),
        ],
    )


class TestCheckDxf(unittest.TestCase):
    def test_parse_full_synthetic_dxf(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            dxf_path = tmp_path / "sample.dxf"
            out_dir = tmp_path / "out"
            raw = _make_sample_dxf()
            dxf_path.write_text(raw, encoding="utf-8")
            sha_before = hashlib.sha256(dxf_path.read_bytes()).hexdigest()

            csv_path, report_path, data = check_dxf.run_check(dxf_path, out_dir)

            # 输入文件未被修改（只读）
            self.assertEqual(sha_before, hashlib.sha256(dxf_path.read_bytes()).hexdigest())
            self.assertEqual(len(data.holes), 4)
            self.assertEqual(len(data.texts), 5)

            # 孔表 CSV：按直径分组计数并核对坐标
            with csv_path.open("r", encoding="utf-8-sig", newline="") as f:
                rows = list(csv.DictReader(f))
            self.assertEqual(len(rows), 4)
            by_diam: dict[str, list[dict[str, str]]] = {}
            for r in rows:
                by_diam.setdefault(r["直径"], []).append(r)
            self.assertEqual(list(by_diam.keys()), ["5", "6", "10"])
            self.assertEqual(len(by_diam["5"]), 1)
            self.assertEqual(by_diam["5"][0]["同径数量"], "1")
            self.assertEqual(len(by_diam["6"]), 2)
            self.assertEqual(by_diam["6"][0]["X"], "10")
            self.assertEqual(by_diam["6"][1]["X"], "30")
            self.assertEqual(by_diam["10"][0]["Z"], "5")

            # Markdown 检查报告：孔汇总、图层、标题栏、技术关键词与待确认项
            report = report_path.read_text(encoding="utf-8")
            self.assertIn("Ø6", report)
            self.assertIn("`EXTRA_LAYER`", report)
            self.assertIn("`UNUSED`", report)
            self.assertIn("| 图号 | 已检出 |", report)
            self.assertIn("| 材料 | 已检出 |", report)
            self.assertIn("| 比例 | 已检出 |", report)
            self.assertIn("| 日期 | 已检出 |", report)
            self.assertIn("| 公差 | 已检出 |", report)
            self.assertIn("| 表面粗糙度 | 已检出 |", report)
            # 未出现的热处理与标题栏缺失字段必须出现在待确认项
            pending_section = report.split("## 6. 待确认项", 1)[1]
            self.assertIn("热处理", pending_section)
            self.assertIn("名称/标题", pending_section)
            self.assertIn("版本/版次", pending_section)
            self.assertIn("设计/审核", pending_section)
            # MTEXT 格式符已被清理
            self.assertNotIn("\\fArial", report)
            self.assertIn("±0.1", report)

    def test_missing_metadata_listed_as_pending(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            dxf_path = tmp_path / "minimal.dxf"
            dxf_path.write_text(_build_dxf(layers=["0"], entities=[]), encoding="utf-8")

            _, report_path, data = check_dxf.run_check(dxf_path, tmp_path / "out")
            self.assertEqual(len(data.holes), 0)
            self.assertEqual(len(data.texts), 0)
            report = report_path.read_text(encoding="utf-8")
            pending = report.split("## 6. 待确认项", 1)[1]
            self.assertIn("未检出 `CIRCLE` 孔实体", pending)
            self.assertIn("未检出 `TEXT`/`MTEXT` 文字实体", pending)
            self.assertIn("图号", pending)
            self.assertIn("公差", pending)
            self.assertIn("热处理", pending)
            self.assertIn("表面粗糙度", pending)

    def test_clean_mtext_formatting(self) -> None:
        raw = "{\\fSimSun|b0;热处理: HRC 45\\P未注公差 %%p0.2} %%c8 %%d"
        cleaned = check_dxf.clean_mtext(raw)
        self.assertEqual(cleaned, "热处理: HRC 45\n未注公差 ±0.2 Ø8 °")

    def test_cli_success_and_readonly(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            dxf_path = tmp_path / "cli.dxf"
            out_dir = tmp_path / "report_out"
            dxf_path.write_text(_make_sample_dxf(), encoding="utf-8")
            before = dxf_path.read_bytes()

            proc = subprocess.run(
                [sys.executable, str(SCRIPT_PATH), str(dxf_path), str(out_dir)],
                capture_output=True,
                text=True,
                encoding="utf-8",
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertEqual(before, dxf_path.read_bytes())
            self.assertTrue((out_dir / "holes.csv").exists())
            self.assertTrue((out_dir / "report.md").exists())

    def test_cli_readable_errors_without_traceback(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            out_dir = tmp_path / "out"

            bin_dxf = tmp_path / "binary.dxf"
            bin_dxf.write_bytes(b"AutoCAD Binary DXF\r\n\x1a\x00\x00\x00")

            dwg_file = tmp_path / "drawing.dwg"
            dwg_file.write_bytes(b"AC1032\x00\x00\x00\x00\x00\x00")

            bad_dxf = tmp_path / "bad.dxf"
            bad_dxf.write_text("NOT_A_CODE\nVALUE\n", encoding="utf-8")

            cases = [
                ("missing", tmp_path / "nonexistent.dxf", "不存在"),
                ("binary", bin_dxf, "二进制 DXF"),
                ("dwg", dwg_file, "DWG"),
                ("bad", bad_dxf, "组码"),
            ]
            for name, target, expected in cases:
                with self.subTest(case=name):
                    proc = subprocess.run(
                        [sys.executable, str(SCRIPT_PATH), str(target), str(out_dir)],
                        capture_output=True,
                        text=True,
                        encoding="utf-8",
                    )
                    self.assertNotEqual(proc.returncode, 0)
                    self.assertIn(expected, proc.stderr)
                    self.assertNotIn("Traceback", proc.stderr)


if __name__ == "__main__":
    unittest.main()
