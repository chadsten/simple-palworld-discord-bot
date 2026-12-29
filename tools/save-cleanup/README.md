# palbot-save-cleanup

A small standalone program PalBot runs before each server start (`DEDUPE_CHESTS_ON_START=true`).
It removes duplicate treasure chests that some chest spawners (Oil Rigs) keep stacking on the same
spot, which bloats `Level.sav` and makes the server hitch. Each stack keeps one chest, and any
chest something else in the save still references is always kept. The save is replaced only after
the result has been verified and a hash-checked backup made; otherwise it is left untouched.

```
palbot-save-cleanup.exe --world <world save folder> --backups <backup folder> [--keep 3]
```

Exit 0 means the save was cleaned or had nothing to clean. Any other exit leaves the save as it was.
It refuses to run while `PalServer-Win64-Shipping.exe` is running.

## License

This folder is licensed under the GNU General Public License v3.0 (see `LICENSE`), unlike the rest
of PalBot (MIT). The released `palbot-save-cleanup.exe` bundles:

- [pyooz](https://pypi.org/project/pyooz/) (GPLv3+), the Oodle decompressor that reads the save
- [palworld-save-tools](https://github.com/cheahjs/palworld-save-tools) (MIT)
- [NumPy](https://numpy.org/) (BSD-3-Clause)
- the Python runtime and the [PyInstaller](https://pyinstaller.org/) bootloader

PalBot only runs it as a separate program.

## Build

From this folder, with Python 3.13:

```
python -m venv .venv
.venv\Scripts\pip install -r requirements.txt
.venv\Scripts\pyinstaller --onefile --name palbot-save-cleanup palbot_save_cleanup.py
```

The release workflow does the same and attaches the exe to each PalBot release.
