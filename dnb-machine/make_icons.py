#!/usr/bin/env python3
"""Generate NEON BREAKS icons without third-party libraries.

Usage: python3 make_icons.py
"""

from __future__ import annotations

import math
import struct
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent
BG = (0x06, 0x03, 0x0D)
CYAN = (0x4E, 0xF0, 0xFF)
MAGENTA = (0xFF, 0x2E, 0xC4)
LIME = (0xC6, 0xFF, 0x4E)
VIOLET = (0xB7, 0x8B, 0xFF)
PAD_OFF = (0x22, 0x18, 0x38)


class Canvas:
    def __init__(self, size: int):
        self.size = size
        self.pixels = bytearray(size * size * 4)

    def blend(self, x: int, y: int, color: tuple[int, int, int], alpha: float = 1.0):
        if alpha <= 0 or x < 0 or y < 0 or x >= self.size or y >= self.size:
            return
        alpha = min(1.0, alpha)
        i = (y * self.size + x) * 4
        for channel in range(3):
            old = self.pixels[i + channel]
            self.pixels[i + channel] = int(old + (color[channel] - old) * alpha)
        self.pixels[i + 3] = 255

    def rounded_rect(self, x: float, y: float, width: float, height: float, radius: float,
                     color: tuple[int, int, int], alpha: float = 1.0, edge=None, edge_width: float = 0):
        x0, y0 = max(0, int(x)), max(0, int(y))
        x1, y1 = min(self.size, int(math.ceil(x + width))), min(self.size, int(math.ceil(y + height)))
        for py in range(y0, y1):
            for px in range(x0, x1):
                near_x = min(max(px + 0.5, x + radius), x + width - radius)
                near_y = min(max(py + 0.5, y + radius), y + height - radius)
                dx, dy = px + 0.5 - near_x, py + 0.5 - near_y
                if dx * dx + dy * dy > radius * radius:
                    continue
                if edge and edge_width > 0 and (
                    px < x + edge_width or px >= x + width - edge_width or
                    py < y + edge_width or py >= y + height - edge_width
                ):
                    self.blend(px, py, edge, alpha)
                else:
                    self.blend(px, py, color, alpha)

    def circle(self, cx: float, cy: float, radius: float, color, alpha: float = 1.0):
        r = int(math.ceil(radius))
        for y in range(max(0, int(cy) - r), min(self.size, int(cy) + r + 1)):
            for x in range(max(0, int(cx) - r), min(self.size, int(cx) + r + 1)):
                if (x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 <= radius * radius:
                    self.blend(x, y, color, alpha)

    def glow_rect(self, x, y, width, height, radius, color, strength=0.8, spread=26):
        for layer in range(int(spread), 0, -1):
            grow = layer
            alpha = strength * (1 - layer / spread) ** 2 * 0.16
            self.rounded_rect(x - grow, y - grow, width + grow * 2, height + grow * 2,
                              radius + grow * 0.6, color, alpha)

    def glow_blob(self, cx, cy, radius, color, strength=0.55):
        for y in range(max(0, int(cy - radius)), min(self.size, int(cy + radius))):
            for x in range(max(0, int(cx - radius)), min(self.size, int(cx + radius))):
                distance = math.hypot(x + 0.5 - cx, y + 0.5 - cy) / radius
                if distance >= 1:
                    continue
                self.blend(x, y, color, strength * (1 - distance) ** 2.2)

    def png(self, path: Path):
        raw = bytearray()
        stride = self.size * 4
        for y in range(self.size):
            raw.append(0)  # PNG filter: None
            raw.extend(self.pixels[y * stride:(y + 1) * stride])

        def chunk(kind: bytes, data: bytes) -> bytes:
            return (struct.pack(">I", len(data)) + kind + data +
                    struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF))

        header = struct.pack(">IIBBBBB", self.size, self.size, 8, 6, 0, 0, 0)
        data = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) +
                chunk(b"IDAT", zlib.compress(bytes(raw), 9)) + chunk(b"IEND", b""))
        path.write_bytes(data)


def make_icon(size: int, maskable: bool = False) -> Canvas:
    s = size
    c = Canvas(s)
    c.rounded_rect(0, 0, s, s, 0 if maskable else s * 0.22, BG)

    inset = s * (0.16 if maskable else 0.055)
    c.glow_blob(s * 0.18, s * 0.14, s * 0.62, MAGENTA, 0.42)
    c.glow_blob(s * 0.92, s * 0.88, s * 0.6, CYAN, 0.32)
    c.glow_blob(s * 0.5, s * 1.0, s * 0.5, VIOLET, 0.24)

    panel = s * (0.5 if maskable else 0.47)
    px, py = (s - panel) / 2, (s - panel) / 2 * 0.96
    c.rounded_rect(px, py, panel, panel, s * 0.12, (13, 8, 26), 0.92, edge=(72, 52, 108), edge_width=max(1, s * 0.006))

    cell = panel * 0.165
    gap = panel * 0.065
    cols, rows = 4, 3
    grid_w = cols * cell + (cols - 1) * gap
    grid_h = rows * cell + (rows - 1) * gap
    start_x = (s - grid_w) / 2
    start_y = py + panel * 0.1

    pattern = [
        (MAGENTA, 2), (None, 0), (CYAN, 2), (None, 0),
        (None, 0), (LIME, 2), (None, 0), (None, 0),
        (CYAN, 2), (None, 0), (VIOLET, 2), (None, 0),
    ]
    for index, (color, level) in enumerate(pattern):
        row, col = divmod(index, cols)
        x = start_x + col * (cell + gap)
        y = start_y + row * (cell + gap)
        if color:
            c.glow_rect(x, y, cell, cell, cell * 0.24, color,
                        strength=0.85 if level == 2 else 0.35,
                        spread=max(4, int(cell * 0.7)))
            c.rounded_rect(x, y, cell, cell, cell * 0.24, color)
            if level == 2:
                c.rounded_rect(x + cell * 0.3, y + cell * 0.3, cell * 0.4, cell * 0.4,
                               cell * 0.12, tuple(int(channel * 0.3) for channel in color))
        else:
            c.rounded_rect(x, y, cell, cell, cell * 0.24, PAD_OFF, 0.9,
                           edge=(52, 40, 78), edge_width=max(1, s * 0.004))

    # Mini spectrum under the pads.
    meter_y = py + panel * 0.93
    heights = (0.028, 0.055, 0.04, 0.072, 0.046, 0.026)
    colors = (CYAN, LIME, MAGENTA, VIOLET, CYAN, LIME)
    bar_w = panel * 0.055
    meter_w = len(heights) * bar_w * 1.55
    meter_x = (s - meter_w) / 2
    for index, height in enumerate(heights):
        h = panel * height
        c.glow_rect(meter_x + index * bar_w * 1.55, meter_y - h, bar_w, h, bar_w / 2, colors[index], 0.5, 6)
        c.rounded_rect(meter_x + index * bar_w * 1.55, meter_y - h, bar_w, h, bar_w / 2, colors[index])

    led_x, led_y = s * 0.8, s * 0.185
    c.glow_blob(led_x, led_y, s * 0.06, LIME, 0.55)
    c.rounded_rect(led_x - s * 0.026, led_y - s * 0.026, s * 0.052, s * 0.052, s * 0.026,
                   (10, 6, 20), 0.9, edge=LIME, edge_width=max(1, s * 0.007))
    return c


def main():
    (ROOT / "icons").mkdir(parents=True, exist_ok=True)
    for size in (192, 512):
        make_icon(size).png(ROOT / "icons" / f"icon-{size}.png")
        make_icon(size, maskable=True).png(ROOT / "icons" / f"icon-{size}-maskable.png")
    make_icon(180).png(ROOT / "apple-touch-icon.png")
    print("NEON BREAKS icons generated in", ROOT)


if __name__ == "__main__":
    main()
