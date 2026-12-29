# Magika

SpaceKnife contains parts of Google Magika (<https://github.com/google/magika>), Copyright Google
LLC, under the Apache License 2.0 (the file `LICENSE` in this folder, `crates/sk-identify/magika`).

- `standard_v3_3.bin`: the model `standard_v3_3`, from the crate `magika-tract-runtime` 0.0.2.
  **Changed by SpaceKnife**: its weights were rounded from 32-bit to 16-bit numbers, except the
  first two tensors (`convert.py`).
- `src/kinds.rs`: the names of the model's 214 types and their order, from the crate `magika`
  2.0.0-rc.1. **Changed by SpaceKnife**: each has a file class, a Chinese and an English name and a
  list of extensions of our own; about 200 further types were added.
- `src/lib.rs`: which bytes of a file make the model's input, as in the crate `magika`
  2.0.0-rc.1, written anew. How sure the model has to be follows rules of our own, stricter than
  Magika's.
- `tests/data/labels.txt` and `tests/data/official.bin`: what that crate says of our test files.

The code that runs the model (`src/model.rs`) and the signatures (`src/signatures.rs`) are
SpaceKnife's own. SpaceKnife is not affiliated with Google, and Google does not endorse it.
