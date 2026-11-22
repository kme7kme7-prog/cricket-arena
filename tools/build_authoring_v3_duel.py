"""Build staged authoring duel ZIPs from the recovered verified workspace."""
import argparse, hashlib, json
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
STAGE = ROOT / "training/authoring-v3/duel"
COMMON = ROOT / "training/authoring-v3/common"
OUT = ROOT / "artifacts/authoring-workspace-v3/duel"

def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()

def add(archive, name, data):
    info = ZipInfo(name, (2026, 11, 21, 0, 0, 0))
    info.external_attr = 0o100644 << 16
    archive.writestr(info, data, compress_type=ZIP_DEFLATED, compresslevel=9)

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out-dir", type=Path, default=OUT)
    args = parser.parse_args()
    args.out_dir.mkdir(parents=True, exist_ok=True)
    for source in COMMON.rglob("*"):
        if source.is_file():
            target = STAGE / "common" / source.relative_to(COMMON)
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(source.read_bytes())

    for rule in ("standard", "supply"):
        profile = json.loads((STAGE / "engine/profile.json").read_text(encoding="utf-8"))
        profile["rules"] = rule
        contents = {}
        for source in sorted(STAGE.rglob("*")):
            if not source.is_file() or "__pycache__" in source.parts:
                continue
            relative = source.relative_to(STAGE).as_posix()
            if relative.startswith("engine/core/") or relative.startswith("entries/"):
                continue
            contents[relative] = source.read_bytes()
        core = STAGE / "engine/core"
        contents["engine/core/internal.cjs"] = (core / "internal.cjs").read_bytes()
        rule_core = rule + ".cjs"
        if not (core / rule_core).exists():
            (core / rule_core).write_text((core / (rule + ".js")).read_text(encoding="utf-8").replace("require('./internal.js')", "require('./internal.cjs')"), encoding="utf-8")
        contents["engine/core/" + rule_core] = (core / rule_core).read_bytes()
        if rule == "supply":
            contents["engine/core/supply.cjs"] = (core / "supply.cjs").read_bytes()
        contents["engine/profile.json"] = (json.dumps(profile, indent=2) + "\n").encode()
        contents["package.json"] = (json.dumps({"name": "cricket-arena-authoring-duel", "version": "3.0.0", "type": "module", "private": True, "engines": {"node": ">=22"}}, indent=2) + "\n").encode()
        contents["engine/package.json"] = b'{"type":"commonjs"}\n'
        contents.pop("bot-authoring/RULES-SUPPLY.md", None)
        if rule == "supply":
            contents["RULES.md"] += b"\n" + (STAGE / "bot-authoring/RULES-SUPPLY.md").read_bytes()
        files = [{"path": name, "sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data)} for name, data in sorted(contents.items()) if name != "workspace-manifest.json"]
        manifest = {"schemaVersion": 1, "protocol": "cricket-arena/authoring-v3/duel", "rulesVersion": "2.0.1", "policyVersion": "authoring-v3-pilot-1", "rules": rule, "files": files}
        contents["workspace-manifest.json"] = (json.dumps(manifest, indent=2) + "\n").encode()
        target = args.out_dir / ("authoring-duel-" + rule + ".zip")
        with ZipFile(target, "w") as archive:
            for name, data in sorted(contents.items()):
                add(archive, name, data)
        print(target.name, target.stat().st_size, sha(target))

if __name__ == "__main__":
    main()

