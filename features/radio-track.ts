/**
 * One track played: ytdl-core downloads its audio (WebM with Opus), prism-media's
 * WebmDemuxer takes the Opus packets out of it, opus-decoder turns each packet into
 * PCM, and the PCM is queued on the output device. As SDL takes it, the track's
 * played time, its waveform's levels and where it is heard move on. Only the PCM
 * queued for the device is kept: the download pauses once QUEUE_HIGH seconds wait
 * and resumes at QUEUE_LOW.
 */
import type { Sdl } from "@kmamal/sdl";
import {
  CHANNELS,
  clearPosition,
  FRAME_BYTES,
  heardFrames,
  LEVEL_FRAMES,
  levelHistory,
  type RadioCore,
  SAMPLE_RATE,
  type Track,
} from "./radio-data.ts";
import type { AudioOutput } from "./radio-output.ts";
import type { Packages } from "./radio-packages.ts";

/** Seconds queued for the device before the download pauses, and when it resumes. */
const QUEUE_HIGH = 10;
const QUEUE_LOW = 5;
/** How often the queue is read while a track plays: the played position, where it is heard, the levels kept, the end. */
const PUMP_MS = 40;
/** Opus audio in WebM, the format the demuxer reads. */
const OPUS_FILTER = { hasAudio: true, hasVideo: false, container: "webm" } as const;

/** PCM at a volume of 0 to 1, on the same logarithmic scale as before: 0.3 gives about 11% of the amplitude. */
function atVolume(pcm: Buffer, volume: number): Buffer {
  const gain = (10 ** volume - 1) / 9;
  if (gain >= 1) return pcm;
  const out = Buffer.allocUnsafe(pcm.length);
  for (let offset = 0; offset + 1 < pcm.length; offset += 2) out.writeInt16LE(Math.round(pcm.readInt16LE(offset) * gain), offset);
  return out;
}

/** One Opus packet as 16-bit interleaved stereo PCM, what SDL plays. A packet that cannot be decoded is an error. */
export function decodePacket(decoder: InstanceType<Packages["OpusDecoder"]>, packet: Uint8Array): Buffer {
  const { channelData, samplesDecoded, errors } = decoder.decodeFrame(packet);
  if (errors.length) throw new Error(`Opus: ${errors[0]!.message}`);
  const pcm = Buffer.alloc(samplesDecoded * FRAME_BYTES);
  for (let frame = 0; frame < samplesDecoded; frame++) {
    for (let channel = 0; channel < CHANNELS; channel++) {
      const sample = Math.max(-1, Math.min(1, channelData[channel]![frame]!));
      pcm.writeInt16LE(Math.round(sample * 32767), (frame * CHANNELS + channel) * 2);
    }
  }
  return pcm;
}

/** RMS of 16-bit PCM, 0 to 1. */
function level(pcm: Buffer): number {
  let sum = 0;
  const count = pcm.length >> 1;
  for (let offset = 0; offset < pcm.length; offset += 2) {
    const value = pcm.readInt16LE(offset);
    sum += value * value;
  }
  return count ? Math.sqrt(sum / count) / 32768 : 0;
}

/** The track playing, from its download's start until it is ended. */
export interface PlayingTrack {
  /** End its download and drop its PCM not played yet. */
  end(): void;
  /** Queue its PCM not played yet again: on a newly opened device, or at the volume now set. */
  requeue(reopen: boolean): void;
}

/** What playTrack is told by, and tells, the source that plays the track. */
export interface TrackHost {
  core: RadioCore;
  output: AudioOutput;
  /** The track's download started: it is the current track until the host ends it. */
  started(playing: PlayingTrack): void;
  /** Whether `playing` is still the current track. */
  isCurrent(playing: PlayingTrack): boolean;
  /** SDL took the track's first PCM. */
  heard(): void;
  /** The track failed. */
  fail(error: unknown, track: Track): void;
  /** SDL played the track's last PCM. */
  ended(): void;
}

/** Download, decode and queue one track; `host.ended` is told when its last PCM played. */
export async function playTrack(track: Track, signal: AbortSignal, host: TrackHost): Promise<void> {
  const { core, output } = host;
  const { data, changed } = core;
  data.track = track;
  data.status = "tuning";
  data.error = undefined;
  clearPosition(data);
  changed();
  const { client, loaded } = await core.ytdl();
  if (signal.aborted) return;
  const decoder = new loaded.OpusDecoder({ forceStereo: true });
  await decoder.ready;
  if (signal.aborted) {
    decoder.free();
    return;
  }
  /** The decoded packets not all played yet, oldest first, at full volume. */
  const waiting: Buffer[] = [];
  let waitingBytes = 0;
  /** Frames of silence the device played within this track while the queue was dry. */
  let silentFrames = 0;
  /** What the device plays (PCM or silence, bytes) past the last whole level. */
  let unleveled: Buffer = Buffer.alloc(0);
  /** Add the levels of `pcm` (at full volume), what the device plays next, one per LEVEL_FRAMES. */
  const addLevels = (pcm: Buffer) => {
    let rest = unleveled.length ? Buffer.concat([unleveled, pcm]) : pcm;
    const size = LEVEL_FRAMES * FRAME_BYTES;
    for (; rest.length >= size; rest = rest.subarray(size)) data.levels.push(level(rest.subarray(0, size)));
    unleveled = rest;
  };
  /** Add the levels of `frames` of silence, what the device plays next: whole levels of it are 0. */
  const addSilence = (frames: number) => {
    const size = LEVEL_FRAMES * FRAME_BYTES;
    let bytes = frames * FRAME_BYTES;
    // First what fills the level begun, if any.
    const rest = Math.min(bytes, (size - unleveled.length) % size);
    if (rest) addLevels(Buffer.alloc(rest));
    bytes -= rest;
    if (!bytes) return;
    for (; bytes >= size; bytes -= size) data.levels.push(0);
    unleveled = Buffer.alloc(bytes);
  };
  /** Frames of what the device plays for this track (its PCM and silences) SDL took, with `unplayed` bytes still queued. */
  const takenFrames = (unplayed: number) => data.playedFrames + silentFrames + (waitingBytes - unplayed) / FRAME_BYTES;
  let ended = false;
  output.ensureOpen(loaded.audio);
  /** The device the track plays on now; one that closed is an error. */
  const device = (): Sdl.Audio.AudioPlaybackStream => output.device();
  // The output hardware may run at a different rate from the queued PCM.
  const bufferedFrames = () => {
    const { buffered, frequency } = device().device;
    return frequency && buffered ? (buffered * SAMPLE_RATE) / frequency : 0;
  };
  const download = client.download(track.id, { filter: OPUS_FILTER, signal });
  const demuxer = new loaded.WebmDemuxer();
  /** Read how much SDL took: drop the packets it took whole and count their frames; drop old levels; set where it is heard. */
  const pump = () => {
    if (!host.isCurrent(playing)) return;
    let unplayed: number;
    try {
      unplayed = device().queued;
    } catch (error) {
      host.fail(error, track);
      return;
    }
    while (waiting.length && waitingBytes - waiting[0]!.length >= unplayed) {
      const packet = waiting.shift()!;
      waitingBytes -= packet.length;
      data.playedFrames += packet.length / FRAME_BYTES;
    }
    const old = Math.floor((data.playedFrames + silentFrames - data.levelsFrom) / LEVEL_FRAMES) - levelHistory();
    if (old > 0) {
      data.levels.splice(0, old);
      data.levelsFrom += old * LEVEL_FRAMES;
    }
    // Where the track is heard: SDL is taken to play what it took about a device
    // buffer later. It takes a buffer at a time and the queue is read only every
    // PUMP_MS, so the clock goes on at the sample rate and is set again only when it
    // leaves a range that allows for that: two buffers behind, a quarter of one
    // ahead. While the queue is dry nothing is taken, and the clock goes on as the
    // silence plays.
    const taken = takenFrames(unplayed);
    if (taken > 0) {
      const now = Date.now();
      const buffered = bufferedFrames();
      const heard = data.heard;
      if (!heard) data.heard = { frames: taken - buffered, at: now };
      else if (unplayed > 0) {
        const predicted = heardFrames(heard, now);
        const low = taken - 2 * buffered;
        const high = taken + buffered / 4;
        if (predicted < low || predicted > high) data.heard = { frames: Math.min(high, Math.max(low, predicted)), at: now };
      }
    }
    if (data.status === "tuning" && unplayed < waitingBytes) {
      data.status = "playing";
      host.heard();
      changed();
    }
    if (demuxer.isPaused() && unplayed <= QUEUE_LOW * SAMPLE_RATE * FRAME_BYTES) demuxer.resume();
    if (ended && unplayed === 0) host.ended();
  };
  const timer = setInterval(pump, PUMP_MS);
  timer.unref?.();
  // Stopping the player both aborts the download and ends the current track.
  let released = false;
  const finish = () => {
    if (released) return;
    released = true;
    clearInterval(timer);
    download.destroy();
    demuxer.destroy();
    decoder.free();
    // The device stays open for the next track; what this one left unplayed goes.
    output.clearQueue();
    signal.removeEventListener("abort", finish);
  };
  const playing: PlayingTrack = {
    end: finish,
    requeue: (reopen) => {
      const current = device();
      // What SDL has not played yet is the tail of `waiting`. It is made at the volume
      // now set before the queue is cleared, so that SDL does not run out of PCM
      // meanwhile. SDL's own short buffer past its queue may play again or be
      // skipped around a device switch.
      let tail = atVolume(Buffer.concat(waiting).subarray(waitingBytes - current.queued), data.volume);
      let target = current;
      if (reopen) target = output.reopen(loaded.audio);
      else {
        // SDL went on playing while the tail was made: queue only what it has not played.
        tail = tail.subarray(tail.length - current.queued);
        current.clear();
      }
      if (tail.length) target.putData(tail);
    },
  };
  host.started(playing);
  signal.addEventListener("abort", finish);
  const failTrack = (error: unknown) => {
    if (!signal.aborted && host.isCurrent(playing)) host.fail(error, track);
  };
  download.on("error", failTrack);
  demuxer.on("error", failTrack);
  demuxer.on("data", (packet: Buffer) => {
    if (!host.isCurrent(playing)) return;
    try {
      const pcm = decodePacket(decoder, packet);
      const heard = data.heard;
      if (heard && device().queued === 0) {
        // The queue ran dry: the device played silence until this PCM, which is
        // heard about a device buffer after SDL takes it; the clock went on.
        const silence = Math.max(0, Math.round(heardFrames(heard, Date.now()) + bufferedFrames() - takenFrames(0)));
        silentFrames += silence;
        addSilence(silence);
      }
      addLevels(pcm);
      waiting.push(pcm);
      waitingBytes += pcm.length;
      device().putData(atVolume(pcm, data.volume));
    } catch (error) {
      failTrack(error);
      return;
    }
    if (device().queued >= QUEUE_HIGH * SAMPLE_RATE * FRAME_BYTES) demuxer.pause();
  });
  demuxer.on("end", () => {
    if (!host.isCurrent(playing)) return;
    ended = true;
  });
  download.pipe(demuxer);
}
