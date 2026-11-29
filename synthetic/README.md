# Synthetic FIR generator (Step 1.5)

Creates fictional FIR documents **and the exact ground truth behind them**, so every stage of the
pipeline can be scored automatically. Everything produced is fictional and says so on every page.

```bash
pip install -r synthetic/requirements.txt
python -m synthetic generate --out synthetic/output/v1 --seed 42     # about 25 s for 20 cases
python -m synthetic validate synthetic/output/v1                     # checks truth and files agree
python -m pytest synthetic/tests                                     # about 40 s
```

`--scale 10` gives 200 cases (about 4 minutes). The same seed always produces byte-identical files.
`synthetic/output/` is git-ignored: regenerate it instead of committing it.

## What you get

| Path | Contents |
|---|---|
| `documents/` | The files to feed the pipeline: digital PDFs, scanned PDFs (image only) and scanned PNGs |
| `scenario.json` | The hidden truth: rings, decoys, true links, non-links, planted faults |
| `truth/FIR-xxx.truth.json` | Per case: facts, **every mention exactly as written** (with page), printed text |
| `manifest.json` | File list with SHA-256 hashes |

## The default scenario (20 cases)

* **3 rings (8 cases).** RING-A is a *chain*: A and B share a UPI, B and C share a phone, so A and C
  are the same ring with no shared identifier (`implied_links`). RING-B shares a UPI. RING-C shares a
  UPI and a phishing domain, and one of its documents carries a typo in the UPI.
* **6 decoys** that must not be linked: two near-miss UPIs (one digit off), two with the same
  method, city and the very common bank, one with the same caller alias, one with a similar story.
* **6 unrelated cases**, one of which has the same complainant *name* as a ring case (different person).
* **6 planted contradictions** (`time_conflict`, `amount_mismatch`, `date_conflict`) and **4 planted
  gaps** (`missing_transaction_record`, `missing_incident_time`, `missing_accused_identifier`).
  A case carries at most one, so a detection can be attributed. The other 10 are **clean**, so you can
  measure false positives.
* Hindi, English and Hinglish (6 / 7 / 7 cases); every ring mixes Hindi and English.

## How to score a pipeline with it

| Component | Compare against |
|---|---|
| Entity extraction | `mentions` (type, `canonical`, `as_written`, `page`) |
| Entity resolution / normalisation | `canonical` vs `as_written` (phone formats, name spellings, `corruption`) |
| Link discovery | `links` (direct), `implied_links` (transitive), `non_links` (must NOT be linked) |
| Contradictions / gaps | `injected_contradictions`, `injected_gaps`; everything else is clean |
| OCR | `text_rendered` (the text actually printed) |
| Text-layer fallback | `text_layer.reliable` for digital PDFs |

Times: two statements are compatible if within `time_tolerance_minutes` (30). A narrative time
rounded to the hour ("around 8 PM") is a *precision difference*, not a contradiction.

## Choices you should know about

* **Phone numbers start with 5.** Real Indian mobiles start with 6 to 9, so these can never belong to
  a real person. The downside: your phone validator needs a synthetic-data switch that accepts the
  `5xxxxxxxxx` range. Websites end in `.example` and UPI handles in `@example` / `@fictional`
  (reserved names that cannot exist).
* **Text comes from templates, not an LLM.** Variation comes from combining phrasings, name and date
  formats, spellings and scripts. An LLM paraphrase step could be added later; the truth would not change
  because mentions are recorded as written.
* **Hindi PDFs have a broken text layer.** Extracted with pdfplumber (what the pipeline uses), all 8 Hindi
  digital PDFs in a 60-case set (`--seed 7 --scale 3`) contain 40 to 53 unmapped-glyph placeholders such as
  `(cid:10)` and read back only 84% to 88% similar to what is printed. Two of 9 English and 1 of 4 Hinglish
  digital PDFs have 1 to 3 of them too, where the complainant's name is also written in Devanagari. Documents with
  none of these signs matched the printed text exactly. This is kept on purpose: real Indian PDFs often behave
  this way, and a pipeline must notice and fall back to OCR.
  **Caution:** the `text_layer` figures in the truth files were measured with pdfium, which is gentler than
  pdfplumber, so they under-report the problem. To score your own extractor, compare its output with
  `text_rendered`.
* **Scans are simulated** (skew, blur, noise, specks, JPEG). With Tesseract at default settings on
  seed 42: English mean character error 1.2%, Hinglish 2.2%, Hindi median 5.2% (two deliberately poor
  scans read at 25% and 38%). Only 38 of 66 UPI / UTR / phone strings were read exactly, which is why
  identifier handling matters. `--scan-blur` and `--ocr-char-error` change the difficulty.
* **Not covered yet:** handwriting, stamps, photos of paper, only four fraud methods, one document style.
  Names are common Indian names, so a coincidence with a real person is possible; nothing is meant to
  refer to anyone. The legal section numbers printed are plain text and not legal advice.
* The Noto fonts in `fonts/` are under the SIL Open Font License 1.1 (`fonts/NOTO-LICENSE.txt`).
