# Magika

`standard_v3_3.f16le` is the model `standard_v3_3` of Google Magika
(<https://github.com/google/magika>), Copyright Google LLC, under the Apache License 2.0
(`LICENSE` in this folder).

Changed from the original: the weights of the crate `magika-tract-runtime` 0.0.2 were rounded from
32-bit to 16-bit numbers (`convert.py`). The labels, their thresholds and the way the input is cut
from the file (`src/kinds.rs`, `src/lib.rs`) follow the crate `magika` 2.0.0-rc.1. The code that
runs the model (`src/model.rs`) is SpaceKnife's own.

SpaceKnife is not affiliated with Google, and Google does not endorse it.
