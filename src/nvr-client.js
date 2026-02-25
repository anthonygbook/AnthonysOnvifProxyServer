'use strict';

const { Cam } = require('onvif');
const { getLogger } = require('./utils');

/**
 * Wraps the agsh/onvif Cam class with promise-based methods and
 * sensible defaults for NVR connections.
 */
class NvrClient {
  constructor(sourceConfig) {
    this.config = sourceConfig;
    this.logger = getLogger();
    this.cam = null;
  }

  connect() {
    return new Promise((resolve, reject) => {
      this.cam = new Cam(
        {
          hostname: this.config.host,
          port: this.config.port,
          username: this.config.username,
          password: this.config.password,
          path: this.config.onvifPath,
          timeout: 10000,
          // preserveAddress: true prevents the NVR from redirecting us to its
          // internal/private hostname in the SOAP response XAddrs
          preserveAddress: true,
        },
        (err) => {
          if (err) {
            reject(new Error(`Failed to connect to NVR at ${this.config.host}: ${err.message || err}`));
          } else {
            this.logger.info(`Connected to NVR at ${this.config.host}:${this.config.port}`);
            resolve();
          }
        }
      );
    });
  }

  /**
   * Returns an array of profile objects from the NVR.
   * Each element: { token, name, resolution, framerate, bitrate, encoding }
   */
  getProfiles() {
    return new Promise((resolve, reject) => {
      this.cam.getProfiles((err, profiles) => {
        if (err) return reject(new Error(`GetProfiles failed: ${err.message || err}`));

        const parsed = profiles.map((p) => {
          const vec = p.videoEncoderConfiguration;
          return {
            token: p.$.token,
            name: p.name,
            encoding: vec?.encoding ?? 'H264',
            width: vec?.resolution?.width ?? 1920,
            height: vec?.resolution?.height ?? 1080,
            framerate: vec?.rateControl?.frameRateLimit ?? 15,
            bitrate: vec?.rateControl?.bitrateLimit ?? 2048,
            quality: vec?.quality ?? 4,
          };
        });

        this.logger.debug(`GetProfiles: ${parsed.length} profile(s)`);
        resolve(parsed);
      });
    });
  }

  /**
   * Returns the RTSP URI string for a given profile token.
   * The URI is suitable for use directly (credentials in URL if needed).
   */
  getStreamUri(profileToken) {
    return new Promise((resolve, reject) => {
      this.cam.getStreamUri({ protocol: 'RTSP', profileToken }, (err, stream) => {
        if (err) return reject(new Error(`GetStreamUri failed for ${profileToken}: ${err.message || err}`));
        resolve(stream.uri);
      });
    });
  }

  /**
   * Returns the snapshot URI for a given profile token.
   */
  getSnapshotUri(profileToken) {
    return new Promise((resolve, reject) => {
      this.cam.getSnapshotUri({ profileToken }, (err, snap) => {
        if (err) return reject(new Error(`GetSnapshotUri failed for ${profileToken}: ${err.message || err}`));
        resolve(snap.uri);
      });
    });
  }

  /**
   * Disconnect / cleanup. The onvif package doesn't have an explicit close,
   * but we null out the cam reference.
   */
  disconnect() {
    this.cam = null;
  }
}

module.exports = NvrClient;
