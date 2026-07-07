#!/usr/bin/env bash
# NEXUS Terminal — Fedora workstation bootstrap
#
# Run from the NEXUS repository root:
#   bash scripts/setup-fedora.sh
#
# Optional flags:
#   --with-ollama          Install/start Ollama if it is not present.
#   --with-models          Pull NEXUS's recommended local models.
#   --build-rpm            Build the RPM after the development checks pass.
#   --skip-system-update   Do not run `dnf upgrade --refresh`.
#
# This script installs development dependencies and project packages.
# It never stores credentials or GitHub tokens in this repository.

set -Eeuo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
INSTALL_OLLAMA="ask"
PULL_MODELS="ask"
BUILD_RPM="false"
SKIP_SYSTEM_UPDATE="false"

usage() {
  cat <<'USAGE'
Usage:
  bash scripts/setup-fedora.sh [options]

Options:
  --with-ollama          Install/start Ollama if needed.
  --with-models          Pull llama3.2:1b, llama3.2:3b, and qwen2.5-coder:7b.
  --build-rpm            Run `npm run tauri build` after checks.
  --skip-system-update   Skip `sudo dnf upgrade --refresh`.
  -h, --help             Show this help.
USAGE
}

log() {
  printf '\n\033[1;36m[NEXUS SETUP]\033[0m %s\n' "$*"
}

warn() {
  printf '\n\033[1;33m[NEXUS SETUP]\033[0m %s\n' "$*" >&2
}

fail() {
  printf '\n\033[1;31m[NEXUS SETUP]\033[0m %s\n' "$*" >&2
  exit 1
}

ask_yes_no() {
  local prompt="$1"
  local response=""
  read -r -p "$prompt [y/N]: " response
  [[ "$response" =~ ^[Yy]([Ee][Ss])?$ ]]
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --with-ollama)
      INSTALL_OLLAMA="yes"
      ;;
    --with-models)
      INSTALL_OLLAMA="yes"
      PULL_MODELS="yes"
      ;;
    --build-rpm)
      BUILD_RPM="true"
      ;;
    --skip-system-update)
      SKIP_SYSTEM_UPDATE="true"
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      fail "Unknown option: $1"
      ;;
  esac
  shift
done

[[ -f "$PROJECT_DIR/package.json" ]] || fail "Run this script from the NEXUS project checkout. package.json was not found."
[[ -f "$PROJECT_DIR/src-tauri/Cargo.toml" ]] || fail "src-tauri/Cargo.toml was not found."

if [[ -r /etc/os-release ]]; then
  # shellcheck disable=SC1091
  source /etc/os-release
else
  fail "Cannot identify this Linux distribution."
fi

if [[ "${ID:-}" != "fedora" ]]; then
  fail "This bootstrap targets Fedora. Detected: ${PRETTY_NAME:-unknown Linux}."
fi

log "Project: $PROJECT_DIR"
log "Checking sudo access"
sudo -v

if [[ "$SKIP_SYSTEM_UPDATE" != "true" ]]; then
  log "Refreshing Fedora packages"
  sudo dnf upgrade --refresh -y
fi

log "Installing Fedora, Tauri, Git, Node, Rust, and terminal dependencies"
sudo dnf install -y \
  git \
  gh \
  nodejs \
  npm \
  rustup \
  fish \
  btop \
  curl \
  wget \
  file \
  openssl-devel \
  webkit2gtk4.1-devel \
  libappindicator-gtk3-devel \
  librsvg2-devel \
  libxdo-devel \
  pkgconf-pkg-config \
  rpm-build

# Tauri's Fedora prerequisites include the C development group.
sudo dnf group install -y "c-development" || \
  sudo dnf install -y gcc gcc-c++ make

log "Configuring the stable Rust toolchain"
rustup toolchain install stable
rustup default stable
export PATH="$HOME/.cargo/bin:$PATH"

command -v cargo >/dev/null || fail "Cargo is not available after Rust setup."
command -v node >/dev/null || fail "Node.js is not installed."
command -v npm >/dev/null || fail "npm is not installed."
command -v fish >/dev/null || fail "Fish is not installed. NEXUS currently starts Fish by default."

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if (( NODE_MAJOR < 20 )); then
  fail "NEXUS needs Node.js 20 or newer. Found: $(node --version)"
fi

log "Versions"
git --version
node --version
npm --version
cargo --version
rustc --version
fish --version

cd "$PROJECT_DIR"

log "Installing JavaScript dependencies"
if [[ -f package-lock.json ]]; then
  npm ci
else
  warn "package-lock.json was not found; using npm install instead."
  npm install
fi

log "Fetching and checking Rust dependencies"
cargo fetch --manifest-path src-tauri/Cargo.toml
cargo check --manifest-path src-tauri/Cargo.toml

log "Building the frontend"
npm run build

install_ollama() {
  if command -v ollama >/dev/null; then
    log "Ollama is already installed: $(ollama --version)"
  else
    log "Installing Ollama from its official Linux installer"
    local installer
    installer="$(mktemp)"
    trap 'rm -f "$installer"' RETURN

    curl --fail --location --silent --show-error \
      https://ollama.com/install.sh \
      -o "$installer"

    sh "$installer"
    rm -f "$installer"
    trap - RETURN
  fi

  if systemctl list-unit-files --type=service 2>/dev/null | grep -q '^ollama\.service'; then
    log "Starting Ollama system service"
    sudo systemctl enable --now ollama
  else
    warn "No ollama.service unit was detected. Start Ollama manually with: ollama serve"
  fi

  if curl --fail --silent http://127.0.0.1:11434/api/tags >/dev/null; then
    log "Local Ollama API is responding"
  else
    warn "Ollama is installed, but the local API did not respond yet."
    warn "Run: sudo systemctl status ollama"
  fi
}

pull_nexus_models() {
  command -v ollama >/dev/null || fail "Ollama must be installed before pulling models."

  log "Pulling NEXUS quick-help model: llama3.2:1b"
  ollama pull llama3.2:1b

  log "Pulling NEXUS conversation model: llama3.2:3b"
  ollama pull llama3.2:3b

  log "Pulling NEXUS coding model: qwen2.5-coder:7b"
  ollama pull qwen2.5-coder:7b

  log "Installed local models"
  ollama list
}

if [[ "$INSTALL_OLLAMA" == "yes" ]] || \
   { [[ "$INSTALL_OLLAMA" == "ask" ]] && ask_yes_no "Install or verify Ollama for local ATLAS AI?"; }; then
  install_ollama

  if [[ "$PULL_MODELS" == "yes" ]] || \
     { [[ "$PULL_MODELS" == "ask" ]] && ask_yes_no "Pull the three recommended NEXUS models? This can download several GB."; }; then
    pull_nexus_models
  fi
fi

if [[ "$BUILD_RPM" == "true" ]]; then
  log "Building the NEXUS RPM"
  npm run tauri build
fi

log "Setup complete."
printf '\nNext commands:\n'
printf '  cd "%s"\n' "$PROJECT_DIR"
printf '  npm run tauri dev\n'
printf '  # Optional RPM build: npm run tauri build\n'
