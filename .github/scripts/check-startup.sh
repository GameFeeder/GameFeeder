#!/usr/bin/env bash
# Starts the given Docker image with the example config and checks that the bot comes up.
set -euo pipefail

IMAGE="$1"
CONTAINER="gamefeeder-startup-check"
TIMEOUT=60

docker run --detach --name "$CONTAINER" \
  --volume "$PWD/config/api_config.example.json:/app/config/api_config.json" \
  --volume "$PWD/config/updater_config.example.json:/app/config/updater_config.json" \
  --volume "$PWD/data:/app/data" \
  "$IMAGE"
trap 'docker rm --force "$CONTAINER" >/dev/null' EXIT

for ((i = 0; i < TIMEOUT; i++)); do
  logs="$(docker logs "$CONTAINER" 2>&1)"
  if [[ "$(docker inspect --format '{{.State.Running}}' "$CONTAINER")" != "true" ]]; then
    echo "$logs"
    echo "The bot stopped right after its start."
    exit 1
  fi
  # Logged by the last step of the startup, for each updater
  if [[ "$logs" == *"steam updater"* ]]; then
    echo "$logs"
    echo "The bot started successfully."
    exit 0
  fi
  sleep 1
done

echo "$logs"
echo "The bot did not start within $TIMEOUT seconds."
exit 1
