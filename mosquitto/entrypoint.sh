#!/bin/sh
# Builds the broker password file from the passwords in .env, then starts Mosquitto.
# The file only lives inside the container: passwords never end up in the repository.
set -eu

: "${MQTT_API_PASSWORD:?MQTT_API_PASSWORD is missing, add it to .env}"
: "${MQTT_SENSOR_PASSWORD:?MQTT_SENSOR_PASSWORD is missing, add it to .env}"

AUTH=/mosquitto/auth
mkdir -p "$AUTH"
rm -f "$AUTH/passwd"
touch "$AUTH/passwd"
chmod 0600 "$AUTH/passwd"
mosquitto_passwd -b "$AUTH/passwd" coldchain-api "$MQTT_API_PASSWORD"
mosquitto_passwd -b "$AUTH/passwd" coldchain-sensor "$MQTT_SENSOR_PASSWORD"
cp /mosquitto/config/acl "$AUTH/acl"
chown -R mosquitto:mosquitto "$AUTH"
chmod 0700 "$AUTH"
chmod 0600 "$AUTH/acl"

exec /docker-entrypoint.sh mosquitto -c /mosquitto/config/mosquitto.conf
