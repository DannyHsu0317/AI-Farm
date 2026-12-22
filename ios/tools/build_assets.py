#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
AI Farm Monitor · iOS 资源目录生成脚本
从 ai_dispatch 的奶蛙素材生成 Assets.xcassets：
  - AppIcon（1024×1024，去除 alpha 通道，满足 iOS 图标要求）
  - LaunchLogo（启动画面 logo，512×512）
  - 6 个成员头像 imageset（AvatarGpt / AvatarWorkbuddy / AvatarGemini / AvatarAntigravity / AvatarDoubao / AvatarMetaMuse）
  - 9 个状态奶蛙 imageset（StatusIdle / StatusWorking / ...）
  - AccentColor（奶蛙黄）
用法：python ios/tools/build_assets.py
依赖：Pillow（pip install pillow）
"""
import json
import os
import sys

try:
    from PIL import Image
except ImportError:
    print("需要 Pillow：python -m pip install pillow")
    sys.exit(1)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))          # ios/
PROJ = os.path.dirname(ROOT)                                                 # AI-Farm/
SRC = os.path.join(PROJ, "ai_dispatch", "assets", "naiwa")
ICON = os.path.join(PROJ, "ai_dispatch", "icon.png")
OUT = os.path.join(ROOT, "AIFarmMonitor", "AIFarmMonitor", "Resources", "Assets.xcassets")

AVATARS = [
    ("gpt", "AvatarGpt"),
    ("workbuddy", "AvatarWorkbuddy"),
    ("gemini", "AvatarGemini"),
    ("antigravity", "AvatarAntigravity"),
    ("doubao", "AvatarDoubao"),
    ("meta_muse", "AvatarMetaMuse"),
]

STATUS = [
    ("idle", "StatusIdle"),
    ("working", "StatusWorking"),
    ("waiting", "StatusWaiting"),
    ("approval", "StatusApproval"),
    ("error", "StatusError"),
    ("offline", "StatusOffline"),
    ("success", "StatusSuccess"),
    ("connecting", "StatusConnecting"),
    ("celebration", "StatusCelebration"),
]


def write_json(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)
        f.write("\n")


def imageset(name, src_path, out_name):
    d = os.path.join(OUT, name + ".imageset")
    os.makedirs(d, exist_ok=True)
    img = Image.open(src_path).convert("RGBA")
    if img.size != (512, 512):
        img = img.resize((512, 512), Image.LANCZOS)
    img.save(os.path.join(d, out_name), "PNG", optimize=True)
    write_json(os.path.join(d, "Contents.json"), {
        "images": [
            {"filename": out_name, "idiom": "universal", "scale": "1x"},
            {"idiom": "universal", "scale": "2x"},
            {"idiom": "universal", "scale": "3x"},
        ],
        "info": {"author": "xcode", "version": 1},
    })
    print("  imageset", name, "<-", os.path.relpath(src_path, PROJ))


def main():
    if not os.path.exists(ICON):
        print("找不到图标源文件：", ICON)
        sys.exit(1)
    os.makedirs(OUT, exist_ok=True)
    write_json(os.path.join(OUT, "Contents.json"), {"info": {"author": "xcode", "version": 1}})

    # AppIcon：1024×1024，RGB 无 alpha
    d = os.path.join(OUT, "AppIcon.appiconset")
    os.makedirs(d, exist_ok=True)
    icon = Image.open(ICON).convert("RGBA")
    if icon.size != (1024, 1024):
        icon = icon.resize((1024, 1024), Image.LANCZOS)
    bg = Image.new("RGB", icon.size, (255, 255, 255))
    bg.paste(icon, mask=icon.split()[3])
    bg.save(os.path.join(d, "AppIcon-1024.png"), "PNG", optimize=True)
    write_json(os.path.join(d, "Contents.json"), {
        "images": [
            {"filename": "AppIcon-1024.png", "idiom": "universal", "platform": "ios", "size": "1024x1024"}
        ],
        "info": {"author": "xcode", "version": 1},
    })
    print("  AppIcon <-", os.path.relpath(ICON, PROJ))

    # 启动 logo
    d = os.path.join(OUT, "LaunchLogo.imageset")
    os.makedirs(d, exist_ok=True)
    logo = Image.open(ICON).convert("RGBA").resize((512, 512), Image.LANCZOS)
    logo.save(os.path.join(d, "launch-logo.png"), "PNG", optimize=True)
    write_json(os.path.join(d, "Contents.json"), {
        "images": [
            {"filename": "launch-logo.png", "idiom": "universal", "scale": "1x"},
            {"idiom": "universal", "scale": "2x"},
            {"idiom": "universal", "scale": "3x"},
        ],
        "info": {"author": "xcode", "version": 1},
    })
    print("  LaunchLogo")

    # AccentColor（浅色 #B8860A / 深色 #D9A61E）
    write_json(os.path.join(OUT, "AccentColor.colorset", "Contents.json"), {
        "colors": [
            {
                "idiom": "universal",
                "color": {"color-space": "srgb", "components": {"red": "0.722", "green": "0.525", "blue": "0.039", "alpha": "1.000"}},
            },
            {
                "idiom": "universal",
                "appearances": [{"appearance": "luminosity", "value": "dark"}],
                "color": {"color-space": "srgb", "components": {"red": "0.851", "green": "0.651", "blue": "0.118", "alpha": "1.000"}},
            },
        ],
        "info": {"author": "xcode", "version": 1},
    })
    print("  AccentColor")

    # 成员头像
    for key, asset in AVATARS:
        src = os.path.join(SRC, "members", key + ".png")
        if not os.path.exists(src):
            print("  [跳过] 缺少", src)
            continue
        imageset(asset, src, key + ".png")

    # 状态奶蛙
    for key, asset in STATUS:
        src = os.path.join(SRC, "status", key + ".png")
        if not os.path.exists(src):
            print("  [跳过] 缺少", src)
            continue
        imageset(asset, src, key + ".png")

    print("完成：", OUT)


if __name__ == "__main__":
    main()
