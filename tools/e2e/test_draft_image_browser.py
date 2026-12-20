#!/usr/bin/env python3
"""草稿白板贴图交互真实浏览器回归测试。

真实浏览器（Chromium）跑完整链路：
  粘贴图形到草稿 → 选中 → 拖左上角缩放 → 点右下角选旋转中心并绕其旋转
  → 点左下角缩放 → 再点右下角选旋转中心并旋转。
同时验证：
- 四个角缩放控制点在任意旋转角度都位于最上层（不会被删除钮/画布吃掉）
- 缩放光标方向与屏幕上的对角线一致（左上/右下 nwse，右上/左下 nesw）
- 点按角点（含 1px 手指抖动）只切换旋转中心、不触发微缩放
- 绕角点旋转后该角坐标保持不动；缩放的固定对角保持不动

运行（自带启动 Vite dev server、结束自动关闭）：
  python3 tools/e2e/test_draft_image_browser.py
可选环境变量 E2E_BASE_URL 复用已有 Vite dev server（如 http://localhost:5199）。
"""
from __future__ import annotations

import math
import os
import signal
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

from playwright.sync_api import Page, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
HARNESS_PATH = "/e2e/draft-harness.html"
SVG = (
    '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120">'
    '<rect x="2" y="2" width="236" height="116" fill="#dbeafe" stroke="#2563eb" stroke-width="4"/>'
    '<text x="16" y="34" font-size="20" font-family="sans-serif" fill="#1e3a8a">TOP-LEFT</text>'
    "</svg>"
)


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


class DevServer:
    def __init__(self) -> None:
        self.proc: subprocess.Popen[bytes] | None = None
        self.base_url = os.environ.get("E2E_BASE_URL", "").rstrip("/")

    def __enter__(self) -> str:
        if self.base_url:
            return self.base_url
        port = _free_port()
        vite = ROOT / "apps" / "web" / "node_modules" / ".bin" / "vite"
        cmd = [str(vite), "--port", str(port), "--strictPort"] if vite.exists() else [
            "npx", "vite", "--port", str(port), "--strictPort",
        ]
        self.proc = subprocess.Popen(
            cmd,
            cwd=str(ROOT / "apps" / "web"),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        self.base_url = f"http://127.0.0.1:{port}"
        deadline = time.time() + 30
        while time.time() < deadline:
            try:
                with urllib.request.urlopen(f"{self.base_url}{HARNESS_PATH}", timeout=1) as resp:
                    if resp.status == 200:
                        return self.base_url
            except Exception:
                time.sleep(0.25)
        raise RuntimeError(f"Vite dev server 未在 30s 内就绪：{self.base_url}")

    def __exit__(self, *exc: object) -> None:
        if self.proc is not None:
            try:
                os.killpg(os.getpgid(self.proc.pid), signal.SIGTERM)
            except ProcessLookupError:
                pass
            try:
                self.proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(os.getpgid(self.proc.pid), signal.SIGKILL)
                except ProcessLookupError:
                    pass


def launch_browser(p):
    last_error: Exception | None = None
    for kwargs in ({"channel": "chrome"}, {}):
        try:
            return p.chromium.launch(headless=True, **kwargs)
        except Exception as e:  # noqa: BLE001 - 逐个尝试可用的 Chromium
            last_error = e
    raise RuntimeError(f"无法启动 Chromium（可执行 playwright install chromium）：{last_error}")


def image_state(page: Page) -> dict:
    imgs = page.evaluate("window.__draftImages()")
    assert len(imgs) == 1, f"草稿里应恰好有 1 张贴图，实际 {len(imgs)}: {imgs}"
    im = imgs[0]
    return {k: im.get(k) for k in ("id", "x", "y", "w", "h", "angle")}


def canvas_box(page: Page) -> dict:
    return page.evaluate(
        """() => {
            const r = document.querySelector('canvas').getBoundingClientRect();
            return { x: r.x, y: r.y, w: r.width, h: r.height };
        }"""
    )


def handles(page: Page) -> dict[str, dict]:
    """四角控制点的屏幕中心与光标。"""
    rows = page.evaluate(
        """() => Array.from(document.querySelectorAll('[data-corner]')).map((el) => {
            const r = el.getBoundingClientRect();
            return {
              corner: el.getAttribute('data-corner'),
              x: r.left + r.width / 2,
              y: r.top + r.height / 2,
              cursor: getComputedStyle(el).cursor,
            };
        })"""
    )
    assert len(rows) == 4, f"选中后应有 4 个角控制点，实际 {rows}"
    return {r["corner"]: r for r in rows}


def screen_corners(page: Page) -> dict[str, dict]:
    """按屏幕方位（tl/tr/bl/br）命名四角控制点，旋转后角名会换位。"""
    hs = list(handles(page).values())
    return {
        "tl": min(hs, key=lambda h: h["x"] + h["y"]),
        "tr": min(hs, key=lambda h: h["y"] - h["x"]),
        "bl": min(hs, key=lambda h: h["x"] - h["y"]),
        "br": max(hs, key=lambda h: h["x"] + h["y"]),
    }


def image_screen_center(page: Page, im: dict) -> tuple[float, float]:
    cb = canvas_box(page)
    return (cb["x"] + im["x"] + im["w"] / 2, cb["y"] + im["y"] + im["h"] / 2)


def drag(page: Page, start: tuple[float, float], end: tuple[float, float], steps: int = 12) -> None:
    page.mouse.move(start[0], start[1])
    page.mouse.down()
    for i in range(1, steps + 1):
        page.mouse.move(
            start[0] + (end[0] - start[0]) * i / steps,
            start[1] + (end[1] - start[1]) * i / steps,
        )
    page.mouse.up()
    page.wait_for_timeout(120)


def tap_with_jitter(page: Page, pt: tuple[float, float]) -> None:
    """模拟真实手指点按：按下→抬起之间带 1px 抖动。"""
    page.mouse.move(pt[0], pt[1])
    page.mouse.down()
    page.mouse.move(pt[0] + 1, pt[1] + 1)
    page.mouse.up()
    page.wait_for_timeout(120)


def assert_handles_on_top_and_cursor(page: Page, label: str) -> None:
    """四角控制点必须在最上层（elementFromPoint 命中自身），且光标与屏幕对角线一致。"""
    im = image_state(page)
    cx, cy = image_screen_center(page, im)
    hs = handles(page)
    for corner, h in hs.items():
        hit = page.evaluate(
            """([x, y]) => {
                const el = document.elementFromPoint(x, y);
                return el ? el.getAttribute('data-corner') : null;
            }""",
            [h["x"], h["y"]],
        )
        assert hit == corner, (
            f"[{label}] 角点 {corner} 被其它元素盖住（elementFromPoint 命中 {hit!r}，坐标 {h['x']:.1f},{h['y']:.1f}）"
        )
        dx = h["x"] - cx
        dy = h["y"] - cy
        expected = "nwse-resize" if dx * dy >= 0 else "nesw-resize"
        assert h["cursor"] == expected, (
            f"[{label}] 角点 {corner} 光标应为 {expected}，实际 {h['cursor']}"
        )


def assert_screen_cursor_map(page: Page, label: str) -> None:
    """屏幕四角光标方向：左上/右下 nwse-resize，右上/左下 nesw-resize。"""
    sc = screen_corners(page)
    expected = {"tl": "nwse-resize", "tr": "nesw-resize", "bl": "nesw-resize", "br": "nwse-resize"}
    for pos in ("tl", "tr", "bl", "br"):
        got = sc[pos]["cursor"]
        assert got == expected[pos], f"[{label}] 屏幕 {pos} 光标应为 {expected[pos]}，实际 {got}"


def rotate_around_screen_corner(page: Page, pos: str, label: str) -> None:
    """点按屏幕某角的控制点（指定旋转中心）→ 拖旋转手柄转 90°；该角应保持不动。"""
    im = image_state(page)
    before_angle = im.get("angle") or 0.0
    corner = screen_corners(page)[pos]
    corner_name = corner["corner"]
    pivot = (corner["x"], corner["y"])
    tap_with_jitter(page, pivot)
    # 点按不应缩放（1px 抖动被迟滞吃掉）
    after_tap = image_state(page)
    assert (after_tap["w"], after_tap["h"], after_tap["x"], after_tap["y"]) == (
        im["w"], im["h"], im["x"], im["y"],
    ), f"[{label}] 点按角点不应改动贴图几何（抖动不应触发微缩放）"

    rh = page.evaluate("window.__draftRotateHandle()")
    assert rh, f"[{label}] 找不到旋转手柄"
    vx = rh["x"] - pivot[0]
    vy = rh["y"] - pivot[1]
    # 屏幕坐标顺时针 +90°： (vx, vy) -> (-vy, vx)
    target = (pivot[0] - vy, pivot[1] + vx)
    drag(page, (rh["x"], rh["y"]), target, steps=14)
    after = image_state(page)
    after_angle = after.get("angle") or 0.0
    delta = (after_angle - before_angle + math.pi) % (2 * math.pi) - math.pi
    assert abs(delta - math.pi / 2) < 0.05, (
        f"[{label}] 绕 {corner_name} 应转 +90°，实际 Δ={math.degrees(delta):.2f}°"
    )
    fixed = handles(page)[corner_name]
    moved = math.hypot(fixed["x"] - pivot[0], fixed["y"] - pivot[1])
    assert moved < 1.5, f"[{label}] 旋转后中心角 {corner_name} 应固定，实际移动 {moved:.2f}px"


def resize_from_screen_corner(page: Page, pos: str, distance: float, label: str) -> None:
    """沿屏幕对角线向外拖某角控制点：尺寸应变大，固定对角应保持不动。"""
    im = image_state(page)
    before_size = (im["w"], im["h"])
    cx, cy = image_screen_center(page, im)
    corner = screen_corners(page)[pos]
    corner_name = corner["corner"]
    opposite_name = {"nw": "se", "ne": "sw", "sw": "ne", "se": "nw"}[corner_name]
    opposite_before = handles(page)[opposite_name]
    vx = corner["x"] - cx
    vy = corner["y"] - cy
    norm = math.hypot(vx, vy)
    assert norm > 1, f"[{label}] 角点与中心重合，无法向外拖拽"
    end = (corner["x"] + vx / norm * distance, corner["y"] + vy / norm * distance)
    drag(page, (corner["x"], corner["y"]), end)
    after = image_state(page)
    assert after["w"] > before_size[0] + 5, (
        f"[{label}] 拖 {pos}（{corner_name}）角应放大：{before_size} → {(after['w'], after['h'])}"
    )
    opposite_after = handles(page)[opposite_name]
    moved = math.hypot(
        opposite_after["x"] - opposite_before["x"],
        opposite_after["y"] - opposite_before["y"],
    )
    assert moved < 1.5, f"[{label}] 缩放时固定对角 {opposite_name} 应不动，实际移动 {moved:.2f}px"


def paste_image(page: Page) -> None:
    page.evaluate(
        """(svg) => {
            const file = new File([svg], 'figure.svg', { type: 'image/svg+xml' });
            const dt = new DataTransfer();
            dt.items.add(file);
            document.dispatchEvent(new ClipboardEvent('paste', {
                clipboardData: dt, bubbles: true, cancelable: true,
            }));
        }""",
        SVG,
    )
    deadline = time.time() + 5
    while time.time() < deadline:
        if page.evaluate("window.__draftImages().length") == 1:
            return
        page.wait_for_timeout(100)
    raise AssertionError("粘贴图片后草稿里未出现贴图")


def run_flow(page: Page, base_url: str) -> None:
    page.goto(f"{base_url}{HARNESS_PATH}")
    page.wait_for_selector("canvas")
    page.wait_for_timeout(300)
    page.click("#reset")
    page.wait_for_timeout(150)

    # 1. 拷贝图形到草稿 + 选中
    paste_image(page)
    page.wait_for_timeout(150)
    page.click('button[title^="选中"]')
    page.wait_for_timeout(150)
    im = image_state(page)
    cb = canvas_box(page)
    cx, cy = image_screen_center(page, im)
    page.mouse.click(cx, cy)
    page.wait_for_timeout(150)
    assert len(handles(page)) == 4
    assert_handles_on_top_and_cursor(page, "选中初始")
    assert_screen_cursor_map(page, "选中初始")

    # 2. 点左上角缩放
    resize_from_screen_corner(page, "tl", 40, "左上角缩放")
    assert_handles_on_top_and_cursor(page, "左上角缩放后")

    # 3. 点右下角选旋转中心并旋转 90°
    rotate_around_screen_corner(page, "br", "右下角旋转①")
    assert_handles_on_top_and_cursor(page, "右下角旋转①后")
    assert_screen_cursor_map(page, "右下角旋转①后")

    # 4. 再点左下角缩放（旋转后角名已换位，按屏幕方位取）
    resize_from_screen_corner(page, "bl", 40, "左下角缩放")
    assert_handles_on_top_and_cursor(page, "左下角缩放后")
    assert_screen_cursor_map(page, "左下角缩放后")

    # 5. 再点右下角选旋转中心并旋转 90°
    rotate_around_screen_corner(page, "br", "右下角旋转②")
    assert_handles_on_top_and_cursor(page, "右下角旋转②后")
    assert_screen_cursor_map(page, "右下角旋转②后")
    assert len(page.evaluate("window.__draftImages()")) == 1, "流程中贴图不应被误删"


def main() -> int:
    with DevServer() as base_url, sync_playwright() as p:
        browser = launch_browser(p)
        try:
            page = browser.new_page(viewport={"width": 1700, "height": 1200})
            errors: list[str] = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            run_flow(page, base_url)
            assert not errors, f"页面运行时报错：{errors}"
            print("PASS 草稿贴图浏览器交互链路（粘贴/选中/缩放/角点选旋转中心/旋转×2）")
            return 0
        finally:
            browser.close()


if __name__ == "__main__":
    sys.exit(main())
