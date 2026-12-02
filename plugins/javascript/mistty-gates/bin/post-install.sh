#!/bin/sh
# Runs once after install.py copies the plugin: links the approve shim onto
# PATH. A failure warns and does not fail the install.
mkdir -p "$HOME/.local/bin"
ln -sf "$(pwd)/bin/approve" "$HOME/.local/bin/approve"
