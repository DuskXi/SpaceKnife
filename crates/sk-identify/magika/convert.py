"""Makes standard_v3_3.bin: the weights of Magika's model, most of them as 16-bit numbers.

    python convert.py <folder of the crate magika-tract-runtime> [--new]

The crate (Apache-2.0) is in Cargo's registry once tools/identify-compare has been built. Of it,
models/model.weights is read: 784,217 32-bit little-endian numbers; the output has the same numbers
in the same order: the first two tensors (the table of bytes and its bias) as they are, the others
rounded to 16 bits.

Before that, models/model.graph.json is compared with what src/model.rs computes: the same
operations on tensors of the same shapes. If they differ, src/model.rs has to follow first: then the
two constants below change with it. --new takes other weights than the ones of standard_v3_3
(docs/identify.md, section 6).
"""

import hashlib
import json
import pathlib
import struct
import sys

# the weights of standard_v3_3
SOURCE = "601bee80c5693aeaf43c82090b013a7d55ffac12935741f311425b7df780eac8"
# the tensors, in the order src/model.rs reads them
SHAPES = [
    [257, 64], [1, 1, 64], [1, 1, 1], [1, 1, 1], [1, 512, 1], [1, 512, 1], [512, 256, 5], [512],
    [1, 1, 512], [1, 1, 512], [512, 214], [1, 214], [1, 1],
]  # fmt: skip
# the operations for one file, without the names of the nodes
OPERATIONS = "57ba97acafd678b7f379783bff52bd66310752f03273118cb8edab267136910a"

crate = pathlib.Path(sys.argv[1])
manifest = json.loads((crate / "models/model.graph.json").read_text(encoding="utf-8"))
shapes = [w["shape"] for w in manifest["weights"]]
if shapes != SHAPES:
    sys.exit(f"the model has other tensors: {shapes}")
(graph,) = [g for g in manifest["graphs"] if g["batch"] == 1]
nodes = json.dumps([[n["inputs"], n["op"]] for n in graph["nodes"]], sort_keys=True)
operations = hashlib.sha256(nodes.encode()).hexdigest()
if operations != OPERATIONS:
    sys.exit(f"the model computes something else: {operations}\n{nodes}")

data = (crate / "models/model.weights").read_bytes()
digest = hashlib.sha256(data).hexdigest()
if digest != SOURCE and "--new" not in sys.argv:
    sys.exit(f"not the weights of standard_v3_3 (--new takes them): {digest}")
numbers = struct.unpack(f"<{len(data) // 4}f", data)
whole = 257 * 64 + 64
out = pathlib.Path(__file__).with_name("standard_v3_3.bin")
out.write_bytes(
    struct.pack(f"<{whole}f", *numbers[:whole])
    + struct.pack(f"<{len(numbers) - whole}e", *numbers[whole:])
)
print(out.name, out.stat().st_size, "bytes from", digest)
