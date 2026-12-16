"""
Builds every app icon from the logo exported from Pencil (the "Mark" frame R1NJ6f in pencil-new.pen,
exported at scale 40 to resources/brand/logo-source.png). Re-run after a new export:

    python3 apps/desktop/scripts/brand-icons.py

Writes resources/icons/<size>x<size>.png (Linux icon theme sizes), resources/icon.png (512, window and
packaging), resources/icon.ico (Windows) and src/renderer/public/favicon.png.
"""
from pathlib import Path
from PIL import Image

here = Path(__file__).resolve().parent.parent
src = Image.open(here / "resources/brand/logo-source.png").convert("RGBA")
out = here / "resources/icons"
out.mkdir(parents=True, exist_ok=True)
for size in (16, 24, 32, 48, 64, 128, 256, 512, 1024):
    src.resize((size, size), Image.LANCZOS).save(out / f"{size}x{size}.png", optimize=True)
src.resize((512, 512), Image.LANCZOS).save(here / "resources/icon.png", optimize=True)
src.resize((256, 256), Image.LANCZOS).save(
    here / "resources/icon.ico", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
)
src.resize((64, 64), Image.LANCZOS).save(here / "src/renderer/public/favicon.png", optimize=True)
print("icons written to", out)
