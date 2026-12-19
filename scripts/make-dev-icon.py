"""Dev-иконки приложения Aso: тот же знак-диафрагма + строчная «d» в центре.

Запуск: python3 scripts/make-dev-icon.py
Пишет:
  assets/icon-dev.png
  assets/adaptive-icon-dev.png
  assets/android-icon-monochrome-dev.png

Боевые (production) иконки не трогает — у них знак без буквы.
"""

from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets"
FONT = ASSETS / "fonts" / "MiSansLatin-Demibold.otf"
SIZE = 1024
LETTER = "d"
FONT_SIZE = 320
INK = (237, 237, 239)  # цвет знака в icon.png / adaptive-icon.png
INK_RGBA = (*INK, 255)
WHITE = (255, 255, 255)
WHITE_RGBA = (*WHITE, 255)


def draw_centered_letter(im: Image.Image, color: tuple[int, ...]) -> None:
    font = ImageFont.truetype(str(FONT), FONT_SIZE)
    bbox = font.getbbox(LETTER)
    x = round(SIZE / 2 - (bbox[0] + bbox[2]) / 2)
    y = round(SIZE / 2 - (bbox[1] + bbox[3]) / 2)
    ImageDraw.Draw(im).text((x, y), LETTER, font=font, fill=color)


def make(src: str, dst: str, *, rgb: bool = False, color: tuple[int, ...] = INK_RGBA) -> None:
    im = Image.open(ASSETS / src)
    if rgb:
        im = im.convert("RGB")
        draw_centered_letter(im, INK)
    else:
        im = im.convert("RGBA")
        # рисуем на отдельном слое и накладываем, чтобы цвет буквы не зависел
        # от прозрачности исходника
        layer = Image.new("RGBA", im.size, (0, 0, 0, 0))
        draw_centered_letter(layer, color)
        im = Image.alpha_composite(im, layer)
    im.save(ASSETS / dst, "PNG")
    print(f"OK: {dst}")


def main() -> None:
    make("icon.png", "icon-dev.png", rgb=True)
    make("adaptive-icon.png", "adaptive-icon-dev.png", color=INK_RGBA)
    make("android-icon-monochrome.png", "android-icon-monochrome-dev.png", color=WHITE_RGBA)


if __name__ == "__main__":
    main()
