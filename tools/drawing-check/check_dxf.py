#!/usr/bin/env python3
"""本地 ASCII DXF 图纸检查小工具（仅使用 Python 标准库）。

功能：
  1. 只读解析 ASCII DXF（组码格式），提取：
     - ENTITIES 段中的 CIRCLE（孔）位置 (X, Y, Z) 与直径
     - ENTITIES 段中的 TEXT / MTEXT 文字
     - 图层清单（TABLES/LAYER 定义及实体引用）
  2. 输出孔表 CSV（holes.csv）：按直径分组计数，列出每个孔的坐标与图层
  3. 输出 Markdown 检查报告（report.md）：孔表汇总、图层清单、标题栏常见字段
     及标注文字关键词检查，未检出项列为待确认项

用法：
  python check_dxf.py <输入.dxf> <输出目录>
"""

from __future__ import annotations

import argparse
import csv
import re
import sys
from collections import defaultdict
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Sequence, Tuple


class DxfParseError(Exception):
    """可读的 DXF 读取或解析错误。"""


@dataclass(frozen=True)
class Hole:
    x: float
    y: float
    z: float
    diameter: float
    layer: str


@dataclass(frozen=True)
class TextItem:
    kind: str  # TEXT | MTEXT
    text: str
    raw_text: str
    layer: str
    x: Optional[float] = None
    y: Optional[float] = None


@dataclass
class DxfData:
    source_name: str
    encoding: str
    holes: List[Hole] = field(default_factory=list)
    texts: List[TextItem] = field(default_factory=list)
    defined_layers: List[str] = field(default_factory=list)
    referenced_layers: List[str] = field(default_factory=list)


TITLE_FIELD_RULES: List[Tuple[str, Tuple[str, ...]]] = [
    ("图号", ("图号", "图样代号", "dwg no", "drawing no", "part no")),
    ("名称/标题", ("名称", "图名", "标题", "title")),
    ("材料", ("材料", "材质", "material")),
    ("比例", ("比例", "scale")),
    ("日期", ("日期", "date")),
    ("版本/版次", ("版本", "版次", "rev", "revision")),
    ("设计/审核", ("设计", "绘图", "制图", "校对", "审核", "批准", "drawn", "checked", "approved")),
]

TECH_KEYWORD_RULES: List[Tuple[str, Tuple[str, ...]]] = [
    ("公差", ("公差", "未注公差", "tolerance", "iso 2768", "±")),
    ("热处理", ("热处理", "淬火", "回火", "退火", "正火", "调质", "渗碳", "氮化", "hrc", "hb", "heat treat")),
    ("表面粗糙度", ("粗糙度", "ra", "rz", "roughness")),
]


def _fmt_num(val: float) -> str:
    s = f"{val:.3f}".rstrip("0").rstrip(".")
    return "0" if s in ("-0", "") else s


def _normalize_layer(name: Optional[str]) -> str:
    s = (name or "").strip()
    return s if s else "0"


def clean_mtext(raw: str) -> str:
    """清理常见 MTEXT 控制序列，保留可读文字。"""
    s = raw or ""
    # 常见 DXF 特殊符号转义
    s = re.sub(r"%%[cC]", "Ø", s)
    s = re.sub(r"%%[pP]", "±", s)
    s = re.sub(r"%%[dD]", "°", s)
    # 换行与不间断空格
    s = s.replace("\\P", "\n").replace("\\p", "\n").replace("\\~", " ")
    # 移除常见格式控制符：\f...; \H...; \C...; \W...; \Q...; \T...; \A...; \S...;
    s = re.sub(r"\\[fFHhCcWwQqTtAa]\s*[^;\\{}]*;", "", s)
    # 移除 \L \l \O \o \K \k 开关
    s = re.sub(r"\\[LlOoKk]", "", s)
    # 移除非转义花括号
    s = s.replace("{", "").replace("}", "")
    # 还原常见转义符
    s = s.replace("\\\\", "\\")
    lines = [re.sub(r"[ \t]+", " ", line).strip() for line in s.splitlines()]
    return "\n".join(line for line in lines if line)


def _read_text_with_fallback(path: Path) -> Tuple[str, str]:
    """只读读取文件，先检查二进制 DXF / DWG 文件头，再按 UTF-8 / GB18030 解码。"""
    if not path.exists():
        raise DxfParseError(f"输入文件不存在：{path}")
    if not path.is_file():
        raise DxfParseError(f"输入路径不是普通文件：{path}")

    try:
        raw = path.read_bytes()
    except OSError as exc:
        raise DxfParseError(f"无法读取输入文件：{exc}") from exc

    if not raw:
        raise DxfParseError("输入文件为空，不是有效的 ASCII DXF 文件。")

    head_ascii = raw[:32]
    if head_ascii.startswith(b"AutoCAD Binary DXF"):
        raise DxfParseError("不支持二进制 DXF（AutoCAD Binary DXF），请另存为 ASCII DXF 后重试。")
    if len(raw) >= 6 and raw[:4] == b"AC10" and raw[4:6].isdigit():
        raise DxfParseError("不支持 DWG 格式文件，请先导出为 ASCII DXF 后重试。")
    if b"\x00" in raw[:1024]:
        raise DxfParseError("文件内容包含空字节，可能为二进制文件；仅支持 ASCII DXF。")

    for enc in ("utf-8-sig", "gb18030"):
        try:
            return raw.decode(enc), enc
        except UnicodeDecodeError:
            continue
    raise DxfParseError("无法以 UTF-8 或 GB18030 编码解码输入文件，请确认其为 ASCII DXF。")


def _iter_group_pairs(text: str) -> List[Tuple[int, str]]:
    """把 ASCII DXF 文本解析为 (组码, 值) 列表。"""
    lines = text.splitlines()
    # 去掉末尾纯空行（保留内部空值行，因为某些组码值可为空）
    while lines and lines[-1] == "":
        lines.pop()
    if len(lines) < 2:
        raise DxfParseError("文件内容过短，缺少有效的 DXF 组码数据。")
    if len(lines) % 2 != 0:
        raise DxfParseError(
            f"DXF 组码行数不是偶数（共 {len(lines)} 行），文件可能不完整或格式已损坏。"
        )

    pairs: List[Tuple[int, str]] = []
    for i in range(0, len(lines), 2):
        code_str = lines[i].strip()
        val_str = lines[i + 1].strip()
        try:
            code = int(code_str)
        except ValueError as exc:
            raise DxfParseError(
                f"第 {i + 1} 行不是合法的 DXF 整数组码：{code_str!r}"
            ) from exc
        pairs.append((code, val_str))
    return pairs


def _to_float(val: str, field_name: str, entity_type: str) -> float:
    try:
        num = float(val)
    except ValueError as exc:
        raise DxfParseError(
            f"实体 {entity_type} 的 {field_name} 不是有效数值：{val!r}"
        ) from exc
    return num


def _flush_entity(
    entity_type: Optional[str],
    entries: List[Tuple[int, str]],
    data: DxfData,
) -> None:
    if not entity_type:
        return
    et = entity_type.upper()

    layer = "0"
    for code, val in entries:
        if code == 8 and val:
            layer = _normalize_layer(val)
            break

    if et in ("CIRCLE", "TEXT", "MTEXT") or entries:
        if layer and layer not in data.referenced_layers:
            data.referenced_layers.append(layer)

    if et == "CIRCLE":
        x = y = z = 0.0
        radius: Optional[float] = None
        for code, val in entries:
            if code == 10:
                x = _to_float(val, "X 坐标(10)", et)
            elif code == 20:
                y = _to_float(val, "Y 坐标(20)", et)
            elif code == 30:
                z = _to_float(val, "Z 坐标(30)", et)
            elif code == 40:
                radius = _to_float(val, "半径(40)", et)
        if radius is None:
            raise DxfParseError("检测到 CIRCLE 实体缺少半径组码(40)。")
        if radius <= 0:
            raise DxfParseError(f"检测到 CIRCLE 实体半径非正数：{radius}")
        data.holes.append(Hole(x=x, y=y, z=z, diameter=radius * 2.0, layer=layer))

    elif et == "TEXT":
        raw_parts: List[str] = []
        x: Optional[float] = None
        y: Optional[float] = None
        for code, val in entries:
            if code == 1:
                raw_parts.append(val)
            elif code == 10:
                x = _to_float(val, "X 坐标(10)", et)
            elif code == 20:
                y = _to_float(val, "Y 坐标(20)", et)
        raw = "".join(raw_parts)
        cleaned = clean_mtext(raw) if "%%" in raw else raw.strip()
        if cleaned:
            data.texts.append(TextItem(kind="TEXT", text=cleaned, raw_text=raw, layer=layer, x=x, y=y))

    elif et == "MTEXT":
        chunks_3: List[str] = []
        chunks_1: List[str] = []
        x = None
        y = None
        for code, val in entries:
            if code == 3:
                chunks_3.append(val)
            elif code == 1:
                chunks_1.append(val)
            elif code == 10:
                x = _to_float(val, "X 坐标(10)", et)
            elif code == 20:
                y = _to_float(val, "Y 坐标(20)", et)
        raw = "".join(chunks_3) + "".join(chunks_1)
        cleaned = clean_mtext(raw)
        if cleaned:
            data.texts.append(TextItem(kind="MTEXT", text=cleaned, raw_text=raw, layer=layer, x=x, y=y))


def parse_dxf_file(dxf_path: Path) -> DxfData:
    """只读解析指定 ASCII DXF 文件。"""
    text, encoding = _read_text_with_fallback(dxf_path)
    pairs = _iter_group_pairs(text)

    data = DxfData(source_name=dxf_path.name, encoding=encoding)
    section: Optional[str] = None
    has_entities_section = False
    has_eof = False

    # TABLES 状态
    in_layer_table = False
    current_table_record: Optional[str] = None

    # ENTITIES 状态
    current_entity: Optional[str] = None
    current_entries: List[Tuple[int, str]] = []

    i = 0
    total = len(pairs)
    while i < total:
        code, val = pairs[i]
        upper_val = val.upper()

        if code == 0 and upper_val == "EOF":
            if section == "ENTITIES":
                _flush_entity(current_entity, current_entries, data)
                current_entity = None
                current_entries = []
            has_eof = True
            break

        if code == 0 and upper_val == "SECTION":
            if i + 1 >= total or pairs[i + 1][0] != 2:
                raise DxfParseError("DXF SECTION 缺少有效的段名组码(2)。")
            section = pairs[i + 1][1].upper()
            if section == "ENTITIES":
                has_entities_section = True
            in_layer_table = False
            current_table_record = None
            current_entity = None
            current_entries = []
            i += 2
            continue

        if code == 0 and upper_val == "ENDSEC":
            if section == "ENTITIES":
                _flush_entity(current_entity, current_entries, data)
                current_entity = None
                current_entries = []
            section = None
            in_layer_table = False
            current_table_record = None
            i += 1
            continue

        if section == "TABLES":
            if code == 0 and upper_val == "TABLE":
                if i + 1 < total and pairs[i + 1][0] == 2:
                    in_layer_table = pairs[i + 1][1].upper() == "LAYER"
                    i += 2
                    continue
            elif code == 0 and upper_val == "ENDTAB":
                in_layer_table = False
                current_table_record = None
            elif in_layer_table:
                if code == 0:
                    current_table_record = upper_val
                elif current_table_record == "LAYER" and code == 2 and val:
                    lname = _normalize_layer(val)
                    if lname not in data.defined_layers:
                        data.defined_layers.append(lname)

        elif section == "ENTITIES":
            if code == 0:
                _flush_entity(current_entity, current_entries, data)
                current_entity = val
                current_entries = []
            else:
                current_entries.append((code, val))

        i += 1

    if not has_eof:
        raise DxfParseError("DXF 文件缺少 EOF 结束标记，文件可能不完整。")
    if not has_entities_section:
        raise DxfParseError("DXF 文件缺少 ENTITIES 实体段，无法提取图纸要素。")

    return data


def group_holes_by_diameter(holes: Sequence[Hole]) -> List[Tuple[float, List[Hole]]]:
    """按保留 3 位小数的直径分组并排序。"""
    buckets: Dict[float, List[Hole]] = defaultdict(list)
    for h in holes:
        buckets[round(h.diameter, 3)].append(h)

    grouped: List[Tuple[float, List[Hole]]] = []
    for diam in sorted(buckets.keys()):
        items = sorted(buckets[diam], key=lambda item: (item.x, item.y, item.z, item.layer))
        grouped.append((diam, items))
    return grouped


def check_keyword_rules(
    texts: Sequence[TextItem],
    rules: Sequence[Tuple[str, Tuple[str, ...]]],
) -> Tuple[List[Tuple[str, List[str]]], List[str]]:
    """检查文字条目中是否出现指定关键词规则。"""
    found: List[Tuple[str, List[str]]] = []
    missing: List[str] = []

    for label, keywords in rules:
        matches: List[str] = []
        for item in texts:
            low = item.text.lower()
            if any(kw.lower() in low for kw in keywords):
                snippet = " ".join(item.text.splitlines())
                if len(snippet) > 60:
                    snippet = snippet[:57] + "..."
                if snippet not in matches:
                    matches.append(snippet)
        if matches:
            found.append((label, matches))
        else:
            missing.append(label)
    return found, missing


def write_holes_csv(holes: Sequence[Hole], csv_path: Path) -> None:
    grouped = group_holes_by_diameter(holes)
    with csv_path.open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["直径", "同径数量", "孔序号", "X", "Y", "Z", "图层"])
        idx = 1
        for diam, items in grouped:
            count = len(items)
            for h in items:
                writer.writerow([
                    _fmt_num(diam),
                    count,
                    f"H{idx:03d}",
                    _fmt_num(h.x),
                    _fmt_num(h.y),
                    _fmt_num(h.z),
                    h.layer,
                ])
                idx += 1


def build_layer_rows(data: DxfData) -> List[Tuple[str, str, int, int]]:
    all_layers: List[str] = []
    for lname in data.defined_layers + data.referenced_layers:
        if lname not in all_layers:
            all_layers.append(lname)
    hole_counts: Dict[str, int] = defaultdict(int)
    text_counts: Dict[str, int] = defaultdict(int)
    for h in data.holes:
        hole_counts[h.layer] += 1
    for t in data.texts:
        text_counts[t.layer] += 1

    defined_set = set(data.defined_layers)
    ref_set = set(data.referenced_layers)
    rows: List[Tuple[str, str, int, int]] = []
    for lname in all_layers:
        if lname in defined_set and lname in ref_set:
            src = "定义+引用"
        elif lname in defined_set:
            src = "仅图层表定义"
        else:
            src = "仅实体引用"
        rows.append((lname, src, hole_counts[lname], text_counts[lname]))
    return rows


def render_markdown_report(data: DxfData) -> str:
    grouped = group_holes_by_diameter(data.holes)
    layer_rows = build_layer_rows(data)
    title_found, title_missing = check_keyword_rules(data.texts, TITLE_FIELD_RULES)
    tech_found, tech_missing = check_keyword_rules(data.texts, TECH_KEYWORD_RULES)

    lines: List[str] = [
        f"# DXF 图纸检查报告：{data.source_name}",
        "",
        "> 本报告由本地脚本基于 ASCII DXF 组码只读生成；关键词匹配仅作提示，最终结论须由人工复核。",
        "",
        "## 1. 概览",
        "",
        "| 项目 | 数值 |",
        "| --- | --- |",
        f"| 输入文件 | `{data.source_name}` |",
        f"| 文件编码 | `{data.encoding}` |",
        f"| 识别孔总数（CIRCLE） | {len(data.holes)} |",
        f"| 直径规格数 | {len(grouped)} |",
        f"| 图层总数 | {len(layer_rows)} |",
        f"| 文字条目数（TEXT/MTEXT） | {len(data.texts)} |",
        "",
        "## 2. 孔表汇总",
        "",
    ]

    if grouped:
        lines.extend([
            "明细坐标已输出至同目录 `holes.csv`。",
            "",
            "| 直径 | 数量 | 涉及图层 | 坐标示例（前 5 个） |",
            "| --- | --- | --- | --- |",
        ])
        for diam, items in grouped:
            layers = "、".join(sorted({h.layer for h in items}))
            sample_coords = "；".join(
                f"({_fmt_num(h.x)}, {_fmt_num(h.y)})" for h in items[:5]
            )
            if len(items) > 5:
                sample_coords += f" 等共 {len(items)} 处"
            lines.append(f"| Ø{_fmt_num(diam)} | {len(items)} | {layers} | {sample_coords} |")
    else:
        lines.append("未在 `ENTITIES` 段中识别到 `CIRCLE` 实体。")

    lines.extend([
        "",
        "## 3. 图层清单",
        "",
    ])
    if layer_rows:
        lines.extend([
            "| 图层名称 | 来源 | CIRCLE 数量 | 文字数量 |",
            "| --- | --- | --- | --- |",
        ])
        for lname, src, hc, tc in layer_rows:
            lines.append(f"| `{lname}` | {src} | {hc} | {tc} |")
    else:
        lines.append("未检测到任何图层定义或实体引用。")

    lines.extend([
        "",
        "## 4. 标题栏常见字段检查",
        "",
        "| 字段 | 状态 | 命中示例 |",
        "| --- | --- | --- |",
    ])
    found_title_map = dict(title_found)
    for label, _ in TITLE_FIELD_RULES:
        if label in found_title_map:
            sample = " / ".join(found_title_map[label][:2])
            lines.append(f"| {label} | 已检出 | {sample} |")
        else:
            lines.append(f"| {label} | 未检出 | — |")

    lines.extend([
        "",
        "## 5. 技术要求与标注关键词检查",
        "",
        "| 类别 | 状态 | 命中示例 |",
        "| --- | --- | --- |",
    ])
    found_tech_map = dict(tech_found)
    for label, _ in TECH_KEYWORD_RULES:
        if label in found_tech_map:
            sample = " / ".join(found_tech_map[label][:2])
            lines.append(f"| {label} | 已检出 | {sample} |")
        else:
            lines.append(f"| {label} | 未检出 | — |")

    lines.extend([
        "",
        "## 6. 待确认项",
        "",
    ])
    pending: List[str] = []
    if not data.holes:
        pending.append("未检出 `CIRCLE` 孔实体；如孔以圆弧、椭圆或块引用表示，请人工复核。")
    if not data.texts:
        pending.append("未检出 `TEXT`/`MTEXT` 文字实体；如文字已炸开为线条或在块内，请人工复核。")
    for label in title_missing:
        pending.append(f"标题栏未检出字段关键词：**{label}**。")
    for label in tech_missing:
        pending.append(f"标注文字未检出技术要求关键词：**{label}**。")

    if pending:
        for item in pending:
            lines.append(f"- [ ] {item}")
    else:
        lines.append("- 无缺漏提示项（仍建议人工核对具体数值与要求）。")

    lines.extend([
        "",
        "## 7. 解析说明与局限",
        "",
        "- 仅支持 ASCII DXF（组码格式）；不支持二进制 DXF 与 DWG。",
        "- 仅统计 `ENTITIES` 段中的 `CIRCLE`、`TEXT`、`MTEXT`；不解析 `ARC`、`ELLIPSE` 或块定义/块引用。",
        "- 输入文件全程只读，不会被修改。",
        "",
    ])
    return "\n".join(lines)


def run_check(dxf_path: Path, output_dir: Path) -> Tuple[Path, Path, DxfData]:
    data = parse_dxf_file(dxf_path)
    try:
        output_dir.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        raise DxfParseError(f"无法创建输出目录：{exc}") from exc

    csv_path = output_dir / "holes.csv"
    report_path = output_dir / "report.md"
    try:
        write_holes_csv(data.holes, csv_path)
        report_path.write_text(render_markdown_report(data), encoding="utf-8")
    except OSError as exc:
        raise DxfParseError(f"写入输出文件失败：{exc}") from exc
    return csv_path, report_path, data


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="check_dxf.py",
        description="只读解析 ASCII DXF，生成孔表 CSV（holes.csv）与 Markdown 检查报告（report.md）。",
    )
    parser.add_argument("input_dxf", help="输入的 ASCII DXF 文件路径")
    parser.add_argument("output_dir", help="输出目录路径（不存在时自动创建）")
    return parser


def main(argv: Optional[Iterable[str]] = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(list(argv) if argv is not None else None)
    try:
        csv_path, report_path, data = run_check(Path(args.input_dxf), Path(args.output_dir))
    except DxfParseError as exc:
        print(f"错误：{exc}", file=sys.stderr)
        return 1
    except Exception as exc:
        print(f"错误：处理 DXF 文件时发生未预期异常：{exc}", file=sys.stderr)
        return 1

    print(
        f"检查完成：孔 {len(data.holes)} 个，文字 {len(data.texts)} 条，图层 "
        f"{len(build_layer_rows(data))} 个。"
    )
    print(f"孔表 CSV：{csv_path}")
    print(f"检查报告：{report_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
