"""Research Canvas 的 App 圖示，延續 GrabIt／Beamup／Mothership 的像素風：石墨色星空裡，
一道光從畫面上方打下來，一頭乳牛斜斜地被吸上去。

用法：python3 scripts/make_icons.py   （需要 Pillow）
輸出 public/ 的 icon-192.png、icon-512.png、icon-maskable-512.png、apple-touch-icon.png、icon.svg。
"""
import math
import random
from PIL import Image, ImageChops, ImageDraw, ImageFilter

S = 1024
OUT = 'public'
GRID = 26          # 整張圖切成幾格（決定像素大小）
TILT = 22          # 乳牛逆時針轉幾度（頭朝上）

# 乳牛（面向右）：M 白毛, K 黑斑, P 粉紅, N 鼻孔, H 角, O 蹄, I 眼睛
COW = [
    '........H..H',
    'K.......KMMK',
    'KMMMKKMMMMIM',
    '.MKKMMMMMMPP',
    '.MMMMMKKMPNP',
    '.MMMMMMMM...',
    '.M.MPPM.M...',
    '.O.O..O.O...',
]
COL = {
    'M': (250, 250, 252), 'K': (34, 36, 44), 'P': (246, 160, 184), 'N': (190, 90, 120),
    'H': (236, 222, 184), 'O': (70, 72, 84), 'I': (20, 20, 26),
}
BEAM = (190, 255, 150)
MOTE = (230, 255, 210)
BG = ((84, 90, 106), (42, 46, 58), (14, 15, 21))
STAR = (255, 236, 160)
# 光束裡往上飄的小光點（格座標）
MOTES = [(10.0, 4.0), (15.5, 6.0), (8.5, 19.0), (17.0, 17.5), (12.5, 22.0), (13.0, 2.0)]


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * max(0, min(1, t))) for i in range(3))


def geom(scale):
    """回傳格子大小 u，以及乳牛左上角的位置（乳牛放在畫面正中央、稍微偏上）。"""
    u = S / GRID * scale
    cw, ch = len(COW[0]) * u, len(COW) * u
    return u, (S - cw) / 2, (S - ch) / 2 - u * 0.3


def beam_rows(u):
    """光束：從畫面頂端打下來，往下越來越寬，像素階梯狀。回傳 (y, 列高, 左, 右, 透明度係數)。"""
    n = math.ceil(S / u)
    mid = S / 2
    out = []
    for i in range(n):
        half = (2.5 + i * 0.22) * u
        half = round(half / (u / 2)) * (u / 2)  # 半格一階
        fade = min(1.0, (n - i) / 5)
        out.append((i * u, u, mid - half, mid + half, fade))
    return out


def stars(u):
    grid = S / 32
    rnd = random.Random(7)
    dots = []
    for _ in range(40):
        x, y = rnd.randrange(0, 32) * grid, rnd.randrange(0, 32) * grid
        if abs(x + grid / 4 - S / 2) < (2.5 + y / u * 0.22 + 1) * u:
            continue  # 光束裡不放星星
        a = rnd.choice([110, 160, 220])
        dots.append((x, y, grid / 2, (a, a, min(255, a + 20))))
    sparkles = []
    for cx, cy in [(4, 6), (27, 5), (28, 26), (3, 25)]:
        x, y, hh = cx * grid, cy * grid, grid / 2
        for dx, dy in [(0, 0), (-1, 0), (1, 0), (0, -1), (0, 1)]:
            sparkles.append((x + dx * hh, y + dy * hh, hh, STAR))
    return dots + sparkles


def background():
    img = Image.new('RGB', (S, S))
    px = img.load()
    cx, cy = S * 0.5, S * 0.3
    for y in range(S):
        for x in range(S):
            t = min(1, math.hypot(x - cx, y - cy) / (S * 0.85))
            px[x, y] = lerp(BG[0], BG[1], t / 0.5) if t < 0.5 else lerp(BG[1], BG[2], (t - 0.5) / 0.5)
    return img


def cow_layer(u, ox, oy, fill=None):
    """把乳牛畫在透明圖層上，再整個轉斜。fill 給定時畫成單色（陰影、光暈用）。"""
    layer = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    for r, row in enumerate(COW):
        for c, ch in enumerate(row):
            if ch != '.':
                x, y = ox + c * u, oy + r * u
                d.rectangle([round(x), round(y), round(x + u) - 1, round(y + u) - 1], fill=fill or COL[ch] + (255,))
    center = (ox + len(COW[0]) * u / 2, oy + len(COW) * u / 2)
    return layer.rotate(TILT, resample=Image.BICUBIC, center=center)


def render(scale=1.0):
    u, ox, oy = geom(scale)
    img = background()
    d = ImageDraw.Draw(img)
    for x, y, s, c in stars(u):
        d.rectangle([x, y, x + s - 1, y + s - 1], fill=c)

    # 光束的光暈、頂端的光源，以及乳牛身上的微光
    lights = Image.new('RGB', (S, S), (0, 0, 0))
    ld = ImageDraw.Draw(lights)
    for y, h, x0, x1, f in beam_rows(u):
        ld.rectangle([x0, y, x1, y + h], fill=tuple(round(v * f) for v in (70, 120, 50)))
    ld.ellipse([S / 2 - 5 * u, -4 * u, S / 2 + 5 * u, 2 * u], fill=(160, 220, 120))
    img = ImageChops.screen(img, lights.filter(ImageFilter.GaussianBlur(40 * scale)))
    glow = cow_layer(u, ox, oy, fill=(110, 130, 110, 255))
    img = ImageChops.screen(img, Image.composite(glow.convert('RGB'), Image.new('RGB', (S, S)), glow.split()[3]).filter(ImageFilter.GaussianBlur(50 * scale)))

    # 半透明光束：外層淡、中間亮一點
    beam = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    bd = ImageDraw.Draw(beam)
    for y, h, x0, x1, f in beam_rows(u):
        bd.rectangle([round(x0), round(y), round(x1) - 1, round(y + h) - 1], fill=BEAM + (round(70 * f),))
        bd.rectangle([round(x0 + u), round(y), round(x1 - u) - 1, round(y + h) - 1], fill=BEAM + (round(40 * f),))
    img = Image.alpha_composite(img.convert('RGBA'), beam)

    shadow = cow_layer(u, ox + u * 0.35, oy + u * 0.45, fill=(8, 8, 14, 150))
    img = Image.alpha_composite(img, shadow)
    img = Image.alpha_composite(img, cow_layer(u, ox, oy)).convert('RGB')
    d = ImageDraw.Draw(img)
    for mx, my in MOTES:
        x, y = mx * u + (S - GRID * u) / 2, my * u
        d.rectangle([round(x), round(y), round(x + u * 0.5), round(y + u * 0.5)], fill=MOTE)
    return img


def svg():
    """給瀏覽器分頁用的向量版：同一組像素格，乳牛用 rotate 轉斜。"""
    u, ox, oy = geom(1.0)
    k = 512 / S
    hexc = lambda c: '#%02x%02x%02x' % c
    out = []

    def rect(x, y, w, h, c, op=None):
        o = f' fill-opacity="{op}"' if op is not None else ''
        out.append(f'<rect x="{x * k:.1f}" y="{y * k:.1f}" width="{w * k:.1f}" height="{h * k:.1f}" fill="{hexc(c)}"{o}/>')

    for x, y, s, c in stars(u):
        rect(x, y, s, s, c)
    out.append('<g filter="url(#glow)" opacity="0.45">')
    for y, h, x0, x1, f in beam_rows(u):
        rect(x0, y, x1 - x0, h + 0.6, BEAM, round(f, 3))
    out.append('</g>')
    for y, h, x0, x1, f in beam_rows(u):
        rect(x0, y, x1 - x0, h + 0.6, BEAM, round(0.27 * f, 3))
        rect(x0 + u, y, x1 - x0 - 2 * u, h + 0.6, BEAM, round(0.16 * f, 3))
    cx, cy = (ox + len(COW[0]) * u / 2) * k, (oy + len(COW) * u / 2) * k
    out.append(f'<g transform="rotate({-TILT} {cx:.1f} {cy:.1f})">')
    for r, row in enumerate(COW):
        for c, ch in enumerate(row):
            if ch != '.':
                rect(ox + c * u + u * 0.35, oy + r * u + u * 0.45, u, u, (8, 8, 14), 0.55)
    for r, row in enumerate(COW):
        for c, ch in enumerate(row):
            if ch != '.':
                rect(ox + c * u, oy + r * u, u + 2, u + 2, COL[ch])
    out.append('</g>')
    for mx, my in MOTES:
        rect(mx * u, my * u, u * 0.5, u * 0.5, MOTE)
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
<defs><radialGradient id="bg" cx="0.5" cy="0.3" r="0.85"><stop offset="0" stop-color="{hexc(BG[0])}"/><stop offset="0.5" stop-color="{hexc(BG[1])}"/><stop offset="1" stop-color="{hexc(BG[2])}"/></radialGradient>
<clipPath id="round"><rect width="512" height="512" rx="112"/></clipPath>
<filter id="glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="14"/></filter></defs>
<rect width="512" height="512" rx="112" fill="url(#bg)"/>
<g clip-path="url(#round)">
{chr(10).join(out)}
</g>
</svg>
'''


if __name__ == '__main__':
    full = render(1.0)
    for size, name in [(180, 'apple-touch-icon.png'), (192, 'icon-192.png'), (512, 'icon-512.png')]:
        full.resize((size, size), Image.LANCZOS).save(f'{OUT}/{name}', optimize=True)
    render(0.8).resize((512, 512), Image.LANCZOS).save(f'{OUT}/icon-maskable-512.png', optimize=True)
    with open(f'{OUT}/icon.svg', 'w') as f:
        f.write(svg())
    print('ok')
