"""Build the mobile boss from the shared chassis and the socket-local armor meshes."""

import json
from pathlib import Path
import re
import struct


ASSETS = Path(__file__).resolve().parents[2] / "assets/Models/ArmoryBoss/Encounter"
PARTS = {
    "flame": "Flameburst",
    "ice": "Cryocannon",
    "rocket": "Rocket",
    "tesla": "Volt",
}
PAIR = re.compile(r"(.+)__([a-z]+)_L__([a-z]+)_R")
HEAVY_ARMORS = {"ice", "rocket"}


def read_glb(path):
    data = path.read_bytes()
    magic, version, size, json_size, kind = struct.unpack_from("<4sIII4s", data)
    assert (magic, version, size, kind) == (b"glTF", 2, len(data), b"JSON")
    bin_size, kind = struct.unpack_from("<I4s", data, 20 + json_size)
    assert kind == b"BIN\0"
    return json.loads(data[20 : 20 + json_size]), data[-bin_size:]


def append_bytes(model, data, payload):
    data.extend(bytes(-len(data) % 4))
    index = len(model["bufferViews"])
    model["bufferViews"].append({
        "buffer": 0, "byteOffset": len(data), "byteLength": len(payload)
    })
    data.extend(payload)
    return index


def view_bytes(view, data):
    start = view.get("byteOffset", 0)
    return data[start : start + view["byteLength"]]


def merge_armor(model, data, stem):
    armor, armor_data = read_glb(ASSETS / f"WardenArmor-{stem}-socket-mobile.glb")
    assert len(armor["nodes"]) == len(armor["meshes"]) == 1
    assert model["samplers"] == armor["samplers"]
    offsets = {key: len(model[key]) for key in ("accessors", "textures", "materials", "meshes")}
    views = []
    for view in armor["bufferViews"]:
        index = append_bytes(model, data, view_bytes(view, armor_data))
        model["bufferViews"][index].update({
            key: value for key, value in view.items() if key not in {"buffer", "byteOffset"}
        })
        views.append(index)

    for accessor in armor["accessors"]:
        accessor["bufferView"] = views[accessor["bufferView"]]
        model["accessors"].append(accessor)
    images = []
    for image in armor["images"]:
        if "bufferView" in image:
            image["bufferView"] = views[image["bufferView"]]
        index = next((i for i, current in enumerate(model["images"])
                      if "uri" in image and current.get("uri") == image["uri"]), None)
        if index is None:
            index = len(model["images"])
            model["images"].append(image)
        images.append(index)
    for texture in armor["textures"]:
        texture["source"] = images[texture["source"]]
        model["textures"].append(texture)
    for material in armor["materials"]:
        for props in (material, material.get("pbrMetallicRoughness", {})):
            for key, value in props.items():
                if key.endswith("Texture"):
                    value["index"] += offsets["textures"]
        model["materials"].append(material)
    for mesh in armor["meshes"]:
        for primitive in mesh["primitives"]:
            primitive["attributes"] = {
                key: index + offsets["accessors"] for key, index in primitive["attributes"].items()
            }
            primitive["indices"] += offsets["accessors"]
            primitive["material"] += offsets["materials"]
        model["meshes"].append(mesh)
    return offsets["meshes"]


def add_loadout_clips(model, data, mounts):
    body_clips = {clip["name"]: clip for clip in model["animations"]}
    pair_names = {
        clip["name"] for stem in PARTS.values()
        for clip in read_glb(ASSETS / f"WardenArmor-{stem}.glb")[0]["animations"]
    }
    values = {}
    for visible, scale in [(True, 1.0), (False, 0.00001)]:
        values[visible] = len(model["accessors"])
        view = append_bytes(model, data, struct.pack("<6f", *([scale] * 6)))
        model["accessors"].append({
            "bufferView": view, "type": "VEC3", "componentType": 5126, "count": 2
        })
    time = len(model["accessors"])
    view = append_bytes(model, data, struct.pack("<2f", 0, 1 / 24))
    model["accessors"].append({
        "bufferView": view, "type": "SCALAR", "componentType": 5126, "count": 2,
        "min": [0], "max": [1 / 24]
    })
    clips = []
    for name in sorted(pair_names):
        match = PAIR.fullmatch(name)
        if not match:
            continue
        action, left, right = match.groups()
        if left == right:
            continue
        aim = re.match(r"Robot_(Firebust_)?(Left|Right)(?:_Attack)?_Aim\d+$", action)
        if aim:
            attacking_weapon = left if aim[2] == "Left" else right
            if (attacking_weapon == "flame") != bool(aim[1]):
                continue
        stance = "__IceMissile" if left in HEAVY_ARMORS and right in HEAVY_ARMORS else (
            "__L" if left in HEAVY_ARMORS else "__R" if right in HEAVY_ARMORS else ""
        )
        chassis = body_clips.get(action + "__Armed" + stance)
        assert chassis, name
        samplers = chassis["samplers"] + [
            {"input": time, "output": values[visible], "interpolation": "STEP"}
            for visible in (True, False)
        ]
        equipped = {(left, "L"), (right, "R")}
        channels = chassis["channels"] + [
            {"sampler": len(samplers) - (2 if part in equipped else 1),
             "target": {"node": mount, "path": "scale"}}
            for part, mount in mounts.items()
        ]
        clips.append({"name": name, "samplers": samplers, "channels": channels})
    # Unarmed clips explicitly return all mounts to their hidden scale.
    for name, chassis in body_clips.items():
        if "__Armed" in name:
            continue
        channels = chassis["channels"] + [
            {"sampler": len(chassis["samplers"]), "target": {"node": mount, "path": "scale"}}
            for mount in mounts.values()
        ]
        samplers = chassis["samplers"] + [
            {"input": time, "output": values[False], "interpolation": "STEP"}
        ]
        clips.append({**chassis, "samplers": samplers, "channels": channels})
    # The default pose is unarmed while Explorer attaches the Animator.
    model["animations"] = sorted(clips, key=lambda clip: clip["name"] != "Robot_Idle")


def write_glb(path, model, data):
    referenced_accessors = {skin["inverseBindMatrices"] for skin in model["skins"]}
    for mesh in model["meshes"]:
        for primitive in mesh["primitives"]:
            referenced_accessors.add(primitive["indices"])
            referenced_accessors.update(primitive["attributes"].values())
    for animation in model["animations"]:
        for sampler in animation["samplers"]:
            referenced_accessors.update((sampler["input"], sampler["output"]))
    accessor_indices = {old: new for new, old in enumerate(sorted(referenced_accessors))}
    model["accessors"] = [model["accessors"][old] for old in accessor_indices]
    for skin in model["skins"]:
        skin["inverseBindMatrices"] = accessor_indices[skin["inverseBindMatrices"]]
    for mesh in model["meshes"]:
        for primitive in mesh["primitives"]:
            primitive["indices"] = accessor_indices[primitive["indices"]]
            primitive["attributes"] = {
                name: accessor_indices[index] for name, index in primitive["attributes"].items()
            }
    # The same sampler dictionaries can be reused by several loadout clips.
    for animation in model["animations"]:
        animation["samplers"] = [
            {**sampler, "input": accessor_indices[sampler["input"]], "output": accessor_indices[sampler["output"]]}
            for sampler in animation["samplers"]
        ]

    # Copy only live buffer views. The body albedo and normal are served from their shared files.
    referenced = {accessor["bufferView"] for accessor in model["accessors"]}
    referenced.update(image["bufferView"] for image in model["images"] if "bufferView" in image)
    remapped = {}
    packed = bytearray()
    views = model["bufferViews"]
    model["bufferViews"] = []
    for index in sorted(referenced):
        view = views[index]
        new = append_bytes(model, packed, view_bytes(view, data))
        model["bufferViews"][new].update({key: val for key, val in view.items() if key != "byteOffset"})
        remapped[index] = new
    for item in (*model["accessors"], *model["images"]):
        if "bufferView" in item:
            item["bufferView"] = remapped[item["bufferView"]]
    model["buffers"] = [{"byteLength": len(packed)}]
    packed.extend(bytes(-len(packed) % 4))
    header = json.dumps(model, separators=(",", ":")).encode()
    header += b" " * (-len(header) % 4)
    path.write_bytes(
        struct.pack("<4sIII4s", b"glTF", 2, 28 + len(header) + len(packed), len(header), b"JSON")
        + header + struct.pack("<I4s", len(packed), b"BIN\0") + packed
    )


def main():
    model, source = read_glb(ASSETS / "WardenCombat.glb")
    data = bytearray(source)
    for name, uri in [("T_Robot_Body_Normal", "body-normal.png"),
                      ("T_Robot_Body_BaseColor", "body-albedo.jpg")]:
        image = next(image for image in model["images"] if image["name"] == name)
        assert view_bytes(model["bufferViews"][image.pop("bufferView")], source) == (
            ASSETS / "Textures" / uri
        ).read_bytes()
        image.pop("mimeType")
        image["uri"] = f"Textures/{uri}"

    drop_nodes = {side: next(node for node in model["nodes"] if node["name"] == f"Armor_Drop.{side}")
                  for side in ("L", "R")}
    mounts = {}
    for weapon, stem in PARTS.items():
        shared_mesh = merge_armor(model, data, stem) if weapon in HEAVY_ARMORS else None
        for side, parent in drop_nodes.items():
            mesh = shared_mesh if shared_mesh is not None else merge_armor(model, data, f"{stem}-{side}")
            index = len(model["nodes"])
            model["nodes"].append({
                "name": f"Armor_{weapon}_{side}", "mesh": mesh, "scale": [0.00001] * 3
            })
            parent.setdefault("children", []).append(index)
            mounts[weapon, side] = index

    add_loadout_clips(model, data, mounts)
    write_glb(ASSETS / "WardenCombat-mobile.glb", model, data)


if __name__ == "__main__":
    main()
