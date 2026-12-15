"""Regenerate Macorant icon derivatives from app/build/icon-1024.png."""

from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
BUILD = ROOT / "app" / "build"
MASTER = BUILD / "icon-1024.png"
WINDOWS_SIZES = [(edge, edge) for edge in (16, 24, 32, 48, 64, 128, 256)]


def main():
    with Image.open(MASTER) as source:
        if source.size != (1024, 1024):
            raise ValueError(f"{MASTER} must be a 1024×1024 image")
        icon = source.convert("RGBA")

    icon.save(BUILD / "icon.ico", sizes=WINDOWS_SIZES)
    for edge, destination in [
        (256, BUILD / "icon.png"),
        (192, ROOT / "base" / "icon-aim-192.png"),
        (512, ROOT / "base" / "icon-aim-512.png"),
        (192, ROOT / "docs" / "images" / "macorant.png"),
    ]:
        icon.resize((edge, edge), Image.Resampling.LANCZOS).save(destination)


if __name__ == "__main__":
    main()
