#!/bin/bash
set -eu
cd "$(dirname "$0")"
python3 scripts/bundle.py
