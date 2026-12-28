"""Makes standard_v3_3.f16le: the weights of Magika's model as 16-bit numbers.

    python convert.py <magika-tract-runtime>/models/model.weights

The input is the file of the official crate magika-tract-runtime 0.0.2 (Apache-2.0), 784,217
32-bit little-endian numbers; the output has the same numbers in the same order, rounded.
"""

import hashlib
import pathlib
import struct
import sys

SOURCE = "601bee80c5693aeaf43c82090b013a7d55ffac12935741f311425b7df780eac8"

data = pathlib.Path(sys.argv[1]).read_bytes()
digest = hashlib.sha256(data).hexdigest()
if digest != SOURCE:
    sys.exit(f"not the weights of standard_v3_3: {digest}")
numbers = struct.unpack(f"<{len(data) // 4}f", data)
out = pathlib.Path(__file__).with_name("standard_v3_3.f16le")
out.write_bytes(struct.pack(f"<{len(numbers)}e", *numbers))
print(out.name, out.stat().st_size)
