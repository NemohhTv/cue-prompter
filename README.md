# Cue Prompter

A floating Windows teleprompter that follows your voice. Speech recognition runs on your own PC.

**[Download the installer](https://github.com/NemohhTv/cue-prompter-releases/releases/latest)**

- `main.js`, `preload.js`, `ui/`: the Electron app
- `engine/`: the voice engine (Python, faster-whisper). `tracker.py` works out where the reader is in the script
- `engine/parts.py`: the one-time download of the speech model and CUDA libraries

## Develop

`npm install`, then `npm start`. Needs Python 3.12 with the packages in `engine/requirements.txt`.

Tracking test: `cd engine && python test_tracking.py <16k mono wav> <word times json> [filler wav]`

## Release

1. Raise `version` in `package.json`, commit and push.
2. Set `GH_TOKEN` (`gh auth token`), then run `npm run release`. Build from a short folder path: the installer tool fails on very long ones.

The engine build must finish before packaging: close anything using `build/`, and never package after a failed engine build.

Installers go to the public repo [cue-prompter-releases](https://github.com/NemohhTv/cue-prompter-releases), which the app checks for updates.

## License

[MIT](LICENSE)
