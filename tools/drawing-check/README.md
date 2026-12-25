# DXF 图纸检查工具（tools/drawing-check）

用于本地只读检查 ASCII DXF 图纸文件的轻量命令行工具，仅使用 Python 3 标准库，无需安装第三方依赖。

## 功能

1. 只读解析 ASCII DXF（组码格式），提取：
   - `ENTITIES` 段中的 `CIRCLE`（孔）位置 `(X, Y, Z)`、直径与所在图层；
   - `ENTITIES` 段中的 `TEXT` / `MTEXT` 文字（清理常见 MTEXT 格式控制符）；
   - 图层清单（汇总 `TABLES/LAYER` 定义及实体引用）。
2. 输出孔表 `holes.csv`（UTF-8-SIG）：按直径分组计数，列出每个孔的序号、坐标与图层。
3. 输出检查报告 `report.md`（UTF-8）：包括概览、孔表汇总、图层清单、标题栏常见字段检查（图号、名称/标题、材料、比例、日期、版本/版次、设计/审核）、标注文字关键词检查（公差、热处理、表面粗糙度），未检出项统一列为待确认项。

## 用法

```bash
python tools/drawing-check/check_dxf.py <输入.dxf> <输出目录>
```

输出目录不存在时会自动创建，并生成：
- `<输出目录>/holes.csv`
- `<输出目录>/report.md`

输入文件全程只读，不会被修改；解析失败时会在标准错误输出可读提示并以非零状态码退出。

## 运行测试

单元测试全部使用代码生成的合成 DXF，不依赖任何真实图纸：

```bash
python -m unittest discover -s tools/drawing-check -v
```

## 局限说明

- 仅支持 **ASCII DXF**（组码格式，UTF-8 或 GB18030 编码）。
- **不支持**二进制 DXF（`AutoCAD Binary DXF`）和 **DWG** 文件；需先在 CAD 工具中另存/导出为 ASCII DXF。
- **圆弧（`ARC`）、椭圆（`ELLIPSE`）及多段线**暂不识别为孔。
- 仅解析 `ENTITIES` 段，不展开 `BLOCKS` 块定义/块引用中的实体或文字。
- 标题栏字段与技术要求检查基于关键词匹配，结果仅作辅助提示，最终结论须由人工复核。
