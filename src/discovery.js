'use strict';

const dgram = require('dgram');
const { parseStringPromise } = require('xml2js');
const { getLogger } = require('./utils');

const MULTICAST_ADDR = '239.255.255.250';
const DISCOVERY_PORT = 3702;

/**
 * WS-Discovery singleton.
 *
 * A SINGLE UDP socket is shared across all virtual devices.
 * This is critical — binding port 3702 once prevents EADDRINUSE
 * when 6+ devices all try to join the same multicast group.
 *
 * Usage:
 *   discovery.register(uuid, deviceConfig);
 *   await discovery.start();
 */
class Discovery {
  constructor() {
    this.logger = getLogger();
    this.devices = new Map(); // uuid -> resolvedDeviceConfig
    this.socket = null;
    this.messageNo = 0;
  }

  /** Register a virtual device so it gets included in ProbeMatch responses. */
  register(uuid, deviceConfig) {
    this.devices.set(uuid, deviceConfig);
  }

  /** Remove a virtual device from discovery responses. */
  unregister(uuid) {
    this.devices.delete(uuid);
  }

  /** Start the shared UDP socket and join multicast on all device IPs. */
  start() {
    return new Promise((resolve, reject) => {
      this.socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });

      this.socket.on('error', (err) => {
        this.logger.error(`WS-Discovery socket error: ${err.message}`);
      });

      this.socket.on('message', (msg, remote) => {
        this._handleMessage(msg, remote).catch((err) => {
          this.logger.debug(`WS-Discovery message handling error: ${err.message}`);
        });
      });

      this.socket.bind(DISCOVERY_PORT, () => {
        // Join multicast group on every registered device's IP
        for (const [, dev] of this.devices) {
          if (dev.hostname) {
            try {
              this.socket.addMembership(MULTICAST_ADDR, dev.hostname);
              this.logger.debug(`WS-Discovery joined multicast on ${dev.hostname}`);
            } catch (err) {
              this.logger.warn(`Could not join multicast on ${dev.hostname}: ${err.message}`);
            }
          }
        }
        this.logger.info(`WS-Discovery listening on port ${DISCOVERY_PORT}`);
        resolve();
      });
    });
  }

  stop() {
    if (this.socket) {
      try { this.socket.close(); } catch (_) {}
      this.socket = null;
    }
  }

  // ── Internal ──────────────────────────────────────────────────────────────

  async _handleMessage(msg, remote) {
    let parsed;
    try {
      parsed = await parseStringPromise(msg.toString(), { explicitArray: false, ignoreAttrs: false });
    } catch {
      return; // ignore non-XML noise
    }

    // Navigate the envelope — handle both with and without namespace prefixes
    const envelope = parsed['s:Envelope'] || parsed['SOAP-ENV:Envelope'] || parsed['Envelope'];
    if (!envelope) return;

    const body = envelope['s:Body'] || envelope['SOAP-ENV:Body'] || envelope['Body'];
    if (!body) return;

    // Check for a WS-Discovery Probe
    const probe = body['d:Probe'] || body['wsd:Probe'] || body['Probe'];
    if (!probe) return;

    this.logger.debug(`WS-Discovery Probe from ${remote.address}:${remote.port}`);

    // Send a ProbeMatch for each registered device
    for (const [uuid, dev] of this.devices) {
      if (!dev.hostname) continue;
      this._sendProbeMatch(uuid, dev, remote);
    }
  }

  _sendProbeMatch(uuid, dev, remote) {
    const xAddr = `http://${dev.hostname}:${dev.ports.server}/onvif/device_service`;
    const name = encodeURIComponent(dev.name || 'Virtual Camera');

    const scopes = [
      'onvif://www.onvif.org/type/video_encoder',
      'onvif://www.onvif.org/type/audio_encoder',
      'onvif://www.onvif.org/hardware/Virtual-Camera',
      `onvif://www.onvif.org/name/${name}`,
      'onvif://www.onvif.org/Profile/Streaming',
    ].join(' ');

    this.messageNo += 1;

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<s:Envelope
  xmlns:s="http://www.w3.org/2003/05/soap-envelope"
  xmlns:a="http://schemas.xmlsoap.org/ws/2004/08/addressing"
  xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery"
  xmlns:dn="http://www.onvif.org/ver10/network/wsdl">
  <s:Header>
    <a:MessageID>urn:uuid:${uuid}-match-${this.messageNo}</a:MessageID>
    <a:To>http://schemas.xmlsoap.org/ws/2004/08/addressing/role/anonymous</a:To>
    <a:Action>http://schemas.xmlsoap.org/ws/2005/04/discovery/ProbeMatches</a:Action>
    <d:AppSequence MessageNumber="${this.messageNo}" InstanceId="1"/>
  </s:Header>
  <s:Body>
    <d:ProbeMatches>
      <d:ProbeMatch>
        <a:EndpointReference>
          <a:Address>urn:uuid:${uuid}</a:Address>
        </a:EndpointReference>
        <d:Types>dn:NetworkVideoTransmitter</d:Types>
        <d:Scopes>${scopes}</d:Scopes>
        <d:XAddrs>${xAddr}</d:XAddrs>
        <d:MetadataVersion>1</d:MetadataVersion>
      </d:ProbeMatch>
    </d:ProbeMatches>
  </s:Body>
</s:Envelope>`;

    const buf = Buffer.from(xml);
    this.socket.send(buf, 0, buf.length, remote.port, remote.address, (err) => {
      if (err) this.logger.warn(`Failed to send ProbeMatch to ${remote.address}: ${err.message}`);
      else this.logger.debug(`Sent ProbeMatch for ${dev.name} → ${remote.address}:${remote.port}`);
    });
  }
}

// Export a singleton — all modules share the same instance
module.exports = new Discovery();
