#!/bin/sh
# Sends one out-of-range reading as if it came from a sensor, to show an alert live.
# Usage: ./scripts/demo-alert.sh [zone] [temperature]   e.g. ./scripts/demo-alert.sh freezer-1 -9.5
set -eu
ZONE="${1:-fridge-1}"
TEMP="${2:-9.5}"
case "$ZONE" in freezer*) TYPE=freezer ;; *) TYPE=fridge ;; esac
printf '{"sensor_id":"demo","zone_id":"%s","zone_type":"%s","temperature_c":%s}' "$ZONE" "$TYPE" "$TEMP" |
  docker compose exec -T mosquitto sh -c 'mosquitto_pub -u coldchain-sensor -P $MQTT_SENSOR_PASSWORD -q 1 -t coldchain/sensors/'"$ZONE"'/temperature -s'
echo "Sent $TEMP °C for $ZONE. The dashboard shows the alert within 5 seconds."
