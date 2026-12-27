import React, { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';

let ytApiPromise = null;
function loadYouTubeIframeApi() {
  if (typeof window === 'undefined') return Promise.resolve(null);
  if (window.YT && window.YT.Player) return Promise.resolve(window.YT);
  if (ytApiPromise) return ytApiPromise;
  ytApiPromise = new Promise((resolve) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (typeof prev === 'function') {
        try { prev(); } catch {}
      }
      resolve(window.YT);
    };
    const existing = document.querySelector('script[src="https://www.youtube.com/iframe_api"]');
    if (!existing) {
      const tag = document.createElement('script');
      tag.src = 'https://www.youtube.com/iframe_api';
      tag.async = true;
      document.head.appendChild(tag);
    }
  });
  return ytApiPromise;
}

const YouTubeClipPlayer = forwardRef(function YouTubeClipPlayer(
  { videoId, startSec = 0, endSec = 12, loopClip = true, playbackRate = 1 },
  ref
) {
  const containerRef = useRef(null);
  const playerRef = useRef(null);
  const readyRef = useRef(false);
  const pendingSeekRef = useRef(null);
  const boundsRef = useRef({ startSec, endSec, loopClip, playbackRate });
  boundsRef.current = { startSec, endSec, loopClip, playbackRate };

  useImperativeHandle(ref, () => ({
    seekAndPlay(sec) {
      const target = Math.max(0, Number(sec) || 0);
      const p = playerRef.current;
      if (!p || !readyRef.current) {
        pendingSeekRef.current = target;
        return;
      }
      pendingSeekRef.current = null;
      try {
        p.setPlaybackRate?.(boundsRef.current.playbackRate || 1);
        p.seekTo?.(target, true);
        p.playVideo?.();
      } catch {}
    },
    setSpeed(rate) {
      const p = playerRef.current;
      if (!p || !readyRef.current) return;
      try {
        p.setPlaybackRate?.(Number(rate) || 1);
      } catch {}
    },
    getCurrentTime() {
      const p = playerRef.current;
      if (!p || !readyRef.current || typeof p.getCurrentTime !== 'function') return 0;
      try {
        return Number(p.getCurrentTime()) || 0;
      } catch {
        return 0;
      }
    }
  }));

  useEffect(() => {
    if (!videoId || !containerRef.current) return undefined;
    let cancelled = false;
    readyRef.current = false;

    const mountEl = document.createElement('div');
    mountEl.style.width = '100%';
    mountEl.style.height = '100%';
    containerRef.current.innerHTML = '';
    containerRef.current.appendChild(mountEl);

    loadYouTubeIframeApi().then((YT) => {
      if (cancelled || !YT || !YT.Player) return;
      playerRef.current = new YT.Player(mountEl, {
        width: '100%',
        height: '100%',
        videoId,
        playerVars: {
          start: Math.max(0, Math.floor(boundsRef.current.startSec || 0)),
          rel: 0,
          modestbranding: 1,
          playsinline: 1
        },
        events: {
          onReady: (ev) => {
            if (cancelled) return;
            readyRef.current = true;
            try {
              ev.target.setPlaybackRate(boundsRef.current.playbackRate || 1);
              if (pendingSeekRef.current != null) {
                const target = pendingSeekRef.current;
                pendingSeekRef.current = null;
                ev.target.seekTo(target, true);
                ev.target.playVideo();
              } else {
                ev.target.seekTo(Math.max(0, boundsRef.current.startSec || 0), true);
              }
            } catch {}
          }
        }
      });
    });

    return () => {
      cancelled = true;
      readyRef.current = false;
      try {
        playerRef.current?.destroy?.();
      } catch {}
      playerRef.current = null;
    };
  }, [videoId]);

  // Apply playbackRate updates live
  useEffect(() => {
    if (!readyRef.current || !playerRef.current) return;
    try {
      playerRef.current.setPlaybackRate?.(playbackRate);
    } catch {}
  }, [playbackRate]);

  // Rally loop monitor (200ms poll while playing)
  useEffect(() => {
    const timer = setInterval(() => {
      const p = playerRef.current;
      const { startSec: s, endSec: e, loopClip: loop } = boundsRef.current;
      if (!loop || !p || !readyRef.current || typeof p.getCurrentTime !== 'function') return;
      try {
        const state = p.getPlayerState?.();
        if (state === 1) {
          const t = p.getCurrentTime();
          if (e > s && t >= e) {
            p.seekTo(s, true);
          }
        }
      } catch {}
    }, 220);
    return () => clearInterval(timer);
  }, []);

  return (
    <div
      ref={containerRef}
      className="w-full aspect-video max-h-[340px] rounded-xl overflow-hidden bg-black border border-slate-700"
    />
  );
});

export default YouTubeClipPlayer;
