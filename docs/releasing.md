# Building Macorant packages

Install dependencies with `npm --prefix app ci`. The build reads the bundled files
in `base/` and `app/site/`. Keep generated packages in `app/dist/`.

| Platform | Build | Outputs |
| --- | --- | --- |
| Apple Silicon | `CSC_IDENTITY_AUTO_DISCOVERY=false npm --prefix app run build:mac` | `app/dist/mac-arm64/Macorant.app` |
| Windows | `npm --prefix app run build` | `app/dist/Macorant.exe` and `Macorant-Setup.exe` |
| Linux x64 | From `app/`, run `npm exec -- electron-builder --linux dir --x64 --publish never` | `app/dist/linux-unpacked/` |

The Apple Silicon build is unsigned. The Windows installer and portable build use
`app/build/icon.ico`, and macOS uses `app/build/icon-1024.png`. All packaged builds use
the worker-enabled launcher.

For a future release, run the checks in [AGENTS.md](../AGENTS.md) and verify the
target platform builds. Test the installer, saved settings and the trainer, then
check two-client native multiplayer with real players. Update the version in
`app/package.json` and `app/package-lock.json` together and record the verified
scope and limitations in the changelog. Use the [Windows release workflow and
asset conventions](release-updates.md) for update-compatible installers. The
manually dispatched preview workflows package a specified source commit.
