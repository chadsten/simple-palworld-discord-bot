"""PalBot save cleanup: remove duplicate treasure chests from a world's Level.sav, in place.

Usage:  palbot-save-cleanup --world DIR --backups DIR [--keep N]
Exit:   0 = cleaned or nothing to do; anything else = failed, Level.sav untouched.

Run ONLY while PalServer is stopped (it refuses otherwise); PalBot runs it right before
launching the server. Level.sav is replaced only after dedupe.py verified the result and after
a hash-verified backup into <backups>/<world prefix>-pre-dedupe-<time>; the newest <keep> such
backups are kept.
"""
import argparse
import contextlib
import datetime
import hashlib
import io
import os
import shutil
import subprocess
import sys

from dedupe import NOTHING_TO_DO, dedupe

SERVER_IMAGE = "PalServer-Win64-Shipping.exe"


class _DropStructWarnings(io.TextIOBase):
    """palworld-save-tools prints hundreds of 'Struct type ... not found' lines; keep the rest."""

    dropping = False

    def write(self, s):
        # print() writes the text and its newline in two calls; drop the newline with the text.
        if s.startswith("Struct type"):
            self.dropping = True
        elif self.dropping and s == "\n":
            self.dropping = False
        else:
            self.dropping = False
            sys.__stdout__.write(s)
        return len(s)


def server_running():
    # CSV: the table format truncates long image names ("PalServer-Win64-Shipping.").
    out = subprocess.run(
        ["tasklist", "/FI", f"IMAGENAME eq {SERVER_IMAGE}", "/NH", "/FO", "CSV"], capture_output=True, text=True, check=True
    ).stdout
    return f'"{SERVER_IMAGE.lower()}"' in out.lower()


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.digest()


def stamp(path):
    st = os.stat(path)
    return st.st_size, st.st_mtime_ns


def run(world, backups, keep):
    if server_running():
        return "ABORT: PalServer is running. Stop it first."
    save = os.path.join(world, "Level.sav")
    tmp = save + ".dedupe-tmp"
    if os.path.exists(tmp):
        os.remove(tmp)
    before = stamp(save)

    with contextlib.redirect_stdout(_DropStructWarnings()):
        code = dedupe(save, tmp)
    if code == NOTHING_TO_DO:
        return 0
    if code != 0:
        if os.path.exists(tmp):
            os.remove(tmp)
        return code

    prefix = os.path.basename(os.path.normpath(world))[:6] + "-pre-dedupe-"
    backup = os.path.join(backups, prefix + datetime.datetime.now().strftime("%Y-%m-%d_%H%M%S"))
    try:
        os.makedirs(backup)
        shutil.copy2(save, backup)
        if sha256(save) != sha256(os.path.join(backup, "Level.sav")):
            raise OSError("backup hash does not match the live save")
    except OSError as e:
        os.remove(tmp)
        shutil.rmtree(backup, ignore_errors=True)
        return f"ABORT: backup failed ({e}); live save untouched."
    # The dedupe took minutes: make sure nothing started the server or rewrote the save meanwhile.
    if server_running() or stamp(save) != before:
        os.remove(tmp)
        shutil.rmtree(backup, ignore_errors=True)
        return "ABORT: PalServer started or Level.sav changed during the dedupe; live save untouched."
    os.replace(tmp, save)
    print(f"Swapped in deduplicated Level.sav. Backup: {backup}")

    old = sorted((d for d in os.listdir(backups) if d.startswith(prefix)), reverse=True)[keep:]
    for d in old:
        try:
            shutil.rmtree(os.path.join(backups, d))
            print(f"Pruned old backup {d}")
        except OSError as e:
            print(f"Could not prune old backup {d}: {e}")  # the swap itself succeeded
    return 0


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--world", required=True, help="world save folder (holds Level.sav)")
    p.add_argument("--backups", required=True, help="folder for the pre-dedupe backups")
    p.add_argument("--keep", type=int, default=3, help="pre-dedupe backups to keep (default 3)")
    a = p.parse_args()
    if a.keep < 1:
        p.error("--keep must be at least 1 (the backup just taken is one of them)")
    sys.__stdout__.reconfigure(line_buffering=True)  # keep output in the log even if the bot kills us
    sys.exit(run(a.world, a.backups, a.keep))
