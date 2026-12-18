"""Prepare a launchd plist. Does not start, stop or replace any service."""
import argparse
import os
import plistlib
from pathlib import Path

p = argparse.ArgumentParser()
p.add_argument("role", choices=["coordinator", "observe"])
p.add_argument("target", choices=["laptop-worker", "volcano-beijing"])
p.add_argument("root", type=Path)
p.add_argument("api", type=Path)
p.add_argument("node", type=Path)
args = p.parse_args()
root, api, node = (path.resolve(strict=True) for path in (args.root, args.api, args.node))
observe = args.role == "observe"
label = f"com.contentpipeline.compute-{args.role}-{args.target}"
args_file = root / args.target / "mini.env"
entry = "observe-exchange.ts" if observe else "compute-coordinator.ts"
files = [root / "db.env", args_file]
if args.target == "volcano-beijing" and not observe:
    files.append(root / "approved.env")
for path in files:
    if path.is_symlink() or path.stat().st_mode & 0o077 or path.stat().st_uid != os.getuid():
        raise SystemExit("unsafe runtime configuration")
job = {
    "Label": label,
    "WorkingDirectory": str(api),
    "ProgramArguments": [str(node), *[f"--env-file={path}" for path in files],
                         "--import", "tsx", f"src/scripts/{entry}"],
    "EnvironmentVariables": {"PATH": f"{node.parent}:/usr/bin:/bin:/usr/sbin:/sbin"},
    "RunAtLoad": True,
    "KeepAlive": {"SuccessfulExit": False} if observe else True,
    "ThrottleInterval": 30,
    "ExitTimeOut": 900,
    "StandardOutPath": "/dev/null",
    "StandardErrorPath": "/dev/null",
}
with (root / (label + ".plist")).open("wb") as f:
    plistlib.dump(job, f)
