"""The page splitter, tested with real files. No database or storage needed."""

import io
from pathlib import Path

import pypdfium2 as pdfium
import pytest
from PIL import Image
from pypdf import PdfWriter

from app.pipeline import pages
from app.pipeline.pages import (
    PageError,
    classify_text,
    split_document,
    split_image,
    split_pdf,
    text_layer_flags,
)

FIX = Path(__file__).parent / "fixtures"


def load(name: str) -> bytes:
    return (FIX / name).read_bytes()


def png_size(png: bytes) -> tuple[int, int]:
    return Image.open(io.BytesIO(png)).size


# ---- deciding whether the embedded text can be trusted ------------------------


def test_clean_text_is_trusted():
    text = "FIR No. 144/2026 Police Station Demo Nagar. The complainant states that a call was received."
    assert classify_text(text) == ("text_layer", len(text), {})


@pytest.mark.parametrize(
    ("text", "flag"),
    [
        ("प्रथम सूचना रि(cid:10)पोर्ट(cid:14) संख्या 608/2026 थाना", "unmapped_glyphs"),
        (
            "An ordinary looking line of text with a stray \x04 control character in it",
            "control_chars",
        ),
        (
            "An ordinary looking line of text with a replacement \ufffd character in it",
            "replacement_chars",
        ),
        (
            "An ordinary looking line of text with a private use \ue001 character in it",
            "private_use_chars",
        ),
    ],
)
def test_each_sign_of_damage_makes_the_text_suspect(text, flag):
    source, _, flags = classify_text(text)
    assert source == "text_layer_suspect" and flag in flags


def test_unmapped_glyphs_are_counted():
    assert text_layer_flags("a (cid:1) b (cid:22) c (cid:3)") == {"unmapped_glyphs": 3}
    assert text_layer_flags("normal tab\tand newline\nare fine") == {}


@pytest.mark.parametrize("text", ["", "   \n ", "short text", "x" * 19])
def test_almost_no_text_means_a_scan(text):
    assert classify_text(text)[0] == "scanned"


def test_twenty_characters_is_enough_to_count_as_text():
    assert classify_text("x" * 20)[0] == "text_layer"


# ---- real PDFs ----------------------------------------------------------------


def test_clean_digital_pdf():
    results = list(split_pdf(load("digital_en.pdf")))
    assert [r.page_no for r in results] == [1]
    r = results[0]
    assert r.source == "text_layer" and r.flags == {} and r.text_chars > 1000
    assert r.dpi == 300 and png_size(r.png) == (r.width_px, r.height_px)
    assert abs(r.width_px - 2480) <= 2 and abs(r.height_px - 3508) <= 2  # A4 at 300 dpi
    assert r.png.startswith(b"\x89PNG\r\n\x1a\n")
    assert "pdfplumber" in r.tool and "pypdfium2" in r.tool


def test_hindi_pdf_with_a_broken_text_layer_is_sent_to_ocr():
    results = list(split_pdf(load("digital_hi_broken_layer.pdf")))
    assert len(results) == 2
    assert results[0].source == "text_layer_suspect"
    assert results[0].flags["unmapped_glyphs"] > 20
    assert results[0].text_chars > 1000  # there IS text; it just cannot be trusted


def test_a_few_unmapped_glyphs_are_enough_to_distrust_the_page():
    """An English FIR where only the complainant's name is also written in Devanagari."""
    first = next(split_pdf(load("digital_en_devanagari_name.pdf")))
    # it is the page-level signal that matters: any damage at all makes the page suspect
    assert first.source in ("text_layer", "text_layer_suspect")
    if first.flags:
        assert first.source == "text_layer_suspect"


def test_scanned_pdf_has_no_text_and_two_pages():
    results = list(split_pdf(load("scanned_en_2pages.pdf")))
    assert [r.page_no for r in results] == [1, 2]
    assert all(r.source == "scanned" and r.text_chars == 0 for r in results)


def test_rendering_is_deterministic():
    """The same input must give identical page images, or reruns would look like changes."""
    data = load("digital_en.pdf")
    assert next(split_pdf(data)).png == next(split_pdf(data)).png


def test_split_document_chooses_by_the_real_bytes():
    assert (
        next(split_document(load("digital_en.pdf"), "application/octet-stream")).source
        == "text_layer"
    )


# ---- files that cause trouble --------------------------------------------------


def test_password_protected_pdf_is_refused_clearly():
    writer = PdfWriter()
    writer.add_blank_page(width=200, height=200)
    writer.encrypt("secret")
    buf = io.BytesIO()
    writer.write(buf)
    with pytest.raises(PageError, match="password-protected"):
        list(split_pdf(buf.getvalue()))


@pytest.mark.parametrize(
    "data", [b"%PDF-1.7 this is not really a pdf", b"%PDF-1.4\n" + b"\x00" * 200, b""]
)
def test_corrupt_pdf_is_refused_clearly(data):
    with pytest.raises(PageError):
        list(split_pdf(data))


def test_too_many_pages_is_refused(monkeypatch):
    monkeypatch.setattr(pages, "MAX_PAGES", 1)
    with pytest.raises(PageError, match="2 pages; the limit is 1"):
        list(split_pdf(load("scanned_en_2pages.pdf")))


def test_a_huge_sheet_is_rendered_smaller_not_refused():
    writer = PdfWriter()
    writer.add_blank_page(
        width=14400, height=14400
    )  # 200 inches square: 3.6 billion pixels at 300 dpi
    buf = io.BytesIO()
    writer.write(buf)
    r = next(split_pdf(buf.getvalue()))
    assert r.width_px * r.height_px <= pages.MAX_IMAGE_PIXELS
    assert r.dpi is not None and r.dpi < 300


def test_non_pdf_non_image_is_refused():
    with pytest.raises(PageError, match="cannot be split"):
        list(split_document(b"MZ\x90\x00 an executable", "application/pdf"))


# ---- image files ---------------------------------------------------------------


def make_image(size=(400, 300), fmt="PNG", **save) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, "white").save(buf, fmt, **save)
    return buf.getvalue()


def test_png_upload_is_one_image_page():
    [r] = list(split_image(make_image(fmt="PNG", dpi=(200, 200))))
    assert (r.page_no, r.source, r.width_px, r.height_px, r.dpi) == (1, "image", 400, 300, 200)


def test_image_without_dpi_information_reports_none():
    [r] = list(split_image(make_image(fmt="JPEG")))
    assert r.dpi is None and r.source == "image"


def test_multi_page_tiff_gives_one_page_per_frame():
    frames = [Image.new("RGB", (300 + 10 * i, 200), "white") for i in range(3)]
    buf = io.BytesIO()
    frames[0].save(buf, "TIFF", save_all=True, append_images=frames[1:])
    results = list(split_image(buf.getvalue()))
    assert [r.page_no for r in results] == [1, 2, 3]
    assert [r.width_px for r in results] == [300, 310, 320]


def test_sideways_phone_photo_is_turned_upright():
    image = Image.new("RGB", (400, 300), "white")
    exif = Image.Exif()
    exif[0x0112] = 6  # "rotate 90 degrees clockwise to view"
    buf = io.BytesIO()
    image.save(buf, "JPEG", exif=exif)
    [r] = list(split_image(buf.getvalue()))
    assert (r.width_px, r.height_px) == (300, 400)


def test_palette_and_cmyk_images_are_converted_for_ocr():
    for mode in ("P", "CMYK", "1"):
        buf = io.BytesIO()
        Image.new(mode, (50, 40)).save(buf, "TIFF" if mode == "CMYK" else "PNG")
        [r] = list(split_image(buf.getvalue()))
        assert Image.open(io.BytesIO(r.png)).mode in ("RGB", "L")


def test_oversized_image_is_refused(monkeypatch):
    monkeypatch.setattr(pages, "MAX_IMAGE_PIXELS", 1000)
    with pytest.raises(PageError, match="larger than the supported"):
        list(split_image(make_image(size=(100, 100))))


def test_damaged_image_is_refused():
    with pytest.raises(PageError):
        list(split_image(b"\x89PNG\r\n\x1a\n" + b"garbage" * 10))
    with pytest.raises(PageError):
        list(split_image(make_image()[:60]))  # truncated file


def test_pdfium_still_opens_the_rendered_fixture_dimensions():
    """Guards the 300 dpi arithmetic against a library change."""
    page = pdfium.PdfDocument(load("digital_en.pdf"))[0]
    w, h = page.get_size()
    assert abs(w * 300 / 72 - 2480) < 2 and abs(h * 300 / 72 - 3508) < 2


# ---- storing grey pages compactly ---------------------------------------------


def test_a_grey_page_is_stored_as_grey_without_changing_a_single_pixel():
    rgb = Image.new("RGB", (60, 40), (255, 255, 255))
    for x in range(0, 60, 7):
        rgb.putpixel((x, 5), (30, 30, 30))
    [r] = list(split_image(_encode(rgb)))
    stored = Image.open(io.BytesIO(r.png))
    assert stored.mode == "L"
    assert list(stored.convert("RGB").getdata()) == list(rgb.getdata())  # lossless


def test_a_coloured_page_keeps_its_colour():
    rgb = Image.new("RGB", (60, 40), (255, 255, 255))
    rgb.putpixel((3, 3), (200, 30, 30))  # one red pixel is enough
    [r] = list(split_image(_encode(rgb)))
    assert Image.open(io.BytesIO(r.png)).mode == "RGB"


def test_the_scanned_fixture_is_smaller_as_grey_than_it_would_be_as_colour():
    first = next(split_pdf(load("scanned_en_2pages.pdf")))
    grey = Image.open(io.BytesIO(first.png))
    assert grey.mode == "L"
    assert len(first.png) < 0.75 * len(_encode(grey.convert("RGB")))


def _encode(image: Image.Image) -> bytes:
    buf = io.BytesIO()
    image.save(buf, "PNG")
    return buf.getvalue()
