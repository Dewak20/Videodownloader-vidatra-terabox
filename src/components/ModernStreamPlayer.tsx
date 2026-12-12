'use client';

import React, { useState, useEffect, useRef, useMemo } from 'react';
import Hls from 'hls.js';
import {
  Play,
  Pause,
  Volume2,
  VolumeX,
  Maximize,
  Minimize,
  Settings,
  PictureInPicture,
  RotateCcw,
  RotateCw,
  Check,
  Download,
  AlertCircle,
  RefreshCw,
} from 'lucide-react';
import { StreamExtractResult, QualityOption } from '@/types';
import { formatDuration } from '@/lib/utils';

interface ModernStreamPlayerProps {
  data: StreamExtractResult;
  onOpenDownload?: () => void;
}

export const ModernStreamPlayer: React.FC<ModernStreamPlayerProps> = ({
  data,
  onOpenDownload,
}) => {
  // With several variants, start on "Auto" (the master playlist) so hls.js can
  // adapt to the connection instead of forcing the heaviest quality.
  const playerQualities = useMemo<QualityOption[]>(() => {
    const list = data.qualities || [];
    const master = data.streamingUrl;
    if (list.length > 1 && master && !list.some((q) => q.url === master)) {
      return [{ label: 'Auto', resolution: 'Auto', bandwidth: 0, url: master }, ...list];
    }
    return list;
  }, [data.qualities, data.streamingUrl]);

  const [selectedQuality, setSelectedQuality] = useState<QualityOption | null>(
    playerQualities.length > 0 ? playerQualities[0] : null
  );
  /** Fresh URL after the original signed link expired (see refreshStream) */
  const [urlOverride, setUrlOverride] = useState<string | null>(null);

  // Player state
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [duration, setDuration] = useState<number>(data.duration || 0);
  const [bufferedTime, setBufferedTime] = useState<number>(0);
  const [volume, setVolume] = useState<number>(1);
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [isPiP, setIsPiP] = useState<boolean>(false);
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(1);
  const [showSettings, setShowSettings] = useState<boolean>(false);
  const [isBuffering, setIsBuffering] = useState<boolean>(false);
  const [showControls, setShowControls] = useState<boolean>(true);
  const [supportsPiP, setSupportsPiP] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<boolean>(false);
  const [reloadKey, setReloadKey] = useState<number>(0);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const controlsTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  /** Where to continue after a reload / quality switch / link refresh */
  const resumeAtRef = useRef<number>(0);
  const refreshAttemptsRef = useRef<number>(0);
  const isRefreshingRef = useRef<boolean>(false);

  // Stream URL to load
  const streamUrl = urlOverride || selectedQuality?.url || data.streamingUrl;

  const rememberPosition = () => {
    const v = videoRef.current;
    if (v && v.currentTime > 1) resumeAtRef.current = v.currentTime;
  };

  /**
   * Signed stream links (Vidara / TeraBox) expire. Re-extract the original link,
   * pick the same quality again and continue from the current position.
   */
  const refreshStream = async (): Promise<boolean> => {
    if (isRefreshingRef.current || !data.url || refreshAttemptsRef.current >= 2) return false;
    isRefreshingRef.current = true;
    refreshAttemptsRef.current++;
    rememberPosition();
    try {
      const res = await fetch('/api/extract', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: data.url }),
      });
      const fresh = await res.json();
      if (!res.ok || !fresh.success) return false;
      const sameQuality =
        selectedQuality && selectedQuality.label !== 'Auto'
          ? fresh.qualities?.find((q: QualityOption) => q.label === selectedQuality.label)
          : null;
      const nextUrl = sameQuality?.url || fresh.streamingUrl || fresh.qualities?.[0]?.url;
      if (!nextUrl) return false;
      setLoadError(false);
      setIsBuffering(true);
      setUrlOverride(nextUrl);
      setReloadKey((k) => k + 1);
      return true;
    } catch {
      return false;
    } finally {
      isRefreshingRef.current = false;
    }
  };

  // Initialize Hls.js with high-performance buffer settings
  useEffect(() => {
    if (!videoRef.current || !streamUrl) return;

    const proxiedUrl = `/api/proxy?url=${encodeURIComponent(streamUrl)}&ref=${encodeURIComponent(
      data.referer || ''
    )}`;

    const video = videoRef.current;
    // Reset any previous src (native or blob) so a reload starts clean
    video.removeAttribute('src');
    video.load();
    let networkRetryCount = 0;
    const startAt = resumeAtRef.current;
    const seekToResume = () => {
      if (startAt > 1 && Math.abs(video.currentTime - startAt) > 2) {
        try {
          video.currentTime = startAt;
        } catch {
          // ignore
        }
      }
    };

    if (data.streamType === 'mp4' || /\.mp4(\?|$)/i.test(streamUrl)) {
      video.src = proxiedUrl;
      video.addEventListener('loadedmetadata', seekToResume, { once: true });
      const onMp4Error = () => {
        // Usually an expired direct link
        refreshStream().then((ok) => !ok && setLoadError(true));
      };
      video.addEventListener('error', onMp4Error, { once: true });
      video.play().catch(() => {});
      return () => video.removeEventListener('error', onMp4Error);
    }

    if (Hls.isSupported()) {
      if (hlsRef.current) {
        hlsRef.current.destroy();
      }

      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        backBufferLength: 90, // Keep 90s back-buffer for instant rewind
        maxBufferLength: 60, // Buffer 60s ahead
        maxMaxBufferLength: 120,
        maxBufferSize: 60 * 1024 * 1024, // 60MB max buffer
        maxBufferHole: 0.5, // Gracefully jump small gaps without stall
        nudgeOffset: 0.2,
        nudgeMaxRetry: 5,
        startPosition: startAt > 1 ? startAt : -1,
        // Adaptive start: begin at a level the connection can sustain
        startLevel: -1,
        capLevelToPlayerSize: true,
        abrEwmaDefaultEstimate: 1_500_000,
        // ---- Connection resilience: tolerate flaky networks ----
        // A stalled fragment is abandoned after 20s and retried quickly instead
        // of freezing playback for 40s.
        manifestLoadingTimeOut: 15000,
        manifestLoadingMaxRetry: 4,
        levelLoadingTimeOut: 15000,
        levelLoadingMaxRetry: 4,
        fragLoadingTimeOut: 20000,
        fragLoadingMaxRetry: 6,
        fragLoadingRetryDelay: 500,
        fragLoadingMaxRetryTimeout: 4000,
        xhrSetup: (xhr) => {
          xhr.withCredentials = false;
        },
      });

      hls.loadSource(proxiedUrl);
      hls.attachMedia(video);

      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        setIsBuffering(false);
        video.play().catch(() => {});
      });

      hls.on(Hls.Events.LEVEL_LOADED, (_event, levelData) => {
        if (levelData.details && levelData.details.totalduration) {
          setDuration(levelData.details.totalduration);
        }
      });

      hls.on(Hls.Events.BUFFER_APPENDING, () => {
        setIsBuffering(false);
      });

      hls.on(Hls.Events.FRAG_BUFFERED, () => {
        // Successful playback resets the fatal-error retry budget
        networkRetryCount = 0;
        refreshAttemptsRef.current = 0;
        resumeAtRef.current = 0;
      });

      hls.on(Hls.Events.ERROR, (_event, errorData) => {
        if (!errorData.fatal) return;

        switch (errorData.type) {
          case Hls.ErrorTypes.NETWORK_ERROR: {
            const httpCode = (errorData.response as { code?: number } | undefined)?.code || 0;
            // 401/403/404/410 on a signed link means it expired — fetch a fresh one
            if ([401, 403, 404, 410].includes(httpCode)) {
              refreshStream().then((ok) => !ok && setLoadError(true));
              break;
            }
            // Connection dropped mid-stream — retry with backoff instead of giving up
            networkRetryCount++;
            if (networkRetryCount <= 5) {
              const delay = Math.min(1000 * 2 ** (networkRetryCount - 1), 8000);
              setTimeout(() => {
                try {
                  hls.startLoad();
                } catch {
                  setLoadError(true);
                }
              }, delay);
            } else {
              refreshStream().then((ok) => !ok && setLoadError(true));
            }
            break;
          }
          case Hls.ErrorTypes.MEDIA_ERROR:
            console.warn('Media error, attempting recovery...');
            try {
              hls.recoverMediaError();
            } catch {
              setLoadError(true);
            }
            break;
          default:
            setLoadError(true);
            break;
        }
      });

      hlsRef.current = hls;

      return () => {
        hls.destroy();
        hlsRef.current = null;
      };
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      // iOS Safari native HLS
      video.src = proxiedUrl;
      video.addEventListener('loadedmetadata', seekToResume, { once: true });
      const onNativeError = () => {
        refreshStream().then((ok) => !ok && setLoadError(true));
      };
      video.addEventListener('error', onNativeError, { once: true });
      video.play().catch(() => {});
      return () => video.removeEventListener('error', onNativeError);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streamUrl, data.streamType, data.referer, reloadKey]);

  // Stall watchdog: if playback should be running but the clock has not moved,
  // escalate: kick the loader -> skip a buffer hole -> reload at the same spot.
  useEffect(() => {
    let lastTime = -1;
    let stuckSince = 0;
    let stage = 0;

    const timer = setInterval(() => {
      const video = videoRef.current;
      if (!video || video.paused || video.ended || video.seeking || loadError) {
        stuckSince = 0;
        stage = 0;
        lastTime = video?.currentTime ?? -1;
        return;
      }

      if (video.currentTime !== lastTime) {
        lastTime = video.currentTime;
        stuckSince = 0;
        stage = 0;
        return;
      }

      const now = Date.now();
      if (!stuckSince) {
        stuckSince = now;
        return;
      }
      const stuckFor = now - stuckSince;
      const hls = hlsRef.current;

      if (stage === 0 && stuckFor > 6000) {
        stage = 1;
        try {
          hls?.startLoad(video.currentTime);
        } catch {
          // ignore
        }
      } else if (stage === 1 && stuckFor > 12000) {
        stage = 2;
        // Jump over a gap to the next buffered range, or nudge forward slightly
        const b = video.buffered;
        let target = video.currentTime + 0.5;
        for (let i = 0; i < b.length; i++) {
          if (b.start(i) > video.currentTime) {
            target = b.start(i) + 0.1;
            break;
          }
        }
        try {
          video.currentTime = target;
        } catch {
          // ignore
        }
      } else if (stage === 2 && stuckFor > 20000) {
        stage = 3;
        rememberPosition();
        setIsBuffering(true);
        setReloadKey((k) => k + 1);
      } else if (stage === 3 && stuckFor > 35000) {
        stage = 4;
        // Still nothing: the signed link has probably expired
        refreshStream().then((ok) => !ok && setLoadError(true));
      }
    }, 2000);

    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadError]);

  // Handle Play/Pause
  const togglePlay = () => {
    if (!videoRef.current) return;
    if (videoRef.current.paused) {
      videoRef.current.play().catch(() => {});
    } else {
      videoRef.current.pause();
    }
  };

  // Handle Seek
  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const time = parseFloat(e.target.value);
    setCurrentTime(time);
    if (videoRef.current) {
      videoRef.current.currentTime = time;
    }
  };

  const seekRelative = (seconds: number) => {
    if (!videoRef.current) return;
    videoRef.current.currentTime = Math.max(0, Math.min(duration, videoRef.current.currentTime + seconds));
  };

  // Handle Volume
  const handleVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = parseFloat(e.target.value);
    setVolume(val);
    if (videoRef.current) {
      videoRef.current.volume = val;
      videoRef.current.muted = val === 0;
      setIsMuted(val === 0);
    }
  };

  const toggleMute = () => {
    if (!videoRef.current) return;
    const nextMuted = !isMuted;
    setIsMuted(nextMuted);
    videoRef.current.muted = nextMuted;
  };

  // Handle Speed
  const handleSpeedChange = (speed: number) => {
    setPlaybackSpeed(speed);
    if (videoRef.current) {
      videoRef.current.playbackRate = speed;
    }
    setShowSettings(false);
  };

  // Handle Fullscreen (cross-platform).
  // iPhone Safari does NOT support the Fullscreen API (requestFullscreen),
  // so fall back to native video fullscreen via webkitEnterFullscreen().
  const toggleFullscreen = () => {
    const container = containerRef.current;
    const video = videoRef.current as
      | (HTMLVideoElement & {
          webkitEnterFullscreen?: () => void;
          webkitSupportsFullscreen?: boolean;
        })
      | null;
    if (!container || !video) return;

    const doc = document as Document & {
      webkitFullscreenElement?: Element;
      webkitExitFullscreen?: () => void;
    };
    const activeElement = doc.fullscreenElement || doc.webkitFullscreenElement;

    // Already fullscreen -> exit
    if (activeElement) {
      if (doc.fullscreenElement) {
        doc.exitFullscreen().catch(() => {});
      } else if (doc.webkitExitFullscreen) {
        doc.webkitExitFullscreen();
      }
      return;
    }

    if (typeof container.requestFullscreen === 'function') {
      // iPad Safari + all desktop browsers
      container.requestFullscreen().catch(() => {});
    } else if (
      typeof video.webkitEnterFullscreen === 'function' &&
      video.webkitSupportsFullscreen !== false
    ) {
      // iPhone Safari: only native <video> fullscreen is available
      video.webkitEnterFullscreen();
    } else {
      const c = container as HTMLDivElement & { webkitRequestFullscreen?: () => void };
      c.webkitRequestFullscreen?.();
    }
  };

  // Handle PiP (desktop Picture-in-Picture API + iOS webkitSetPresentationMode fallback)
  const togglePiP = async () => {
    const video = videoRef.current as
      | (HTMLVideoElement & {
          webkitSetPresentationMode?: (mode: string) => void;
          webkitPresentationMode?: string;
        })
      | null;
    if (!video) return;
    try {
      if (typeof video.webkitSetPresentationMode === 'function') {
        const mode =
          video.webkitPresentationMode === 'picture-in-picture' ? 'inline' : 'picture-in-picture';
        video.webkitSetPresentationMode(mode);
        setIsPiP(mode === 'picture-in-picture');
        return;
      }
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
        setIsPiP(false);
      } else {
        await video.requestPictureInPicture();
        setIsPiP(true);
      }
    } catch (e) {
      console.warn('PiP not supported or denied:', e);
    }
  };

  // Sync fullscreen / PiP state with the browser.
  // Needed on iOS, where native fullscreen changes don't go through React's
  // optimistic setIsFullscreen calls.
  useEffect(() => {
    const doc = document as Document & { webkitFullscreenElement?: Element };
    const video = videoRef.current as HTMLVideoElement & { webkitPresentationMode?: string } | null;

    const syncFullscreen = () => {
      setIsFullscreen(Boolean(doc.fullscreenElement || doc.webkitFullscreenElement));
    };
    const syncPresentationMode = () => {
      if (!video) return;
      const mode = video.webkitPresentationMode;
      setIsFullscreen(mode === 'fullscreen');
      setIsPiP(mode === 'picture-in-picture');
    };

    document.addEventListener('fullscreenchange', syncFullscreen);
    document.addEventListener('webkitfullscreenchange', syncFullscreen);
    video?.addEventListener('webkitpresentationmodechanged', syncPresentationMode);

    return () => {
      document.removeEventListener('fullscreenchange', syncFullscreen);
      document.removeEventListener('webkitfullscreenchange', syncFullscreen);
      video?.removeEventListener('webkitpresentationmodechanged', syncPresentationMode);
    };
  }, []);

  // Detect PiP support (iPhone Safari without PiP support won't show the button)
  useEffect(() => {
    const video = videoRef.current as
      | (HTMLVideoElement & { webkitSetPresentationMode?: unknown })
      | null;
    if (
      video &&
      (typeof video.webkitSetPresentationMode === 'function' || document.pictureInPictureEnabled)
    ) {
      setSupportsPiP(true);
    }
  }, []);

  // Restart the stream after a fatal load error or manual retry
  const handleReload = () => {
    rememberPosition();
    refreshAttemptsRef.current = 0;
    setLoadError(false);
    setIsBuffering(true);
    setReloadKey((k) => k + 1);
  };

  // Auto-recover when the network comes back (e.g. Wi-Fi reconnect)
  useEffect(() => {
    const handleOnline = () => {
      const hls = hlsRef.current;
      if (hls) {
        try {
          hls.startLoad();
        } catch {
          // ignore
        }
        setLoadError(false);
      }
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, []);

  // Video listeners
  const onTimeUpdate = () => {
    if (!videoRef.current) return;
    setCurrentTime(videoRef.current.currentTime);
    if (videoRef.current.duration && !Number.isNaN(videoRef.current.duration) && videoRef.current.duration !== Infinity) {
      setDuration(videoRef.current.duration);
    }
    // Update buffered progress
    const b = videoRef.current.buffered;
    if (b.length > 0) {
      setBufferedTime(b.end(b.length - 1));
    }
  };

  const onLoadedMetadata = () => {
    if (!videoRef.current) return;
    if (videoRef.current.duration && !Number.isNaN(videoRef.current.duration) && videoRef.current.duration !== Infinity) {
      setDuration(videoRef.current.duration);
    }
  };

  // Keyboard Shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Ignore if user is typing in an input
      if (['INPUT', 'TEXTAREA'].includes((e.target as HTMLElement)?.tagName)) {
        return;
      }

      switch (e.code) {
        case 'Space':
        case 'KeyK':
          e.preventDefault();
          togglePlay();
          break;
        case 'ArrowLeft':
        case 'KeyJ':
          e.preventDefault();
          seekRelative(-5);
          break;
        case 'ArrowRight':
        case 'KeyL':
          e.preventDefault();
          seekRelative(5);
          break;
        case 'KeyF':
          e.preventDefault();
          toggleFullscreen();
          break;
        case 'KeyM':
          e.preventDefault();
          toggleMute();
          break;
        case 'KeyP':
          e.preventDefault();
          togglePiP();
          break;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [duration, isPlaying, isMuted]);

  // Autohide controls on inactivity (mouse on desktop, touch on mobile)
  const revealControls = () => {
    setShowControls(true);
    if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current);
    if (isPlaying) {
      controlsTimeoutRef.current = setTimeout(() => {
        setShowControls(false);
      }, 3000);
    }
  };
  const handleMouseMove = revealControls;

  useEffect(
    () => () => {
      if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current);
    },
    []
  );

  const progressPercent = duration > 0 ? (currentTime / duration) * 100 : 0;
  const bufferedPercent = duration > 0 ? (bufferedTime / duration) * 100 : 0;

  return (
    <div className="w-full max-w-5xl mx-auto mt-6 px-4">
      {/* Theater Player Container */}
      <div
        ref={containerRef}
        onMouseMove={handleMouseMove}
        onMouseLeave={() => isPlaying && setShowControls(false)}
        onTouchStart={revealControls}
        className="relative aspect-video w-full rounded-3xl overflow-hidden bg-black shadow-2xl shadow-blue-950/40 border border-surfaceLight group select-none touch-manipulation"
      >
        {/* Core Video Element */}
        <video
          ref={videoRef}
          playsInline
          poster={
            data.thumbnail
              ? `/api/proxy?url=${encodeURIComponent(data.thumbnail)}&ref=${encodeURIComponent(data.referer || '')}`
              : undefined
          }
          onPlay={() => setIsPlaying(true)}
          onPause={() => setIsPlaying(false)}
          onWaiting={() => setIsBuffering(true)}
          onPlaying={() => setIsBuffering(false)}
          onTimeUpdate={onTimeUpdate}
          onLoadedMetadata={onLoadedMetadata}
          onClick={togglePlay}
          className="w-full h-full object-contain cursor-pointer"
        />

        {/* Buffering Spinner Overlay */}
        {isBuffering && !loadError && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/40 backdrop-blur-sm pointer-events-none z-20">
            <div className="w-16 h-16 rounded-full border-4 border-blue-500/20 border-t-blue-500 animate-spin" />
          </div>
        )}

        {/* Connection / Load Error Overlay */}
        {loadError && (
          <div className="absolute inset-0 z-40 flex flex-col items-center justify-center gap-3 bg-black/85 backdrop-blur-sm text-center px-6">
            <AlertCircle className="w-10 h-10 text-red-400" />
            <p className="text-sm text-gray-200 font-medium max-w-xs">
              Connection lost or the stream failed to load.
            </p>
            <button
              onClick={handleReload}
              className="px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold flex items-center gap-2 active:scale-95 transition-all shadow-lg"
            >
              <RefreshCw className="w-4 h-4" /> Retry Now
            </button>
          </div>
        )}

        {/* Big Center Play Button (When Paused) */}
        {!isPlaying && !isBuffering && !loadError && (
          <button
            onClick={togglePlay}
            className="absolute inset-0 m-auto w-20 h-20 rounded-full bg-blue-600/90 hover:bg-blue-500 text-white flex items-center justify-center backdrop-blur-md transition-all transform hover:scale-110 shadow-2xl shadow-blue-600/50 z-20"
          >
            <Play className="w-9 h-9 ml-1 fill-white" />
          </button>
        )}

        {/* Top Badges Overlay */}
        <div
          className={`absolute top-4 left-4 right-4 flex items-center justify-between z-30 transition-opacity duration-300 ${
            showControls ? 'opacity-100' : 'opacity-0'
          }`}
        >
          <div className="flex items-center gap-2">
            <span className="px-2.5 sm:px-3 py-1 sm:py-1.5 rounded-full bg-black/75 backdrop-blur-md border border-white/10 text-[10px] sm:text-xs font-bold text-blue-400 flex items-center gap-1.5 shadow-lg">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              {data.siteName || 'Vidara Streaming'}
            </span>
            {selectedQuality && (
              <span className="px-2.5 py-1 rounded-full bg-surfaceLight/80 text-white text-[11px] font-semibold border border-surfaceLight backdrop-blur-md">
                {selectedQuality.label}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <span className="text-[11px] text-gray-300 bg-black/60 backdrop-blur-md px-2.5 py-1 rounded-full border border-white/10 hidden sm:inline-block">
              ⌨️ Space (Play) • J/L (±5s) • F (Fullscreen)
            </span>
          </div>
        </div>

        {/* Bottom Custom Controls Bar */}
        <div
          className={`absolute bottom-0 inset-x-0 bg-gradient-to-t from-black/95 via-black/60 to-transparent p-3 pt-8 sm:p-6 flex flex-col justify-end z-30 transition-opacity duration-300 ${
            showControls ? 'opacity-100' : 'opacity-0'
          }`}
        >
          {/* Timeline / Progress Bar (extra padding = bigger touch target) */}
          <div className="relative w-full py-2 cursor-pointer flex items-center">
            {/* Background Track */}
            <div className="absolute left-0 right-0 top-1/2 -translate-y-1/2 h-1.5 sm:h-2 bg-white/20 rounded-full" />
            {/* Buffered Bar */}
            <div
              className="absolute left-0 top-1/2 -translate-y-1/2 h-1.5 sm:h-2 bg-white/40 rounded-full transition-all duration-150"
              style={{ width: `${bufferedPercent}%` }}
            />
            {/* Played Progress Bar */}
            <div
              className="absolute left-0 top-1/2 -translate-y-1/2 h-1.5 sm:h-2 bg-gradient-to-r from-blue-500 to-indigo-500 rounded-full"
              style={{ width: `${progressPercent}%` }}
            />
            {/* Native Slider Input for Scrubbing */}
            <input
              type="range"
              min={0}
              max={duration || 100}
              step={0.1}
              value={currentTime}
              onChange={handleSeek}
              aria-label="Seek"
              className="absolute inset-0 w-full h-full opacity-0 cursor-pointer z-10 touch-none"
            />
          </div>

          {/* Controls Bottom Row */}
          <div className="flex items-center justify-between gap-1 text-white text-xs">
            {/* Left Controls: Play, Rewind, Forward, Time */}
            <div className="flex items-center gap-0.5 sm:gap-4">
              <button
                onClick={togglePlay}
                className="p-2 sm:p-1 rounded-lg text-white hover:text-blue-400 active:bg-white/15 sm:active:bg-transparent transition-colors"
                title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
                aria-label={isPlaying ? 'Pause' : 'Play'}
              >
                {isPlaying ? <Pause className="w-5 h-5 fill-white" /> : <Play className="w-5 h-5 fill-white" />}
              </button>

              <button
                onClick={() => seekRelative(-5)}
                className="p-2 sm:p-1 rounded-lg text-gray-300 hover:text-white active:bg-white/15 sm:active:bg-transparent transition-colors"
                title="Rewind 5s (J)"
                aria-label="Rewind 5 seconds"
              >
                <RotateCcw className="w-4 h-4" />
              </button>

              <button
                onClick={() => seekRelative(5)}
                className="p-2 sm:p-1 rounded-lg text-gray-300 hover:text-white active:bg-white/15 sm:active:bg-transparent transition-colors"
                title="Forward 5s (L)"
                aria-label="Forward 5 seconds"
              >
                <RotateCw className="w-4 h-4" />
              </button>

              {/* Volume Controls (hidden on mobile — mobile OS controls volume natively) */}
              <div className="hidden sm:flex items-center gap-2 group/volume">
                <button
                  onClick={toggleMute}
                  className="p-2 rounded-lg text-gray-300 hover:text-white transition-colors"
                  title="Mute / Unmute (M)"
                >
                  {isMuted || volume === 0 ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
                </button>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={isMuted ? 0 : volume}
                  onChange={handleVolumeChange}
                  className="w-14 sm:w-20 h-1 accent-blue-500 bg-white/30 rounded-lg cursor-pointer"
                />
              </div>

              {/* Time Display (duration hidden on mobile to save space) */}
              <div className="font-mono text-[11px] sm:text-xs whitespace-nowrap">
                <span className="text-white font-semibold">{formatDuration(currentTime)}</span>
                <span className="text-gray-500 mx-1 hidden sm:inline">/</span>
                <span className="hidden sm:inline text-gray-500">{formatDuration(duration)}</span>
              </div>
            </div>

            {/* Right Controls: Quality, Speed, PiP, Fullscreen */}
            <div className="flex items-center gap-0.5 sm:gap-3 flex-shrink-0">
              {/* Settings / Speed Dropdown */}
              <div className="relative">
                <button
                  onClick={() => setShowSettings(!showSettings)}
                  className={`p-2 sm:p-1.5 rounded-lg transition-colors flex items-center gap-1 ${
                    showSettings ? 'bg-surfaceLight text-blue-400' : 'text-gray-300 hover:text-white active:bg-white/15 sm:active:bg-transparent'
                  }`}
                  title="Playback Settings"
                  aria-label="Playback Settings"
                >
                  <Settings className="w-4 h-4" />
                  <span className="text-[11px] font-semibold hidden sm:inline">{playbackSpeed}x</span>
                </button>

                {showSettings && (
                  <div className="absolute bottom-11 sm:bottom-10 right-0 w-36 bg-surface/95 backdrop-blur-xl border border-surfaceLight rounded-2xl p-2 shadow-2xl z-50 text-xs">
                    <p className="text-[10px] uppercase font-bold text-gray-400 px-2 py-1 mb-1">
                      Playback Speed
                    </p>
                    {[0.5, 0.75, 1, 1.25, 1.5, 2].map((s) => (
                      <button
                        key={s}
                        onClick={() => handleSpeedChange(s)}
                        className={`w-full text-left min-h-[36px] px-2 py-1.5 rounded-lg flex items-center justify-between transition-colors ${
                          playbackSpeed === s ? 'bg-blue-600/20 text-blue-400 font-bold' : 'text-gray-300 hover:bg-surfaceLight'
                        }`}
                      >
                        <span>{s}x</span>
                        {playbackSpeed === s && <Check className="w-3.5 h-3.5" />}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Quality Selector */}
              {playerQualities.length > 1 && (
                <select
                  value={selectedQuality?.url || ''}
                  onChange={(e) => {
                    const q = playerQualities.find((item) => item.url === e.target.value);
                    if (q) {
                      // Keep watching from the same spot after a quality change
                      rememberPosition();
                      setUrlOverride(null);
                      setSelectedQuality(q);
                    }
                  }}
                  className="bg-black/60 border border-white/10 text-white text-[11px] sm:text-xs font-semibold rounded-lg px-1.5 sm:px-2 py-2 sm:py-1 max-w-[90px] sm:max-w-none outline-none cursor-pointer hover:border-blue-500 transition-colors"
                >
                  {playerQualities.map((q, idx) => (
                    <option key={idx} value={q.url} className="bg-surface text-white">
                      {q.label}
                    </option>
                  ))}
                </select>
              )}

              {/* PiP Button (hidden when the browser can't do PiP, e.g. iPhone) */}
              {supportsPiP && (
                <button
                  onClick={togglePiP}
                  className="p-2 sm:p-1.5 rounded-lg text-gray-300 hover:text-white active:bg-white/15 sm:active:bg-transparent transition-colors"
                  title="Picture-in-Picture (P)"
                  aria-label="Picture in Picture"
                >
                  <PictureInPicture className="w-4 h-4" />
                </button>
              )}

              {/* Fullscreen Button */}
              <button
                onClick={toggleFullscreen}
                className="p-2 sm:p-1.5 rounded-lg text-gray-300 hover:text-white active:bg-white/15 sm:active:bg-transparent transition-colors"
                title="Fullscreen (F)"
                aria-label="Fullscreen"
              >
                {isFullscreen ? <Minimize className="w-5 h-5 sm:w-4 sm:h-4" /> : <Maximize className="w-5 h-5 sm:w-4 sm:h-4" />}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Video Details & Action Toolbar */}
      <div className="mt-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-5 rounded-3xl bg-surface border border-surfaceLight/80 shadow-xl">
        <div className="min-w-0 flex-1">
          <h2 className="text-lg sm:text-xl font-bold text-white tracking-tight leading-snug line-clamp-2 mb-1">
            {data.title || `Video_${data.filecode || 'Stream'}`}
          </h2>
          <div className="flex flex-wrap items-center gap-2 text-xs text-gray-400">
            <span className="font-semibold text-emerald-400">{data.siteName || 'Vidara Direct'}</span>
            <span>•</span>
            <span className="font-mono text-gray-300">ID: {data.filecode || 'N/A'}</span>
            <span>•</span>
            <span>Duration: {formatDuration(duration)}</span>
          </div>
        </div>

        {onOpenDownload && (
          <button
            onClick={onOpenDownload}
            className="px-5 py-2.5 rounded-xl font-semibold text-xs text-white bg-surfaceLight hover:bg-surfaceLight/80 border border-surfaceLight flex items-center justify-center gap-2 transition-all whitespace-nowrap shadow-sm hover:border-blue-500/50"
          >
            <Download className="w-4 h-4 text-blue-400" />
            <span>Download Offline Copy</span>
          </button>
        )}
      </div>
    </div>
  );
};
