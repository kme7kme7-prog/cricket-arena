"""Verify staged v3 duel ZIPs: clean extraction, practice, challenge, freeze/holdout, export."""
import argparse, hashlib, json, shutil, subprocess, tempfile, zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ART = ROOT / "artifacts/authoring-workspace-v3/duel"

def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()

def run(args, cwd, log, expect=0):
    log.parent.mkdir(parents=True, exist_ok=True)
    with log.open("w", encoding="utf-8") as stream:
        result = subprocess.run([str(x) for x in args], cwd=cwd, stdout=stream, stderr=subprocess.STDOUT,
                                text=True, timeout=900)
    output = log.read_text(encoding="utf-8", errors="replace")
    if result.returncode != expect:
        raise RuntimeError(f"exit {result.returncode} != {expect}: {args}\n{output[-2200:]}")
    return output

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=False)
    work = Path(tempfile.mkdtemp(prefix="cricket-v3-final-"))
    summary = {}
    for rule in ("standard", "supply"):
        ws = work / rule
        with zipfile.ZipFile(ART / f"authoring-duel-{rule}.zip") as archive:
            archive.extractall(ws)
        run(["node", "tools/check-workspace.mjs"], ws, args.out / f"{rule}-check.log")
        run(["node", "tools/init.mjs", "demo"], ws, args.out / f"{rule}-init.log")
        run(["node", "tools/evaluate.mjs", "--entry", "demo", "--stage", "practice"], ws,
            args.out / f"{rule}-practice.log")
        before = len(list((ws / "entries/demo/evaluations/practice").iterdir()))
        run(["node", "tools/evaluate.mjs", "--entry", "demo", "--stage", "practice"], ws,
            args.out / f"{rule}-practice-repeat.log")
        assert len(list((ws / "entries/demo/evaluations/practice").iterdir())) == before
        run(["node", "tools/evaluate.mjs", "--entry", "demo", "--stage", "challenge",
             "--opponents", "expansion,baseline-01", "--seeds", "12010,12011", "--sizes", "14"],
            ws, args.out / f"{rule}-challenge.log")
        digest = sha(ws / "entries/demo/bot.js")
        run(["node", "tools/freeze.mjs", "--entry", "demo", "--candidate", digest], ws,
            args.out / f"{rule}-freeze.log")
        run(["node", "tools/holdout.mjs", "--entry", "demo", "--candidate", digest], ws,
            args.out / f"{rule}-holdout.log")
        edited = ws / "entries/demo/bot.js"
        edited.write_text(edited.read_text(encoding="utf8") + "\n// post-freeze edit\n", encoding="utf8")
        run(["node", "tools/holdout.mjs", "--entry", "demo", "--candidate", digest], ws,
            args.out / f"{rule}-postfreeze-reject.log", expect=1)
        summary[rule] = {"zip": sha(ART / f"authoring-duel-{rule}.zip"), "practice": 6, "challenge": 8}
    (args.out / "summary.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf8")
    print(json.dumps(summary, ensure_ascii=False))

if __name__ == "__main__":
    main()

