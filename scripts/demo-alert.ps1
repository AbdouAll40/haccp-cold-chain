# Sends one out-of-range reading as if it came from a sensor, to show an alert live.
# Usage: .\scripts\demo-alert.ps1 [-Zone freezer-1] [-Temperature -9.5]
param([string]$Zone = "fridge-1", [double]$Temperature = 9.5)
$type = if ($Zone -like "freezer*") { "freezer" } else { "fridge" }
$t = $Temperature.ToString([System.Globalization.CultureInfo]::InvariantCulture)
$json = '{"sensor_id":"demo","zone_id":"' + $Zone + '","zone_type":"' + $type + '","temperature_c":' + $t + '}'
$json | docker compose exec -T mosquitto sh -c "mosquitto_pub -u coldchain-sensor -P `$MQTT_SENSOR_PASSWORD -q 1 -t coldchain/sensors/$Zone/temperature -s"
Write-Host "Sent $t C for $Zone. The dashboard shows the alert within 5 seconds."
