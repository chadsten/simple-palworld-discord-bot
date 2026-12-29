"""Read, parse and write a Palworld v1.x Level.sav.

Reads PlM (Oodle) or PlZ (zlib); writes PlZ, which the game loads and re-saves as PlM on its next
save. The save is parsed generically (every blob kept as raw bytes), and parse() aborts unless
that parse writes back byte-identical, so an edit can change nothing but what it targets.
"""
import struct
import sys
import uuid

import ooz
from palworld_save_tools.archive import FArchiveReader, FArchiveWriter
from palworld_save_tools.gvas import GvasFile
from palworld_save_tools.palsav import compress_gvas_to_sav, decompress_sav_to_gvas
from palworld_save_tools.paltypes import PALWORLD_TYPE_HINTS

# palworld-save-tools 0.24 has no SetProperty, which newer saves use
# (worldSaveData.InLockerCharacterInstanceIDArray). Keep its body as opaque bytes; parse()
# still proves the round-trip byte-identical.
_read_property = FArchiveReader.property
_write_property_inner = FArchiveWriter.property_inner


def _property(self, type_name, size, path, nested_caller_path=""):
    if type_name != "SetProperty":
        return _read_property(self, type_name, size, path, nested_caller_path)
    return {"type": type_name, "set_type": self.fstring(), "id": self.optional_guid(), "raw": self.read(size)}


def _property_inner(self, property_type, prop):
    if property_type != "SetProperty":
        return _write_property_inner(self, property_type, prop)
    self.fstring(prop["set_type"])
    self.optional_guid(prop["id"])
    self.write(prop["raw"])
    return len(prop["raw"])


FArchiveReader.property = _property
FArchiveWriter.property_inner = _property_inner


def read_sav(path):
    with open(path, "rb") as f:
        data = f.read()
    if data[8:11] == b"PlM":
        ulen, clen = struct.unpack_from("<II", data)
        raw = ooz.decompress(data[12 : 12 + clen], ulen)
        if len(raw) != ulen:
            sys.exit(f"ABORT: Oodle size mismatch {len(raw)} != {ulen}")
        return raw
    return decompress_sav_to_gvas(data)[0]


def parse(raw):
    gvas = GvasFile.read(raw, PALWORLD_TYPE_HINTS, {}, allow_nan=True)
    if gvas.write({}) != raw:
        sys.exit("ABORT: generic parse does not round-trip byte-identical")
    return gvas


def compress(raw):
    """PlZ bytes for raw, or None if they do not decompress back to exactly raw."""
    sav = compress_gvas_to_sav(raw, 0x32)
    return sav if decompress_sav_to_gvas(sav)[0] == raw else None


def guid_bytes(u):
    """A parsed UUID as the 16 bytes the save stores it as (four little-endian uint32s)."""
    b = uuid.UUID(str(u)).bytes
    return b"".join(b[i : i + 4][::-1] for i in range(0, 16, 4))


def raw_bytes(prop):
    return bytes(prop["value"]["values"])
