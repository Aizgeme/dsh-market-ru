"""Render dsh-market-ru's icon: a dark tile with a mint bag and the letters RU."""
from PIL import Image, ImageDraw, ImageFont
import os

SIZE = 512
BACKGROUND = (15, 23, 42, 255)
MINT = (52, 211, 153, 255)
WHITE = (248, 250, 252, 255)
MUTED = (100, 116, 139, 255)

image = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
draw = ImageDraw.Draw(image)
draw.rounded_rectangle([0, 0, SIZE - 1, SIZE - 1], radius=int(SIZE * 0.22), fill=BACKGROUND)

# Bag body.
left, right = SIZE * 0.28, SIZE * 0.72
top, bottom = SIZE * 0.40, SIZE * 0.80
draw.rounded_rectangle([left, top, right, bottom], radius=int(SIZE * 0.05), outline=MINT, width=int(SIZE * 0.035))

# Handle.
handle_box = [SIZE * 0.38, SIZE * 0.26, SIZE * 0.62, SIZE * 0.50]
draw.arc(handle_box, start=180, end=360, fill=MINT, width=int(SIZE * 0.035))

# Tag.
draw.rounded_rectangle(
    [SIZE * 0.66, SIZE * 0.20, SIZE * 0.80, SIZE * 0.30],
    radius=int(SIZE * 0.02),
    fill=MINT,
)
draw.line([SIZE * 0.66, SIZE * 0.25, SIZE * 0.62, SIZE * 0.32], fill=MUTED, width=int(SIZE * 0.012))

font_path = None
for candidate in (
    r"C:\Windows\Fonts\arialbd.ttf",
    r"C:\Windows\Fonts\segoeuib.ttf",
    r"C:\Windows\Fonts\calibrib.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
):
    if os.path.exists(candidate):
        font_path = candidate
        break
if font_path is None:
    raise SystemExit("no bold font found")

font = ImageFont.truetype(font_path, int(SIZE * 0.22))
text = "RU"
box = draw.textbbox((0, 0), text, font=font)
text_w, text_h = box[2] - box[0], box[3] - box[1]
draw.text(
    ((left + right) / 2 - text_w / 2 - box[0], (top + bottom) / 2 - text_h / 2 - box[1]),
    text,
    font=font,
    fill=WHITE,
)

out_dir = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "assets")
os.makedirs(out_dir, exist_ok=True)
image.save(os.path.join(out_dir, "icon-512.png"))
image.resize((180, 180), Image.LANCZOS).save(os.path.join(out_dir, "icon-180.png"))
print("wrote", out_dir)
