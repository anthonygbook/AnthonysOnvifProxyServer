# ONVIF Proxy Server

Exposes channels from a multi-channel NVR/DVR as individual virtual ONVIF cameras. Each virtual camera gets its own IP address via MacVLAN, so clients like **Unifi Protect** see them as completely independent devices.

## How it works

```
Unifi Protect  ──ONVIF/SOAP──▶  Virtual Device (MacVLAN IP)  ──TCP proxy──▶  Source NVR
               ──RTSP──────────▶  RTSP Proxy (MacVLAN IP)    ──TCP proxy──▶  Source NVR
               ──WS-Discovery──▶  UDP multicast (shared socket)
```

- **WS-Discovery** — single UDP socket on port 3702 announces all virtual cameras
- **ONVIF SOAP** — Device + Media services (Profile S) served per camera
- **RTSP proxy** — plain TCP proxy forwards stream traffic to the source NVR

---

## Requirements

- **Node.js 18–22** (Node 23+ breaks some dependencies)
- **Ubuntu server** with a NIC that supports MacVLAN
- **Source NVR** accessible over the network with ONVIF + RTSP enabled
- Stream profiles must be **H.264** (Unifi Protect does not support H.265 or MJPEG)

---

## Ubuntu Server Setup

### 1 — Create MacVLAN interfaces (one per camera)

Replace `eth0` with your actual interface name (`ip link` to find it).

```bash
# Create interfaces
sudo ip link add onvif-cam1 link eth0 address a2:a2:a2:a2:a2:01 type macvlan mode bridge
sudo ip link add onvif-cam2 link eth0 address a2:a2:a2:a2:a2:02 type macvlan mode bridge
# ... repeat for each camera

# Bring them up and get DHCP addresses
sudo ip link set onvif-cam1 up && sudo dhclient onvif-cam1
sudo ip link set onvif-cam2 up && sudo dhclient onvif-cam2
```

### 2 — Persist with Netplan

Create `/etc/netplan/60-onvif-macvlans.yaml`:

```yaml
network:
  version: 2
  ethernets:
    onvif-cam1:
      match:
        macaddress: "a2:a2:a2:a2:a2:01"
      dhcp4: true
      set-name: onvif-cam1
    onvif-cam2:
      match:
        macaddress: "a2:a2:a2:a2:a2:02"
      dhcp4: true
      set-name: onvif-cam2
    # ... repeat for each camera
```

Then apply:

```bash
sudo netplan apply
```

### 3 — Fix ARP conflicts

Without this, all cameras resolve to the same MAC and show the same stream:

```bash
sudo sysctl -w net.ipv4.conf.all.arp_ignore=1
sudo sysctl -w net.ipv4.conf.all.arp_announce=2
```

Persist in `/etc/sysctl.d/99-onvif.conf`:

```
net.ipv4.conf.all.arp_ignore=1
net.ipv4.conf.all.arp_announce=2
```

### 4 — Install Node.js

```bash
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs
```

---

## Installation

```bash
git clone <repo-url> onvif-proxy
cd onvif-proxy
npm install
```

---

## Configuration

```bash
cp config/config.example.yaml config/config.yaml
```

Edit `config/config.yaml` with your NVR details and camera channels. See [config/config.example.yaml](config/config.example.yaml) for full documentation of every field.

**Or auto-generate from your NVR:**

```bash
node main.js --create-config
```

This connects to the NVR over ONVIF, discovers all channels and stream profiles, and writes a `config.yaml` template.

---

## Running

```bash
# Normal run
node main.js config/config.yaml

# With debug logging
node main.js --debug config/config.yaml
```

---

## Systemd Service (run on boot)

Create `/etc/systemd/system/onvif-proxy.service`:

```ini
[Unit]
Description=ONVIF Proxy Server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=YOUR_USERNAME
WorkingDirectory=/home/YOUR_USERNAME/onvif-proxy
ExecStart=/usr/bin/node main.js config/config.yaml
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
```

Enable and start:

```bash
sudo systemctl daemon-reload
sudo systemctl enable onvif-proxy
sudo systemctl start onvif-proxy
sudo systemctl status onvif-proxy
```

---

## Unifi Protect Integration

1. In Protect → **Add Device → Third-party Camera → ONVIF**
2. Enter the MacVLAN IP and port (default `8080`) for any camera
3. Enter any username/password (the proxy accepts all credentials — authentication is handled transparently to the NVR)
4. Repeat for each camera

Cameras are also auto-discovered via WS-Discovery — they should appear in Protect's adoption queue automatically.

---

## Adding More Cameras

Each new camera requires a new MacVLAN interface on the server and a new entry in `config/config.yaml`.

### Step 1 — Create a new MacVLAN interface

Increment the MAC suffix and interface name for each new camera:

```bash
sudo ip link add onvif-cam6 link eth0 address a2:a2:a2:a2:a2:06 type macvlan mode bridge
sudo ip link set onvif-cam6 up && sudo dhclient onvif-cam6

# Verify it got an IP address
ip addr show onvif-cam6
```

Then add it to `/etc/netplan/60-onvif-macvlans.yaml` so it persists across reboots:

```yaml
    onvif-cam6:
      match:
        macaddress: "a2:a2:a2:a2:a2:06"
      dhcp4: true
      set-name: onvif-cam6
```

```bash
sudo netplan apply
```

### Step 2 — Generate a unique UUID

```bash
node -e "console.log(require('crypto').randomUUID())"
```

### Step 3 — Add the device to config/config.yaml

```yaml
- name: "Camera 6"
  uuid: "paste-uuid-from-step-2-here"
  mac: "a2:a2:a2:a2:a2:06"        # must match the MacVLAN interface
  ports:
    server: 8090                    # must be unique across all devices
    rtsp: 8565                      # must be unique across all devices
  channel:
    profileToken: "profile_6_h264" # profile token from your NVR
    rtspPath: "/path/to/stream"    # RTSP path on the NVR for this channel
  highQuality:
    width: 1920
    height: 1080
    framerate: 30
    bitrate: 8192
    quality: 4
```

**Don't know the RTSP path?** Run `node main.js --create-config` — it connects to your NVR over ONVIF, lists every available channel and profile token, and generates a config template automatically.

### Step 4 — Restart the proxy

```bash
cd ~/onvif-proxy
pkill -f "node main.js"
nohup node main.js config/config.yaml > /tmp/onvif.log 2>&1 &
```

The new camera will appear in Unifi Protect's adoption queue within a few seconds via WS-Discovery.

---

## Troubleshooting

| Symptom | Likely cause |
|---------|-------------|
| Cameras not discovered by Protect | MacVLAN interfaces not up, or ARP fix not applied |
| "Invalid credentials" during adoption | Proxy not running, or RTSP path in config is wrong |
| Live view shows offline after adoption | RTSP proxy not reaching NVR — check `source.host` and `source.rtspPort` in config |
| All cameras show same stream | ARP conflict — apply the `arp_ignore`/`arp_announce` sysctl fix |
| Node.js errors on startup | Using Node 23+ — downgrade to Node 18–22 |

---

## Project Structure

```
├── main.js                  # Entry point — CLI args, startup
├── config/
│   ├── config.example.yaml  # Documented config template
│   └── config.yaml          # Your config (gitignored)
├── src/
│   ├── config-loader.js     # Parse and validate config YAML
│   ├── config-creator.js    # --create-config wizard
│   ├── device-manager.js    # Orchestrate all virtual devices
│   ├── virtual-device.js    # One virtual camera (HTTP + SOAP + RTSP)
│   ├── soap-services.js     # ONVIF Device + Media SOAP handlers
│   ├── discovery.js         # WS-Discovery UDP multicast singleton
│   ├── rtsp-proxy.js        # TCP proxy: MacVLAN port → NVR RTSP
│   └── utils.js             # Logger, MAC→IP lookup, time helpers
└── wsdl/
    ├── device_service.wsdl
    └── media_service.wsdl
```
