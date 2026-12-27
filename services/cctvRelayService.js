const { spawn, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const db = require('../config/database');
const streamService = require('./streamService');
const { extractYouTubeVideoId } = require('./youtubeStreamService');
const { getIO } = require('./socketService');

const activeRelays = new Map(); // matchId -> { proc, hlsDir, startedAt, cameraSourceUrl, youtubePush }

let _ffmpegAvailable = null;
function isFfmpegAvailable() {
  if (_ffmpegAvailable !== null) return _ffmpegAvailable;
  try {
    execSync('ffmpeg -version', { stdio: 'ignore', timeout: 3000 });
    _ffmpegAvailable = true;
  } catch {
    _ffmpegAvailable = false;
  }
  return _ffmpegAvailable;
}

function normalizeYouTubeRtmpTarget(youtubeStreamKeyOrUrl) {
  const raw = String(youtubeStreamKeyOrUrl || '').trim();
  if (!raw) return null;
  if (/^rtmps?:\/\//i.test(raw)) return raw;
  return `rtmp://a.rtmp.youtube.com/live2/${raw}`;
}

function stopFfmpegProcess(matchKey) {
  const entry = activeRelays.get(String(matchKey));
  if (!entry) return false;
  try {
    if (entry.proc && !entry.proc.killed) {
      entry.proc.kill('SIGTERM');
    }
  } catch {}
  activeRelays.delete(String(matchKey));
  return true;
}

async function connectCctvOrExternalCamera(matchId, user, payload = {}) {
  const match = await streamService.getMatchAndTournament(matchId);
  if (!match) {
    const err = new Error('Match not found.');
    err.statusCode = 404;
    throw err;
  }
  if (!(await streamService.canManageStream(user, match))) {
    const err = new Error('You are not authorized to manage live streaming for this match.');
    err.statusCode = 403;
    throw err;
  }

  const cameraType = String(payload.cameraType || 'CCTV').toUpperCase();
  const cameraSourceUrl = String(payload.cameraSourceUrl || '').trim();
  const youtubeRtmpTarget = normalizeYouTubeRtmpTarget(payload.youtubeStreamKey || payload.youtubeRtmpUrl);
  const youtubeWatchUrl = String(payload.youtubeWatchUrl || '').trim();
  const title = payload.title ? String(payload.title).trim() : undefined;

  if (!cameraSourceUrl) {
    const err = new Error('Please enter a CCTV RTSP/HLS URL or External Camera stream URL.');
    err.statusCode = 400;
    throw err;
  }

  const isSupportedProtocol = /^(rtsp|rtsps|rtmp|rtmps|https?):\/\//i.test(cameraSourceUrl);
  if (!isSupportedProtocol) {
    const err = new Error('Invalid camera URL. Must start with rtsp://, http://, https://, or rtmp://');
    err.statusCode = 400;
    throw err;
  }

  // Ensure match_streams record exists as EXTERNAL_RTMP
  await streamService.initializeStream(match.public_id, user, {
    streamingMethod: 'EXTERNAL_RTMP',
    title
  });

  const isDirectPlayableHttp = /^https?:\/\//i.test(cameraSourceUrl);
  const matchKey = String(match.public_id || match.id);
  let playbackUrl = isDirectPlayableHttp ? cameraSourceUrl : null;
  let relayActive = false;
  let ffmpegMissing = false;

  // Stop any prior relay for this match
  stopFfmpegProcess(matchKey);

  if (!isDirectPlayableHttp || youtubeRtmpTarget) {
    if (isFfmpegAvailable()) {
      const hlsDir = path.join(__dirname, '../uploads/live-hls', matchKey);
      fs.mkdirSync(hlsDir, { recursive: true });
      const hlsPlaylistPath = path.join(hlsDir, 'index.m3u8');

      const args = [
        '-y',
        ...(cameraSourceUrl.startsWith('rtsp') ? ['-rtsp_transport', 'tcp'] : []),
        '-i', cameraSourceUrl,
        // Output 1: Low-latency HLS for Web & Mobile App viewers
        '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency',
        '-c:a', 'aac', '-ar', '44100', '-b:a', '128k',
        '-f', 'hls',
        '-hls_time', '2',
        '-hls_list_size', '5',
        '-hls_flags', 'delete_segments+append_list',
        hlsPlaylistPath
      ];

      // Output 2 (optional): Simultaneous YouTube Live RTMP push
      if (youtubeRtmpTarget) {
        args.push(
          '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency',
          '-c:a', 'aac', '-ar', '44100', '-b:a', '128k',
          '-f', 'flv',
          youtubeRtmpTarget
        );
      }

      const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
      proc.on('exit', () => {
        activeRelays.delete(matchKey);
      });
      activeRelays.set(matchKey, {
        proc,
        hlsDir,
        startedAt: new Date().toISOString(),
        cameraSourceUrl,
        youtubePush: Boolean(youtubeRtmpTarget)
      });
      playbackUrl = `/uploads/live-hls/${matchKey}/index.m3u8`;
      relayActive = true;
    } else {
      ffmpegMissing = true;
      if (!playbackUrl) {
        playbackUrl = cameraSourceUrl;
      }
    }
  }

  let ytVideoId = null;
  let ytWatchNorm = null;
  if (youtubeWatchUrl) {
    ytVideoId = extractYouTubeVideoId(youtubeWatchUrl);
    if (ytVideoId) {
      ytWatchNorm = `https://www.youtube.com/watch?v=${ytVideoId}`;
    }
  }

  await db.query(
    `UPDATE match_streams
     SET streaming_method = 'EXTERNAL_RTMP',
         playback_url = COALESCE(?, playback_url),
         youtube_video_id = COALESCE(?, youtube_video_id),
         youtube_live_url = COALESCE(?, youtube_live_url),
         status = 'LIVE',
         actual_start = COALESCE(actual_start, NOW())
     WHERE match_id = ?`,
    [playbackUrl, ytVideoId, ytWatchNorm, match.id]
  );

  await db.query('UPDATE tournament_matches SET has_live_stream = 1 WHERE id = ?', [match.id]).catch(() => {});

  const io = getIO();
  if (io) {
    io.to(`match:${match.public_id}`).emit('stream:started', {
      matchId: match.public_id,
      streamingMethod: 'EXTERNAL_RTMP',
      cameraType,
      playbackUrl,
      youtubeVideoId: ytVideoId
    });
  }

  const stream = await streamService.getMatchStream(match.public_id, user);
  return {
    stream,
    relayActive,
    ffmpegMissing,
    cameraType,
    playbackUrl,
    youtubePushActive: relayActive && Boolean(youtubeRtmpTarget),
    message: ffmpegMissing
      ? 'Camera connected. Note: ffmpeg is not installed on this server to transcode RTSP/push RTMP; HLS (.m3u8) URLs play directly.'
      : youtubeRtmpTarget
        ? 'CCTV / External camera is LIVE on the app and pushing to YouTube Live!'
        : 'CCTV / External camera is LIVE on the app!'
  };
}

async function stopCctvRelay(matchId, user) {
  const match = await streamService.getMatchAndTournament(matchId);
  if (!match) {
    const err = new Error('Match not found.');
    err.statusCode = 404;
    throw err;
  }
  if (!(await streamService.canManageStream(user, match))) {
    const err = new Error('Unauthorized to stop stream.');
    err.statusCode = 403;
    throw err;
  }

  const matchKey = String(match.public_id || match.id);
  stopFfmpegProcess(matchKey);
  const updated = await streamService.updateStreamStatus(match.public_id, user, { status: 'ENDED' });
  return { success: true, data: updated };
}

function getCctvRelayStatus(matchPublicId) {
  const entry = activeRelays.get(String(matchPublicId));
  return {
    relayActive: Boolean(entry),
    startedAt: entry?.startedAt || null,
    youtubePush: Boolean(entry?.youtubePush),
    ffmpegAvailable: isFfmpegAvailable()
  };
}

module.exports = {
  connectCctvOrExternalCamera,
  stopCctvRelay,
  getCctvRelayStatus
};

