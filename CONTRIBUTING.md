# Contributing to Herdr Kit

Start with a small issue or a change to one workflow. Describe the task you were doing, what you expected and what happened. Include your macOS version, architecture, Herdr version, Kit version and the affected feature. Remove personal paths, agent transcripts, account information and note content.

## Develop locally

For shell and menu settings, terminal identity checks and cross-Mac handoffs, see the [Mac development guide](docs/development.md).

Use a feature branch. Run `./herdr-kit dev start` once for [live reload](docs/development.md#live-reload). Keep VERSION at the published version until an explicit release request. Never install or tag each edit. Run `bash tests/check.sh` for portable tests. On a Mac with Herdr installed, run `bash tests/smoke-macos.sh` to exercise installation and cleanup in an isolated home. See [macOS validation](docs/validation.md) for what the smoke test covers.

For native UI changes, use the existing Herdr controls. Check keyboard navigation, focus, a narrow panel and a missing optional dependency. Include a cropped preview with sample data. For installer changes, test both a clean install and an existing customization. Preserve unrelated files and include a rollback check.

## Preview the site

Run `python3 -m http.server 8000 --bind 127.0.0.1 --directory site` and visit [localhost](http://127.0.0.1:8000/). Use relative URLs so the site works under the GitHub Pages project path. Check phone and desktop widths, keyboard controls and reduced motion. Use original or appropriately licensed assets.

## Submit a change

Keep the diff focused. Include the checks you ran and anything you could not verify. Update the relevant documentation. Keep signing keys, personal settings and local data out of the repository. Maintainers handle version numbers and signed releases.
