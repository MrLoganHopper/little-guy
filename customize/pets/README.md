# Pets

Each folder here is one pet. The active one is `pet.name` in `../settings.jsonc`.

A pet folder needs a `pet.json` and the images it lists. Only `idle` is
required; every other state falls back to a similar one if you haven't drawn
it yet, so you can start with a single image and add animations over time.

Quick start:

1. `python tools/new_pet.py my-pet` (copies Little Guy as a starting point)
2. Set `"pet": { "name": "my-pet" }` in `customize/settings.jsonc`
3. Right-click Little Guy > Customize > Preview pet animations
4. Replace images and save. The preview and the pet update by themselves.

Full guide: `docs/CUSTOMIZING.md`.
