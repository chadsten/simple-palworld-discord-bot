"""Remove duplicate treasure chests stacked on one spawn point from a Palworld v1.x Level.sav.

A chest spawner (seen on Oil Rigs) can keep spawning a new chest on top of the old ones, one per
reset, until a single spot holds over a thousand: the save bloats and the server hitches. Chests
of the same MapObjectId at the same position (0.1 unit) are one stack; each stack keeps exactly
one chest.

A chest is three records: its MapObjectSaveData entry, its ItemContainerSaveData entry, and a
DynamicItemSaveData entry for any slot holding a dynamic item (weapon, egg, armor). Its ids are
the map object instance id and concrete model id (each stored twice: Model and ConcreteModel)
and its container id (stored twice: the ItemContainer module and the container's key). A chest
whose ids occur anywhere else in the save is referenced by something (likely its spawner) and
is always kept; if no chest in a stack is referenced, the last one in save order is kept. The
output must parse and round-trip, have exactly the expected counts, and contain none of the
removed ids, or nothing is written.
"""
import collections
import struct

import numpy as np

from savefile import compress, guid_bytes, parse, raw_bytes, read_sav

NOTHING_TO_DO = 3
ZERO = bytes(16)


def count_occurrences(data, patterns):
    """Count how often each 16-byte pattern occurs in data (overlapping, any alignment)."""
    counts = dict.fromkeys(patterns, 0)
    if not counts:
        return counts
    prefixes = np.unique(np.frombuffer(b"".join(p[:8] for p in counts), dtype="<u8"))
    arr = np.frombuffer(data, dtype=np.uint8)
    chunk = 1 << 24
    for start in range(0, max(len(arr) - 15, 0), chunk):
        stop = min(start + chunk, len(arr) - 15)
        words = np.lib.stride_tricks.sliding_window_view(arr[start : stop + 7], 8).copy().view("<u8").ravel()
        for off in np.flatnonzero(np.isin(words, prefixes)):
            pat = data[start + off : start + off + 16]
            if pat in counts:
                counts[pat] += 1
    return counts


def chest_info(entry):
    model = raw_bytes(entry["Model"]["value"]["RawData"])
    containers = [
        raw_bytes(m["value"]["RawData"])[:16]
        for m in entry["ConcreteModel"]["value"]["ModuleMap"]["value"]
        if m["key"].endswith("::ItemContainer")
    ]
    return {
        "ids": [model[0:16], model[16:32]],
        "containers": containers,
        "pos": tuple(round(v, 1) for v in struct.unpack_from("<3d", model, 104)),
    }


def slot_dynamic_ids(container):
    """Local ids of the dynamic items held in a container's slots (all-zero = a plain item)."""
    ids = set()
    for slot in container["value"]["Slots"]["value"]["values"]:
        b = raw_bytes(slot["RawData"])
        n = struct.unpack_from("<i", b, 8)[0]
        o = 12 + (n if n >= 0 else -2 * n) + 16  # skip static id FString and created_world_id
        local = b[o : o + 16]
        if len(local) == 16 and local != ZERO:
            ids.add(local)
    return ids


def counts(world):
    return {
        "map_objects": len(world["MapObjectSaveData"]["value"]["values"]),
        "item_containers": len(world["ItemContainerSaveData"]["value"]),
        "dynamic_items": len(world["DynamicItemSaveData"]["value"]["values"]),
    }


def dedupe(src, dst):
    """Write a deduplicated copy of src to dst. Returns 0 (written), NOTHING_TO_DO, or an ABORT message."""
    raw = read_sav(src)
    gvas = parse(raw)
    world = gvas.properties["worldSaveData"]["value"]
    before = counts(world)
    map_objects = world["MapObjectSaveData"]["value"]["values"]

    stacks = collections.defaultdict(list)
    for i, e in enumerate(map_objects):
        oid = e["MapObjectId"]["value"]
        if oid.startswith("TreasureBox"):
            info = chest_info(e)
            info["index"] = i
            stacks[(oid, info["pos"])].append(info)
    stacks = {k: v for k, v in stacks.items() if len(v) > 1}
    if not stacks:
        print("No duplicate treasure chests.")
        return NOTHING_TO_DO

    expected = {}
    for chests in stacks.values():
        for c in chests:
            for p in c["ids"] + c["containers"]:
                expected[p] = expected.get(p, 0) + 2
    found = count_occurrences(raw, expected)

    containers = {guid_bytes(c["key"]["ID"]["value"]): c for c in world["ItemContainerSaveData"]["value"]}
    drop_objects, drop_containers, drop_dynamic, report = set(), set(), set(), []
    for (oid, pos), chests in sorted(stacks.items(), key=lambda kv: -len(kv[1])):
        free = [c for c in chests if all(found[p] == expected[p] for p in c["ids"] + c["containers"])]
        if len(free) == len(chests):
            free.pop()
        for c in free:
            if not all(p in containers for p in c["containers"]):
                return f"ABORT: chest at {pos} has a container id with no ItemContainerSaveData entry"
            drop_objects.add(c["index"])
            drop_containers.update(c["containers"])
            for p in c["containers"]:
                drop_dynamic |= slot_dynamic_ids(containers[p])
        report.append(f"  {oid} at {pos}: {len(chests)} -> {len(chests) - len(free)}")
    if not drop_objects:
        print("Duplicate stacks found, but every chest in them is referenced; nothing removed.")
        return NOTHING_TO_DO

    world["MapObjectSaveData"]["value"]["values"] = [e for i, e in enumerate(map_objects) if i not in drop_objects]
    world["ItemContainerSaveData"]["value"] = [
        c for c in world["ItemContainerSaveData"]["value"] if guid_bytes(c["key"]["ID"]["value"]) not in drop_containers
    ]
    dyn = world["DynamicItemSaveData"]["value"]["values"]
    world["DynamicItemSaveData"]["value"]["values"] = [d for d in dyn if raw_bytes(d["RawData"])[16:32] not in drop_dynamic]
    if len(dyn) - len(world["DynamicItemSaveData"]["value"]["values"]) != len(drop_dynamic):
        return f"ABORT: expected to remove {len(drop_dynamic)} dynamic items, removed a different number"

    print(f"Removing {len(drop_objects)} duplicate chests from {len(stacks)} stacks:")
    print("\n".join(report))

    # Verify the result independently before writing anything.
    out_raw = gvas.write({})
    after = counts(parse(out_raw).properties["worldSaveData"]["value"])
    want = {
        "map_objects": before["map_objects"] - len(drop_objects),
        "item_containers": before["item_containers"] - len(drop_containers),
        "dynamic_items": before["dynamic_items"] - len(drop_dynamic),
    }
    if after != want:
        return f"ABORT: counts {after} != expected {want}"
    removed_ids = {p for i in drop_objects for p in chest_info(map_objects[i])["ids"]} | drop_containers | drop_dynamic
    leftover = sum(1 for n in count_occurrences(out_raw, removed_ids).values() if n)
    if leftover:
        return f"ABORT: {leftover} removed ids still referenced in output"

    sav = compress(out_raw)
    if sav is None:
        return "ABORT: compressed output does not decompress to the verified data"
    with open(dst, "wb") as f:
        f.write(sav)
    print(f"Verified: {before} -> {after}; no references left. Wrote {dst}")
    return 0
