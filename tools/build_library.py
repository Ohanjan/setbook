"""Turn a wger.de exerciseinfo dump into data/library.js.

Get a fresh dump with:
  curl -o tools/wger_raw.json "https://wger.de/api/v2/exerciseinfo/?limit=2000&language=2"
then run:  python tools/build_library.py
Exercise data from wger.de is licensed CC-BY-SA; keep the attribution in the app.
"""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "tools" / "wger_raw.json"
OUT = ROOT / "data" / "library.js"

MUSCLE_GROUP = {
    "Glutes": "Glutes", "Lats": "Back", "Trapezius": "Back", "Shoulders": "Shoulders",
    "Quads": "Quads", "Chest": "Chest", "Serratus anterior": "Chest", "Abs": "Core",
    "Obliquus externus abdominis": "Core", "Biceps": "Biceps", "Brachialis": "Biceps",
    "Triceps": "Triceps", "Hamstrings": "Hamstrings", "Calves": "Calves", "Soleus": "Calves",
}
MUSCLE_LABEL = {"Obliquus externus abdominis": "Obliques", "Trapezius": "Traps", "Serratus anterior": "Serratus"}

# Junk, non-English or non-gym entries
SKIP = re.compile(
    r"(\(custom\)|schwimm|yoga|swim|kickboard|stretch|fingerboard|sloper|crimp|"
    r"^walking$|^running$|^jogging$|^cycling$|test|ankle roll|breathing|coordination|"
    r"\bboard\b|stroke|freestyle|breast|rice bucket|punch|elephant|bear walk|\d$|"
    r"[äöüß])",
    re.I,
)
COMPOUND = re.compile(r"squat|deadlift|press|row|pull|chin|lunge|dip|clean|snatch|thrust|step|push-?up|carry|swing|burpee", re.I)
ISOLATION_HINT = re.compile(r"curl|extension|raise|fly|flye|kickback|pushdown|shrug|crunch|abduct|adduct", re.I)

FIX = [
    (r"\bDB\b", "dumbbell"), (r"\bBB\b", "barbell"), (r"\bOHP\b", "overhead press"),
    (r"\bKB\b", "kettlebell"), (r"\bSZ[- ]?bar\b", "EZ-bar"), (r"\s+", " "),
]


def clean_name(name: str) -> str:
    name = name.strip().rstrip(":").strip()
    for pat, rep in FIX:
        name = re.sub(pat, rep, name, flags=re.I)
    name = name.strip()
    # Sentence case, but keep acronyms like TRX / EZ
    words = name.split(" ")
    out = []
    for i, w in enumerate(words):
        if w.isupper() and len(w) <= 4:
            out.append(w)
        elif i == 0:
            out.append(w[:1].upper() + w[1:].lower())
        else:
            out.append(w.lower())
    return " ".join(out)


def equipment(x, name: str) -> str:
    low = name.lower()
    if "smith" in low:
        return "Smith machine"
    if "machine" in low or "leg press" in low or "pec deck" in low or "hack squat" in low:
        return "Machine"
    names = [e["name"] for e in x["equipment"]]
    for src, dst in [("Cable machine", "Cable"), ("Barbell", "Barbell"), ("SZ-Bar", "Barbell"),
                     ("Dumbbell", "Dumbbell"), ("Kettlebell", "Kettlebell"),
                     ("Resistance band", "Band")]:
        if src in names:
            return dst
    if "cable" in low or "pulley" in low or "pulldown" in low:
        return "Cable"
    if "dumbbell" in low:
        return "Dumbbell"
    if "barbell" in low:
        return "Barbell"
    if "none (bodyweight exercise)" in names or "Pull-up bar" in names or "Gym mat" in names:
        return "Bodyweight"
    if not names:
        # wger often leaves equipment blank; only call it bodyweight when the name says so
        if re.search(r"press|row|curl|deadlift|squat|raise|fly|extension", low) and not re.search(r"push-?up|pull-?up|chin|air squat|bodyweight|jump", low):
            return "Other"
        if re.search(r"push-?up|pull-?up|chin-?up|plank|hang|crunch|sit-?up|burpee|dip|bridge|"
                     r"jump|lunge|squat|walk|run|crawl|mountain|leg raise|superman|hollow", low) \
                and not re.search(r"press|curl|row|deadlift|barbell|dumbbell|weighted", low):
            return "Bodyweight"
        return "Other"
    return "Other"


def group(x, name: str) -> str:
    cat = x["category"]["name"]
    if cat == "Cardio":
        return "Cardio"
    if cat == "Calves":
        return "Calves"
    if cat == "Abs":
        return "Core"
    for m in x["muscles"]:
        g = MUSCLE_GROUP.get(m.get("name_en") or m["name"])
        if g:
            # Make sure a hamstring curl isn't filed as "Glutes" etc. via category hints
            return g
    low = name.lower()
    if cat == "Arms":
        if re.search(r"tricep|pushdown|extension|dip|skull", low):
            return "Triceps"
        if re.search(r"wrist|forearm|grip", low):
            return "Forearms"
        return "Biceps"
    if cat == "Legs":
        if "curl" in low or "hamstring" in low:
            return "Hamstrings"
        if "glute" in low or "hip" in low:
            return "Glutes"
        return "Quads"
    return {"Back": "Back", "Chest": "Chest", "Shoulders": "Shoulders"}.get(cat, "Full body")


def secondary(x, primary_group: str) -> str:
    labels = []
    for m in x["muscles"][1:] + x["muscles_secondary"]:
        en = m.get("name_en") or m["name"]
        label = MUSCLE_LABEL.get(en, en)
        if label not in labels and MUSCLE_GROUP.get(en) != primary_group:
            labels.append(label)
    return ", ".join(labels[:3]).lower().capitalize() if labels else ""


def main():
    data = json.loads(RAW.read_text(encoding="utf-8"))["results"]
    seen = set()
    rows = []
    for x in data:
        en = [t for t in x["translations"] if t["language"] == 2]
        if not en:
            continue
        raw = en[0]["name"]
        if SKIP.search(raw) or not raw.isascii():
            continue
        name = clean_name(raw)
        if len(name) < 3:
            continue
        key = re.sub(r"[^a-z0-9]", "", name.lower())
        if key in seen:
            continue
        seen.add(key)
        g = group(x, name)
        eq = equipment(x, name)
        if eq == "Bodyweight":
            kind = "b"
        elif COMPOUND.search(name) and not ISOLATION_HINT.search(name.replace("press", "")):
            kind = "c"
        else:
            kind = "i"
        rows.append({"id": f"w{x['id']}", "n": name, "m": g, "s": secondary(x, g), "e": eq, "k": kind})
    rows.sort(key=lambda r: r["n"].lower())
    OUT.write_text(
        "// Generated by tools/build_library.py from wger.de (CC-BY-SA). Do not edit by hand.\n"
        "window.LIBRARY = " + json.dumps(rows, ensure_ascii=False, separators=(",", ":")) + ";\n",
        encoding="utf-8",
    )
    print(f"wrote {len(rows)} exercises to {OUT}")


if __name__ == "__main__":
    main()
