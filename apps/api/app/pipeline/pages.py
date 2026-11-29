"""Turn an uploaded file into page images, and decide where each page's text will come from.

Pure functions: no database, no storage. That keeps them easy to test with real files.
"""

import io
import re
from collections.abc import Iterator
from dataclasses import dataclass, field
from importlib.metadata import version

import pdfplumber
import pypdfium2 as pdfium
from PIL import Image, ImageChops, ImageOps, ImageSequence, UnidentifiedImageError

RENDER_DPI = 300
MIN_TEXT_CHARS = 20  # fewer characters than this on a PDF page: treat the page as a scan
MAX_PAGES = 100
MAX_IMAGE_PIXELS = 60_000_000  # about 7750 x 7750; far above A4 at 300 dpi (8.7 million)

SOURCES = ("text_layer", "text_layer_suspect", "scanned", "image")


class PageError(Exception):
    """A problem with the file itself. The message is safe to show to the user."""


@dataclass
class PageResult:
    page_no: int
    source: str
    text_chars: int
    flags: dict[str, int]
    png: bytes
    width_px: int
    height_px: int
    dpi: int | None
    tool: str = field(default="")


# ---- is the embedded text trustworthy? --------------------------------------

_CID = re.compile(r"\(cid:\d+\)")  # pdfminer's placeholder for a glyph it cannot map to a character


def text_layer_flags(text: str) -> dict[str, int]:
    """Signs that a PDF's embedded text is damaged. Only non-zero counts are returned.

    Measured on 21 synthetic digital PDFs: every document with at least one of these signs had
    a text layer that differed from what is printed, and every document without them matched
    exactly. Indic scripts are where this happens; a damaged layer is not usable as source text.
    """
    counts = {
        "unmapped_glyphs": len(_CID.findall(text)),
        "control_chars": sum(1 for c in text if ord(c) < 32 and c not in "\n\r\t"),
        "replacement_chars": text.count("\ufffd"),
        "private_use_chars": sum(1 for c in text if "\ue000" <= c <= "\uf8ff"),
    }
    return {k: v for k, v in counts.items() if v}


def classify_text(text: str) -> tuple[str, int, dict[str, int]]:
    """Return (source, number of text characters, flags) for one PDF page's embedded text."""
    chars = len(text.strip())
    if chars < MIN_TEXT_CHARS:
        return "scanned", chars, {}
    flags = text_layer_flags(text)
    return ("text_layer_suspect" if flags else "text_layer"), chars, flags


# ---- helpers ----------------------------------------------------------------


def _is_grey(image: Image.Image) -> bool:
    """True if every pixel has equal red, green and blue, so storing it as grey loses nothing."""
    red, green, blue = image.split()
    return (
        ImageChops.difference(red, green).getbbox() is None
        and ImageChops.difference(green, blue).getbbox() is None
    )


def _png(image: Image.Image) -> bytes:
    if image.mode not in ("RGB", "L"):
        image = image.convert("RGB")
    if image.mode == "RGB" and _is_grey(image):
        image = image.convert("L")  # lossless here, and about a third of the size
    buf = io.BytesIO()
    image.save(buf, "PNG", compress_level=6)
    return buf.getvalue()


# ---- PDFs -------------------------------------------------------------------


def split_pdf(data: bytes, dpi: int = RENDER_DPI) -> Iterator[PageResult]:
    """Yield one result per page. Pages are produced one at a time so memory stays small."""
    try:
        document = pdfium.PdfDocument(data)
    except pdfium.PdfiumError as exc:
        text = str(exc).lower()
        if "password" in text:
            raise PageError("The PDF is password-protected. Upload an unlocked copy.") from None
        raise PageError("The PDF could not be read. It may be damaged.") from None

    total = len(document)
    if total == 0:
        raise PageError("The PDF has no pages.")
    if total > MAX_PAGES:
        raise PageError(f"The PDF has {total} pages; the limit is {MAX_PAGES}.")

    tool = f"pdfplumber {version('pdfplumber')} + pypdfium2 {version('pypdfium2')}"
    try:
        plumber = pdfplumber.open(io.BytesIO(data))
    # pdfminer raises many unrelated error types for malformed files, so catch broadly here.
    except Exception:  # noqa: BLE001
        raise PageError("The PDF could not be read. It may be damaged.") from None

    with plumber:
        for index in range(total):
            number = index + 1
            try:
                text = plumber.pages[index].extract_text() or ""
            # A broken text layer must not stop the page: it is simply treated as a scan.
            except Exception:  # noqa: BLE001
                text = ""  # no usable text on this page: it will be treated as a scan
            source, chars, flags = classify_text(text)

            page = document[index]
            width_pt, height_pt = page.get_size()
            scale = dpi / 72
            pixels = (width_pt * scale) * (height_pt * scale)
            effective_dpi = dpi
            if (
                pixels > MAX_IMAGE_PIXELS
            ):  # a huge sheet: render smaller rather than run out of memory
                scale *= (
                    MAX_IMAGE_PIXELS / pixels
                ) ** 0.5 * 0.999  # a little under, as sizes round up
                effective_dpi = int(scale * 72)
            try:
                image = page.render(scale=scale).to_pil()
            except (pdfium.PdfiumError, ValueError, OSError):
                raise PageError(
                    f"Page {number} could not be drawn. The PDF may be damaged."
                ) from None
            yield PageResult(
                number,
                source,
                chars,
                flags,
                _png(image),
                image.width,
                image.height,
                effective_dpi,
                tool,
            )
            page.close()


# ---- image files ------------------------------------------------------------


def split_image(data: bytes) -> Iterator[PageResult]:
    """JPG, PNG and TIFF uploads. A multi-page TIFF yields one page per frame."""
    try:
        image = Image.open(io.BytesIO(data))
        frames = getattr(image, "n_frames", 1)
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError):
        raise PageError("The image could not be read. It may be damaged.") from None
    if frames > MAX_PAGES:
        raise PageError(f"The image has {frames} pages; the limit is {MAX_PAGES}.")

    tool = f"Pillow {version('pillow')}"
    for number, frame in enumerate(ImageSequence.Iterator(image), start=1):
        if frame.width * frame.height > MAX_IMAGE_PIXELS:
            raise PageError(
                f"Page {number} is {frame.width} x {frame.height} pixels, which is larger than the supported "
                f"{MAX_IMAGE_PIXELS // 1_000_000} million pixels."
            )
        try:
            frame.load()
            upright = ImageOps.exif_transpose(frame)  # phone photos are often stored sideways
        except (OSError, SyntaxError, ValueError):
            raise PageError(f"Page {number} of the image could not be decoded.") from None
        dpi_info = frame.info.get("dpi")
        dpi = round(float(dpi_info[0])) if dpi_info and dpi_info[0] else None
        yield PageResult(
            number, "image", 0, {}, _png(upright), upright.width, upright.height, dpi, tool
        )


def split_document(data: bytes, content_type: str | None) -> Iterator[PageResult]:
    """Choose the splitter from the real bytes, not from the stored content type alone."""
    if data.startswith(b"%PDF-"):
        return split_pdf(data)
    if content_type and content_type.startswith("image/"):
        return split_image(data)
    raise PageError("This file type cannot be split into pages.")
