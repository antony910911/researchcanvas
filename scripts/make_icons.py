"""Research Canvas 的 App 圖示，延續 GrabIt／Beamup／Mothership 的像素風：石墨色星空裡，
一架飛碟打出牽引光束，把一頭乳牛吸上去。

用法：python3 scripts/make_icons.py   （需要 Pillow）
輸出 public/ 的 icon-192.png、icon-512.png、icon-maskable-512.png、apple-touch-icon.png、icon.svg。
"""
import math
import random
from PIL import Image, ImageChops, ImageDraw, ImageFilter

S = 1024
OUT = 'public'
W = 20

# 飛碟：G 玻璃罩, Q 罩子高光, T 暗面, S 銀色機身, X 機身高光, Y 燈, E 光束發射口
UFO = [
    '.......GGGGGG.......',
    '......GQQGGGGG......',
    '....TTTTTTTTTTTT....',
    '..SXSSSSSSSSSSSSSS..',
    '.SSSYSSYSSSSYSSYSSS.',
    '..TTTTTTTTTTTTTTTT..',
    '.......EEEEEE.......',
]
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
COW_COL, COW_ROW = 4, 9      # 乳牛在格子裡的位置
BEAM_TOP, BEAM_BOTTOM = 7, 19  # 光束從第幾列到第幾列
ROWS = BEAM_BOTTOM
COL = {
    'G': (125, 211, 252), 'Q': (224, 246, 255), 'T': (120, 126, 148), 'S': (206, 212, 226),
    'X': (255, 255, 255), 'Y': (255, 214, 10), 'E': (190, 255, 150),
    'M': (250, 250, 252), 'K': (34, 36, 44), 'P': (246, 160, 184), 'N': (190, 90, 120),
    'H': (236, 222, 184), 'O': (70, 72, 84), 'I': (20, 20, 26),
}
BEAM = (190, 255, 150)
BG = ((84, 90, 106), (42, 46, 58), (14, 15, 21))
STAR = (255, 236, 160)


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * max(0, min(1, t))) for i in range(3))


def sprite():
    """把飛碟和乳牛放進同一張 20 欄的格子。"""
    grid = [list(r) for r in UFO] + [['.'] * W for _ in range(ROWS - len(UFO))]
    for r, row in enumerate(COW):
        for c, ch in enumerate(row):
            if ch != '.':
                grid[COW_ROW + r][COW_COL + c] = ch
    return [''.join(r) for r in grid]


def beam_rows():
    """光束：每一列的 (起始欄, 結束欄)，往下越來越寬，像素階梯狀。"""
    out = []
    n = BEAM_BOTTOM - BEAM_TOP
    for i in range(n):
        spread = round(i * 5 / (n - 1))
        out.append((BEAM_TOP + i, 7 - spread, 13 + spread))
    return out


def beam_fade(i):
    """光束越往下越淡，最後三列漸漸消失。"""
    n = BEAM_BOTTOM - BEAM_TOP
    return min(1.0, (n - i) / 4)


def layout(scale):
    rows = sprite()
    u = S * 0.78 * scale / len(rows)
    w, h = W * u, len(rows) * u
    ox, oy = (S - w) / 2, (S - h) / 2
    return rows, u, ox, oy


def stars(ox, oy, w, h, u):
    grid = S / 32
    rnd = random.Random(7)
    dots = []
    for _ in range(34):
        x, y = rnd.randrange(0, 32) * grid, rnd.randrange(0, 32) * grid
        if ox < x < ox + w and oy - u < y < oy + h:
            continue
        a = rnd.choice([110, 160, 220])
        dots.append((x, y, grid / 2, (a, a, min(255, a + 20))))
    sparkles = []
    for cx, cy in [(4, 5), (27, 4), (28, 27), (3, 26)]:
        x, y, hh = cx * grid, cy * grid, grid / 2
        for dx, dy in [(0, 0), (-1, 0), (1, 0), (0, -1), (0, 1)]:
            sparkles.append((x + dx * hh, y + dy * hh, hh, STAR))
    return dots + sparkles


# 光束裡往上飄的小光點（格座標）
MOTES = [(5.5, 9.0), (13.5, 8.3), (16.0, 15.0), (3.5, 17.0), (10.5, 17.6)]


def background():
    img = Image.new('RGB', (S, S))
    px = img.load()
    cx, cy = S * 0.5, S * 0.3
    for y in range(S):
        for x in range(S):
            t = min(1, math.hypot(x - cx, y - cy) / (S * 0.85))
            px[x, y] = lerp(BG[0], BG[1], t / 0.5) if t < 0.5 else lerp(BG[1], BG[2], (t - 0.5) / 0.5)
    return img


def cells(draw, rows, ox, oy, u, fill=None, only=None):
    for r, row in enumerate(rows):
        for c, ch in enumerate(row):
            if ch != '.' and (only is None or ch in only):
                x, y = ox + c * u, oy + r * u
                draw.rectangle([round(x), round(y), round(x + u) - 1, round(y + u) - 1], fill=fill or COL[ch])


def render(scale=1.0):
    rows, u, ox, oy = layout(scale)
    img = background()
    d = ImageDraw.Draw(img)
    for x, y, s, c in stars(ox, oy, W * u, len(rows) * u, u):
        d.rectangle([x, y, x + s - 1, y + s - 1], fill=c)

    # 整體微光、燈與光束的光暈
    glow = Image.new('RGB', (S, S), (0, 0, 0))
    cells(ImageDraw.Draw(glow), rows, ox, oy, u, fill=(110, 110, 140))
    img = ImageChops.screen(img, glow.filter(ImageFilter.GaussianBlur(60 * scale)))
    lights = Image.new('RGB', (S, S), (0, 0, 0))
    ld = ImageDraw.Draw(lights)
    cells(ld, rows, ox, oy, u, fill=(255, 170, 40), only='Y')
    for r, c0, c1 in beam_rows():
        ld.rectangle([ox + c0 * u, oy + r * u, ox + c1 * u, oy + (r + 1) * u], fill=(70, 120, 50))
    img = ImageChops.screen(img, lights.filter(ImageFilter.GaussianBlur(34 * scale)))

    # 半透明光束：外層淡、中間亮一點
    beam = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    bd = ImageDraw.Draw(beam)
    for i, (r, c0, c1) in enumerate(beam_rows()):
        y0, y1 = round(oy + r * u), round(oy + (r + 1) * u) - 1
        fade = beam_fade(i)
        bd.rectangle([round(ox + c0 * u), y0, round(ox + c1 * u) - 1, y1], fill=BEAM + (round(70 * fade),))
        bd.rectangle([round(ox + (c0 + 1) * u), y0, round(ox + (c1 - 1) * u) - 1, y1], fill=BEAM + (round(40 * fade),))
    img = Image.alpha_composite(img.convert('RGBA'), beam).convert('RGB')

    shadow = Image.new('L', (S, S), 0)
    cells(ImageDraw.Draw(shadow), rows, ox + u * 0.35, oy + u * 0.45, u, fill=150)
    img = Image.composite(Image.new('RGB', (S, S), (8, 8, 14)), img, shadow)
    d = ImageDraw.Draw(img)
    cells(d, rows, ox, oy, u)
    for mx, my in MOTES:
        d.rectangle([round(ox + mx * u), round(oy + my * u), round(ox + (mx + 0.5) * u), round(oy + (my + 0.5) * u)], fill=(230, 255, 210))
    return img


def svg():
    """給瀏覽器分頁用的向量版：同一組像素格。"""
    rows, u, ox, oy = layout(1.0)
    k = 512 / S
    hexc = lambda c: '#%02x%02x%02x' % c
    out = []

    def rect(x, y, w, h, c, op=None):
        o = f' fill-opacity="{op}"' if op is not None else ''
        out.append(f'<rect x="{x * k:.1f}" y="{y * k:.1f}" width="{w * k:.1f}" height="{h * k:.1f}" fill="{hexc(c)}"{o}/>')

    for x, y, s, c in stars(ox, oy, W * u, len(rows) * u, u):
        rect(x, y, s, s, c)
    out.append('<g filter="url(#glow)" opacity="0.5">')
    for r, c0, c1 in beam_rows():
        rect(ox + c0 * u, oy + r * u, (c1 - c0) * u, u + 0.6, BEAM)
    out.append('</g>')
    for i, (r, c0, c1) in enumerate(beam_rows()):
        f = beam_fade(i)
        rect(ox + c0 * u, oy + r * u, (c1 - c0) * u, u + 0.6, BEAM, round(0.27 * f, 3))
        rect(ox + (c0 + 1) * u, oy + r * u, (c1 - c0 - 2) * u, u + 0.6, BEAM, round(0.16 * f, 3))
    for r, row in enumerate(rows):
        for c, ch in enumerate(row):
            if ch != '.':
                rect(ox + c * u, oy + r * u, u + 0.6, u + 0.6, COL[ch])
    for mx, my in MOTES:
        rect(ox + mx * u, oy + my * u, u * 0.5, u * 0.5, (230, 255, 210))
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" shape-rendering="crispEdges">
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
