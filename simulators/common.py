"""Shared helpers for the simulators (see docs/mqtt.md for the message format)."""
import json
import os
import random
import time
from datetime import datetime, timezone

import paho.mqtt.client as mqtt

MQTT_HOST = os.getenv("MQTT_HOST", "localhost")
MQTT_PORT = int(os.getenv("MQTT_PORT", "1883"))
# Broker account of the sensors (write-only on coldchain/#, see mosquitto/config/acl).
MQTT_USERNAME = os.getenv("MQTT_USERNAME", "")
MQTT_PASSWORD = os.getenv("MQTT_PASSWORD", "")
INTERVAL = float(os.getenv("SENSOR_INTERVAL", "5"))
# Chance per reading that an incident starts (door left open, power cut).
ANOMALY_RATE = float(os.getenv("ANOMALY_RATE", "0.006"))

# Target temperature and HACCP limit per zone type (°C)
ZONES = {
    "fridge": {"target": 2.5, "noise": 0.15},
    "freezer": {"target": -21.0, "noise": 0.3},
}


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def connect(client_id: str, status_topic: str) -> mqtt.Client:
    """Connect with retry. Publishes a retained 'online' status, and the broker
    publishes 'offline' (last will) if the simulator dies."""
    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=client_id)
    client.will_set(status_topic, json.dumps({"status": "offline"}), qos=1, retain=True)
    if MQTT_USERNAME:
        client.username_pw_set(MQTT_USERNAME, MQTT_PASSWORD)

    def on_connect(c, userdata, flags, reason_code, properties):
        if reason_code.is_failure:
            print(f"[{client_id}] connection refused by {MQTT_HOST}:{MQTT_PORT} ({reason_code})", flush=True)
            return
        print(f"[{client_id}] connected to {MQTT_HOST}:{MQTT_PORT} ({reason_code})")
        c.publish(status_topic, json.dumps({"status": "online", "ts": now_iso()}), qos=1, retain=True)

    client.on_connect = on_connect
    while True:
        try:
            client.connect(MQTT_HOST, MQTT_PORT, keepalive=30)
            break
        except OSError as e:
            print(f"[{client_id}] broker not reachable ({e}), retrying in 3s")
            time.sleep(3)
    client.loop_start()
    return client


class Thermometer:
    """Random walk around the target temperature, with occasional anomalies
    (door left open, power loss) so the alert rules have something to catch."""

    def __init__(self, zone_type: str, anomaly_rate: float = ANOMALY_RATE):
        cfg = ZONES[zone_type]
        self.target = cfg["target"]
        self.noise = cfg["noise"]
        self.temp = self.target
        self.anomaly_rate = anomaly_rate
        self.anomaly_left = 0

    def read(self) -> float:
        if self.anomaly_left == 0 and random.random() < self.anomaly_rate:
            self.anomaly_left = random.randint(5, 12)
        if self.anomaly_left > 0:
            self.temp += random.uniform(0.5, 1.2)  # warming up
            self.anomaly_left -= 1
        else:
            self.temp += (self.target - self.temp) * 0.3  # back toward target
        self.temp += random.gauss(0, self.noise)
        return round(self.temp, 2)
