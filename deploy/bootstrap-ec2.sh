#!/usr/bin/env bash
set -euo pipefail

REPO_URL="${REPO_URL:-https://github.com/TanishqChamoli/Omniscope.git}"
APP_DIR="${APP_DIR:-/opt/omniscope}"

# EC2 user-data / cloud-init may run with an empty $USER under `set -u`.
USER="${USER:-$(id -un)}"

echo "🌍 Bootstrapping Omniscope on $(hostname)"

# Detect distribution
if [ -r /etc/os-release ]; then
  # shellcheck disable=SC1091
  . /etc/os-release
else
  echo "ERROR: /etc/os-release not found; cannot detect distribution." >&2
  exit 1
fi

DISTRO="${ID:-unknown}"
echo "🔎 Detected distribution: $DISTRO"

install_docker_debian() {
  echo "📦 Installing Docker (Debian/Ubuntu path)..."
  if ! command -v docker &>/dev/null; then
    curl -fsSL https://get.docker.com | sudo sh
    sudo usermod -aG docker "$USER"
  fi
  # Ensure git and the compose plugin are present
  sudo apt-get update
  sudo apt-get install -y git docker-compose-plugin
}

install_docker_amazon() {
  echo "📦 Installing Docker (Amazon Linux path)..."
  sudo yum update -y
  sudo yum install -y docker git
  sudo systemctl start docker
  sudo systemctl enable docker
  sudo usermod -aG docker "$USER"

  # Compose v2 plugin (Amazon Linux 2023 doesn't ship the apt-style docker-compose-plugin)
  if ! sudo docker compose version &>/dev/null; then
    echo "📦 Installing Docker Compose v2 plugin..."
    local arch compose_arch
    arch="$(uname -m)"
    case "$arch" in
      x86_64) compose_arch="x86_64" ;;
      aarch64 | arm64) compose_arch="aarch64" ;;
      *)
        echo "ERROR: Unsupported architecture for compose plugin: $arch" >&2
        exit 1
        ;;
    esac
    sudo mkdir -p /usr/local/lib/docker/cli-plugins
    sudo curl -fsSL "https://github.com/docker/compose/releases/latest/download/docker-compose-linux-${compose_arch}" \
      -o /usr/local/lib/docker/cli-plugins/docker-compose
    sudo chmod +x /usr/local/lib/docker/cli-plugins/docker-compose
  fi
}

case "$DISTRO" in
  ubuntu | debian)
    install_docker_debian
    ;;
  amzn)
    install_docker_amazon
    ;;
  *)
    echo "ERROR: Unsupported distro '$DISTRO'. Currently supported: ubuntu, debian, amzn (Amazon Linux). Open an issue or PR." >&2
    exit 1
    ;;
esac

# Verify docker and compose work (use sudo since group membership may not be active yet)
echo "🐳 Verifying Docker installation..."
sudo docker version >/dev/null
sudo docker compose version >/dev/null
echo "✅ Docker and Compose are working."

# Pick the docker command based on whether we can talk to the daemon WITHOUT sudo.
# Newly-added docker-group membership is NOT active in this shell session until the
# user logs out/in, so probe the socket directly rather than trusting group lists
# (id -nG reads /etc/group, which usermod updates immediately — misleading here).
if docker info &>/dev/null; then
  DC="docker"
else
  DC="sudo docker"
  echo ""
  echo "⚠️  You were added to the docker group. Either log out + back in, or run 'newgrp docker' before continuing."
  echo "    This script will use 'sudo docker' for the remaining steps so you can proceed now."
  echo ""
fi

# Clone or update repo
if [ ! -d "$APP_DIR" ]; then
  echo "📥 Cloning repository..."
  sudo mkdir -p "$APP_DIR"
  sudo chown "$USER:$USER" "$APP_DIR"
  git clone "$REPO_URL" "$APP_DIR"
else
  echo "🔄 Updating existing installation..."
  cd "$APP_DIR"
  git pull origin main
fi

cd "$APP_DIR"

# Create .env from template if missing
if [ ! -f .env ]; then
  cp .env.example.deploy .env
  echo ""
  echo "⚠️  Created .env file from template."
  echo "    Edit .env and set VITE_CESIUM_ION_TOKEN before continuing:"
  echo ""
  echo "    nano $APP_DIR/.env"
  echo ""
  echo "    Then run:"
  echo "    cd $APP_DIR && $DC compose up -d --build"
  exit 0
fi

# Build and start
echo "🐳 Building and starting containers..."
# shellcheck disable=SC2086  # $DC may be "sudo docker" — word splitting is intentional
$DC compose up -d --build

echo ""
echo "✅ Omniscope is starting up."
PUBLIC_IP="$(curl -fsS -m 5 ifconfig.me || echo '<your-ec2-ip>')"
echo "   Frontend: http://${PUBLIC_IP}/"
echo "   Health check (proxy): $DC compose exec proxy wget -qO- http://localhost:8787/health"
echo "   Logs: $DC compose logs -f"
