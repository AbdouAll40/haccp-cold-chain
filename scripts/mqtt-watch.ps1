# Shows every MQTT message of the cold chain, logged in with the API account (read-only). Ctrl+C to stop.
docker compose exec mosquitto sh -c 'mosquitto_sub -u coldchain-api -P $MQTT_API_PASSWORD -t coldchain/# -v'
