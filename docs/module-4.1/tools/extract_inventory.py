"""Build docs/module-4.1/source-inventory.json from the five Module 4.1 Excel frameworks.

Stdlib only (no openpyxl). Records every non-empty cell, merged ranges and cell
comments (comment text is redacted: internal notes with personal names). The Excel files themselves are NOT
committed; their SHA-256 is recorded so a later run can prove the same sources.

Usage:
  python3 -I docs/module-4.1/tools/extract_inventory.py "<dir containing the 5 .xlsx>" > docs/module-4.1/source-inventory.json
"""
import hashlib, json, os, posixpath, sys, zipfile
import xml.etree.ElementTree as ET

M = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PR = "http://schemas.openxmlformats.org/package/2006/relationships"
NS = {"m": M, "r": R, "pr": PR}

SOURCES = [
    ("4.1.1", "kien_truc", "261119 Khung dữ liệu.xlsx"),
    ("4.1.2", "my_thuat", "4.1.2_Khung du lieu Mỹ thuật làng truyền thống.xlsx"),
    ("4.1.3", "phi_vat_the", "4.1.3 _ Khung đánh giá_ phi vật thể.xlsx"),
    ("4.1.4", "canh_quan", "4.1.4_ khung dữ liệu tổ hợp cảnh quan 20261007.xlsx"),
    ("4.1.5", "san_pham", "4.1.5_Khung dữ liệu sản phẩm.xlsx"),
]


def text_of(el):
    return "".join(t.text or "" for t in el.iter("{%s}t" % M))


def norm(s):
    return s.replace("\r\n", "\n").strip()


def read_workbook(path):
    z = zipfile.ZipFile(path)
    names = z.namelist()
    shared = []
    if "xl/sharedStrings.xml" in names:
        shared = [text_of(si) for si in ET.fromstring(z.read("xl/sharedStrings.xml")).findall("m:si", NS)]
    wb = ET.fromstring(z.read("xl/workbook.xml"))
    rels = ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))
    relmap = {r.get("Id"): r.get("Target") for r in rels.findall("pr:Relationship", NS)}
    sheets = []
    for sh in wb.find("m:sheets", NS):
        target = relmap[sh.get("{%s}id" % R)]
        sp = target.lstrip("/") if target.startswith("/") else "xl/" + target
        root = ET.fromstring(z.read(sp))
        cells = []
        for c in root.iter("{%s}c" % M):
            t, v = c.get("t"), c.find("m:v", NS)
            if t == "s" and v is not None:
                val = shared[int(v.text)]
            elif t == "inlineStr":
                val = text_of(c.find("m:is", NS))
            else:
                val = v.text if v is not None else None
            if val is not None and norm(val):
                cells.append({"ref": c.get("r"), "text": norm(val)})
        mc = root.find("m:mergeCells", NS)
        merged = sorted(m.get("ref") for m in mc) if mc is not None else []
        comments = []
        relp = posixpath.join(posixpath.dirname(sp), "_rels", posixpath.basename(sp) + ".rels")
        if relp in names:
            for r in ET.fromstring(z.read(relp)).findall("pr:Relationship", NS):
                tgt = posixpath.normpath(posixpath.join(posixpath.dirname(sp), r.get("Target")))
                if r.get("Type").endswith("/comments") and tgt in names:
                    for cm in ET.fromstring(z.read(tgt)).iter("{%s}comment" % M):
                        # Comments are internal editorial notes between team members and
                        # contain personal names; the repo is public, so only the cell
                        # reference is kept. REQUIREMENTS.md paraphrases each note.
                        comments.append({"ref": cm.get("ref"), "text": "[redacted editorial note]"})
        sheets.append({"name": sh.get("name"), "cells": cells, "merged": merged, "comments": comments})
    return sheets


def main(src_dir):
    out = {"generatedBy": "docs/module-4.1/tools/extract_inventory.py", "sources": []}
    for code, key, fname in SOURCES:
        path = os.path.join(src_dir, fname)
        with open(path, "rb") as fh:
            digest = hashlib.sha256(fh.read()).hexdigest()
        out["sources"].append({"code": code, "groupKey": key, "file": fname, "sha256": digest,
                               "sheets": read_workbook(path)})
    json.dump(out, sys.stdout, ensure_ascii=False, indent=1)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main(sys.argv[1])
