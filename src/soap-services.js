'use strict';

const { isDst, getUtcOffset, getLogger } = require('./utils');

/**
 * Build the nested SOAP service object consumed by soap.listen().
 * Implements ONVIF Profile S: Device Service + Media Service.
 *
 * The top-level keys MUST match the WSDL service/port names exactly:
 *   DeviceService → DevicePort  (from devicemgmt.wsdl)
 *   MediaService  → MediaPort   (from media.wsdl)
 *
 * @param {object} dev    - A single resolved device config entry
 * @param {object} source - The source NVR config
 */
function buildSoapServices(dev, source) {
  const logger = getLogger();
  const ip = dev.hostname;
  const serverPort = dev.ports.server;
  const rtspPort = dev.ports.rtsp;

  // The effective output quality — transcoded dimensions when transcoding is on,
  // otherwise the raw high-quality dimensions.  ALL SOAP resolution fields must
  // agree with this so Protect (and other NVR clients) size their display buffer
  // consistently.
  const effectiveQuality = dev.transcodingQuality || dev.highQuality;

  // profiles = array of plain MediaProfile objects (no private fields)
  // rtspUris = map of profileToken → RTSP URI (kept out of SOAP serialization)
  const { profiles, rtspUris } = buildProfiles(dev, source, ip, rtspPort);

  /**
   * Wraps a service port object so any method Protect calls that we haven't
   * explicitly implemented gets logged (instead of returning a SOAP fault) and
   * returns an empty object.  A SOAP fault for an unrecognised method causes
   * Protect to abort onboarding entirely; an empty-but-valid response lets it
   * continue and tells us which method we still need to add.
   */
  function catchAll(port, serviceName) {
    return new Proxy(port, {
      get(target, prop) {
        if (prop in target) return target[prop];
        if (typeof prop === 'string' && prop !== 'then') {
          return (args) => {
            logger.warn(`[SOAP] ${dev.name} ${serviceName} — UNHANDLED method "${prop}" (returning empty)`);
            return {};
          };
        }
        return undefined;
      },
    });
  }

  // ── Device Service ────────────────────────────────────────────────────────
  const DeviceService = {
    DeviceService: {
      DevicePort: catchAll({

        GetSystemDateAndTime(args) {
          logger.info(`[SOAP] ${dev.name} GetSystemDateAndTime`);
          const now = new Date();
          return {
            SystemDateAndTime: {
              DateTimeType: 'NTP',
              DaylightSavings: isDst(),
              TimeZone: { TZ: getUtcOffset() },
              UTCDateTime: {
                Time: {
                  Hour: now.getUTCHours(),
                  Minute: now.getUTCMinutes(),
                  Second: now.getUTCSeconds(),
                },
                Date: {
                  Year: now.getUTCFullYear(),
                  Month: now.getUTCMonth() + 1,
                  Day: now.getUTCDate(),
                },
              },
            },
          };
        },

        GetCapabilities(args) {
          logger.info(`[SOAP] ${dev.name} GetCapabilities`);
          const base = `http://${ip}:${serverPort}`;
          return {
            Capabilities: {
              Analytics: { XAddr: `${base}/onvif/analytics`, RuleSupport: false, AnalyticsModuleSupport: false },
              Device: { XAddr: `${base}/onvif/device_service`, Network: { IPFilter: false, ZeroConfiguration: false, IPVersion6: false, DynDNS: false }, System: { DiscoveryResolve: false, DiscoveryBye: false, RemoteDiscovery: false, SystemBackup: false, SystemLogging: false, FirmwareUpgrade: false }, IO: { InputConnectors: 0, RelayOutputs: 0 }, Security: { TLS1_1: false, TLS1_2: false, OnboardKeyGeneration: false, AccessPolicyConfig: false, X509Token: false, SAMLToken: false, KerberosToken: false, RELToken: false } },
              Events: { XAddr: `${base}/onvif/event_service`, WSSubscriptionPolicySupport: false, WSPullPointSupport: false, WSPausableSubscriptionManagerInterfaceSupport: false },
              Imaging: { XAddr: `${base}/onvif/imaging` },
              Media: { XAddr: `${base}/onvif/media_service`, StreamingCapabilities: { RTPMulticast: false, RTP_TCP: true, RTP_RTSP_TCP: true }, SnapshotUri: true, Rotation: false, VideoSourceMode: false, OSD: false },
              PTZ: { XAddr: `${base}/onvif/ptz` },
            },
          };
        },

        GetServices(args) {
          logger.info(`[SOAP] ${dev.name} GetServices`);
          const base = `http://${ip}:${serverPort}`;
          return {
            Service: [
              {
                Namespace: 'http://www.onvif.org/ver10/device/wsdl',
                XAddr: `${base}/onvif/device_service`,
                Version: { Major: 2, Minor: 6 },
              },
              {
                Namespace: 'http://www.onvif.org/ver10/media/wsdl',
                XAddr: `${base}/onvif/media_service`,
                Version: { Major: 2, Minor: 6 },
              },
            ],
          };
        },

        GetDeviceInformation(args) {
          logger.info(`[SOAP] ${dev.name} GetDeviceInformation`);
          return {
            Manufacturer: 'ONVIF-Proxy',
            Model: dev.name || 'Virtual Camera',
            FirmwareVersion: '1.0.0',
            SerialNumber: dev.uuid,
            HardwareId: dev.mac,
          };
        },

        GetScopes(args) {
          logger.info(`[SOAP] ${dev.name} GetScopes`);
          const name = encodeURIComponent(dev.name || 'Virtual Camera');
          return {
            Scopes: [
              { ScopeDef: 'Fixed', ScopeItem: 'onvif://www.onvif.org/type/video_encoder' },
              { ScopeDef: 'Fixed', ScopeItem: 'onvif://www.onvif.org/type/audio_encoder' },
              { ScopeDef: 'Fixed', ScopeItem: 'onvif://www.onvif.org/hardware/Virtual-Camera' },
              { ScopeDef: 'Fixed', ScopeItem: `onvif://www.onvif.org/name/${name}` },
              { ScopeDef: 'Fixed', ScopeItem: 'onvif://www.onvif.org/Profile/Streaming' },
            ],
          };
        },

        GetServiceCapabilities(args) {
          logger.info(`[SOAP] ${dev.name} GetServiceCapabilities (Device)`);
          return {
            Capabilities: {
              $: {
                DiscoveryBye: false,
                DiscoveryResolve: false,
                FirmwareUpgrade: false,
                HttpFirmwareUpgrade: false,
                HttpSupportInformation: false,
                HttpSystemBackup: false,
                HttpSystemLogging: false,
                RemoteDiscovery: false,
                SystemBackup: false,
              },
              Network: {
                $: {
                  DHCPv6: false,
                  Dot11Configuration: false,
                  Dot1XConfigurations: 0,
                  DynDNS: false,
                  IPFilter: false,
                  IPVersion6: false,
                  ZeroConfiguration: false,
                },
              },
              Security: {
                $: {
                  AccessPolicyConfig: false,
                  DefaultAccessPolicy: false,
                  Dot1X: false,
                  HttpDigest: true,
                  KerberosToken: false,
                  OnboardKeyGeneration: false,
                  RELToken: false,
                  RemoteUserHandling: false,
                  SAMLToken: false,
                  TLS1_0: false,
                  TLS1_1: false,
                  TLS1_2: false,
                  UsernameToken: true,
                  X509Token: false,
                },
              },
            },
          };
        },

      }, 'Device'),
    },
  };

  // ── Media Service ─────────────────────────────────────────────────────────
  const MediaService = {
    MediaService: {
      MediaPort: catchAll({

        GetProfiles(args) {
          logger.info(`[SOAP] ${dev.name} GetProfiles`);
          return { Profiles: profiles };
        },

        GetProfile(args) {
          const token = args?.ProfileToken;
          logger.info(`[SOAP] ${dev.name} GetProfile token=${token}`);
          const found = profiles.find((p) => p.$.token === token);
          if (!found) {
            logger.warn(`GetProfile: unknown token "${token}"`);
            return { Profile: profiles[0] };
          }
          return { Profile: found };
        },

        GetVideoSources(args) {
          logger.info(`[SOAP] ${dev.name} GetVideoSources`);
          return {
            VideoSources: [
              {
                attributes: { token: 'VideoSource_0' },
                Framerate: effectiveQuality.framerate,
                Resolution: {
                  Width: effectiveQuality.width,
                  Height: effectiveQuality.height,
                },
              },
            ],
          };
        },

        GetVideoSourceConfigurations(args) {
          logger.info(`[SOAP] ${dev.name} GetVideoSourceConfigurations`);
          return {
            Configurations: [
              {
                attributes: { token: 'VideoSourceConfig_0' },
                Name: 'VideoSourceConfig_0',
                UseCount: profiles.length,
                SourceToken: 'VideoSource_0',
                Bounds: { attributes: { x: 0, y: 0, width: effectiveQuality.width, height: effectiveQuality.height } },
              },
            ],
          };
        },

        GetVideoEncoderConfigurations(args) {
          logger.info(`[SOAP] ${dev.name} GetVideoEncoderConfigurations`);
          return { Configurations: profiles.map((p) => p.VideoEncoderConfiguration) };
        },

        GetVideoEncoderConfigurationOptions(args) {
          logger.info(`[SOAP] ${dev.name} GetVideoEncoderConfigurationOptions`);
          return {
            Options: {
              QualityRange: { Min: 1, Max: 5 },
              H264: {
                ResolutionsAvailable: profiles.map((p) => ({
                  Width: p.VideoEncoderConfiguration.Resolution.Width,
                  Height: p.VideoEncoderConfiguration.Resolution.Height,
                })),
                GovLengthRange: { Min: 1, Max: 300 },
                FrameRateRange: { Min: 1, Max: 30 },
                EncodingIntervalRange: { Min: 1, Max: 1 },
                H264ProfilesSupported: ['Main'],
              },
            },
          };
        },

        GetCompatibleVideoEncoderConfigurations(args) {
          logger.info(`[SOAP] ${dev.name} GetCompatibleVideoEncoderConfigurations`);
          return { Configurations: profiles.map((p) => p.VideoEncoderConfiguration) };
        },

        GetGuaranteedNumberOfVideoEncoderInstances(args) {
          logger.info(`[SOAP] ${dev.name} GetGuaranteedNumberOfVideoEncoderInstances`);
          return {
            TotalNumber: profiles.length,
            H264: profiles.length,
          };
        },

        GetStreamUri(args) {
          const token = args?.ProfileToken;
          logger.info(`[SOAP] ${dev.name} GetStreamUri token=${token}`);
          const uri = rtspUris[token] || Object.values(rtspUris)[0];
          logger.info(`[SOAP] ${dev.name} → stream URI: ${uri}`);
          return {
            MediaUri: {
              Uri: uri,
              InvalidAfterConnect: false,
              InvalidAfterReboot: false,
              Timeout: 'PT60S',
            },
          };
        },

        GetSnapshotUri(args) {
          logger.info(`[SOAP] ${dev.name} GetSnapshotUri`);
          const base = `http://${ip}:${serverPort}`;
          return {
            MediaUri: {
              Uri: `${base}/snapshot.jpg`,
              InvalidAfterConnect: false,
              InvalidAfterReboot: false,
              Timeout: 'PT60S',
            },
          };
        },

        GetServiceCapabilities(args) {
          logger.info(`[SOAP] ${dev.name} GetServiceCapabilities (Media)`);
          return {
            Capabilities: {
              attributes: {
                SnapshotUri: true,
                Rotation: false,
                VideoSourceMode: false,
                OSD: false,
                TemporaryOSDText: false,
                EXICompression: false,
              },
            },
          };
        },

      }, 'Media'),
    },
  };

  return {
    DeviceService,
    MediaService,
  };
}

// ── Profile builder ───────────────────────────────────────────────────────────

/**
 * Returns { profiles, rtspUris } where:
 *   profiles  = plain MediaProfile objects safe for SOAP serialization (no private fields)
 *   rtspUris  = { [profileToken]: rtspUri } kept out of the XML response
 */
function buildProfiles(dev, source, ip, rtspPort) {
  const profiles = [];
  const rtspUris = {};

  // Use transcoded stream URL + quality if transcoding is enabled,
  // otherwise fall back to the raw RtspProxy URL.
  const quality = dev.transcodingQuality || dev.highQuality;
  let mainRtsp;
  if (dev.rtspUrl) {
    mainRtsp = dev.rtspUrl;
  } else {
    const auth = source.username
      ? `${encodeURIComponent(source.username)}:${encodeURIComponent(source.password)}@`
      : '';
    mainRtsp = `rtsp://${auth}${ip}:${rtspPort}${dev.channel.rtspPath}`;
  }

  profiles.push(buildProfile('Profile_Main', 'Main Stream', quality, 'VideoEnc_Main'));
  rtspUris['Profile_Main'] = mainRtsp;

  if (!dev.rtspUrl && dev.lowQuality && dev.channel.rtspPathSub) {
    const auth = source.username
      ? `${encodeURIComponent(source.username)}:${encodeURIComponent(source.password)}@`
      : '';
    const subRtsp = `rtsp://${auth}${ip}:${rtspPort}${dev.channel.rtspPathSub}`;
    profiles.push(buildProfile('Profile_Sub', 'Sub Stream', dev.lowQuality, 'VideoEnc_Sub'));
    rtspUris['Profile_Sub'] = subRtsp;
  }

  return { profiles, rtspUris };
}

function buildProfile(token, name, quality, encToken) {
  return {
    attributes: { token, fixed: false },
    Name: name,
    VideoSourceConfiguration: {
      attributes: { token: 'VideoSourceConfig_0' },
      Name: 'VideoSourceConfig_0',
      UseCount: 1,
      SourceToken: 'VideoSource_0',
      Bounds: { attributes: { x: 0, y: 0, width: quality.width, height: quality.height } },
    },
    VideoEncoderConfiguration: {
      attributes: { token: encToken },
      Name: encToken,
      UseCount: 1,
      Encoding: 'H264',
      Resolution: { Width: quality.width, Height: quality.height },
      Quality: quality.quality ?? 4,
      RateControl: {
        FrameRateLimit: quality.framerate,
        EncodingInterval: 1,
        BitrateLimit: quality.bitrate,
      },
      H264: {
        GovLength: 30,
        H264Profile: 'Main',
      },
      Multicast: {
        Address: { Type: 'IPv4', IPv4Address: '0.0.0.0' },
        Port: 0,
        TTL: 0,
        AutoStart: false,
      },
      SessionTimeout: 'PT60S',
    },
  };
}

module.exports = { buildSoapServices };
