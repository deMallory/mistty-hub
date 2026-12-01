# Files

- [Build checks and install](build-and-install.md) - What scripts/build.py validates before every commit and CI run, how install.sh and scripts/install.py land plugins into Vibe's plugin folder, and the Node installer in installer/ that ships as the npm package mistty-hub.
- [Hooks and session lifecycle](hooks-and-lifecycle.md) - Which hooks Vibe 3.1.4 gives plugins, when they bind, the read-only plugin copy, and the PLUGIN_ROOT/PLUGIN_DATA contract.
- [The installer picker TUI](installer-picker.md)
- [Plugin layout and language twins](plugin-layout.md) - The plugins/<lang>/<name>/ folder contract, the javascript-twin rule, its extracted module folders, and how shared code is vendored into _shared/.
- [State and sandbox rules](state-and-sandbox.md) - Where plugin state may live, and how the mistty-sandbox hook wraps shell commands with a writable_paths config.
