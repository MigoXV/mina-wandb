import { useRef, useState } from "react";

function timeLabel(seconds: number) {
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

export function RunMediaPlayer({ kind, src, label, onError }: {
  kind: "audio" | "video"; src: string; label: string; onError: () => void;
}) {
  const media = useRef<HTMLMediaElement>(null);
  const player = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [error, setError] = useState("");

  const props = {
    src, preload: "metadata", onError,
    onLoadedMetadata: () => {
      const length = media.current?.duration ?? 0;
      setDuration(Number.isFinite(length) ? length : 0);
    },
    onTimeUpdate: () => setPosition(media.current?.currentTime ?? 0),
    onPlay: () => setPlaying(true),
    onPause: () => setPlaying(false),
    onEnded: () => setPlaying(false),
    onVolumeChange: () => setMuted(!!media.current?.muted),
  };

  return <div className="run-media-player" ref={player} role="group" aria-label={label}>
    {kind === "video" ? <video {...props} ref={node => { media.current = node; }} playsInline />
      : <audio {...props} ref={node => { media.current = node; }} />}
    <div className="run-player-controls">
      <button type="button" onClick={() => {
        const element = media.current;
        if (!element) return;
        setError("");
        if (element.paused) void element.play().catch(() => setError("无法播放此媒体。"));
        else element.pause();
      }}>{playing ? "暂停" : "播放"}</button>
      <span className="run-player-time">{timeLabel(position)} / {timeLabel(duration)}</span>
      <input type="range" aria-label="播放进度" min={0} max={duration || 1} step="any"
        value={Math.min(position, duration)} disabled={!duration}
        onChange={event => {
          const element = media.current;
          if (!element) return;
          element.currentTime = event.currentTarget.valueAsNumber;
          setPosition(element.currentTime);
        }} />
      <button type="button" aria-pressed={muted} onClick={() => {
        if (media.current) media.current.muted = !media.current.muted;
      }}>{muted ? "取消静音" : "静音"}</button>
      {kind === "video" && <button type="button" onClick={() => {
        const element = player.current;
        if (!element) return;
        const action = document.fullscreenElement === element ? document.exitFullscreen() : element.requestFullscreen();
        void action.catch(() => setError("当前无法切换视频全屏。"));
      }}>视频全屏</button>}
    </div>
    {error && <p className="notice" role="status">{error}</p>}
  </div>;
}
