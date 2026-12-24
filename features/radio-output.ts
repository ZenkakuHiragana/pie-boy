/**
 * The output device the radio plays on. It is the system's default (SDL follows
 * it when it changes) until one is picked on the OUTPUT page; the pick lasts as long
 * as the radio and is not saved. A source opens the device for its first track and
 * keeps it open for the tracks after it, until it stops or another device is picked.
 * Picking another device, or another volume, while a track plays queues the PCM not
 * yet played again (PlayingTrack.requeue), so the track goes on.
 */
import type { Sdl } from "@kmamal/sdl";
import { sanitize } from "../state/core.ts";
import { CHANNELS, type OutputDevice, type RadioCore, SAMPLE_RATE, SYSTEM_DEFAULT, messageOf } from "./radio-data.ts";
import { loadPackages } from "./radio-packages.ts";

/** The output devices SDL sees now, after SYSTEM_DEFAULT. */
function outputDevices(audio: Sdl.Audio.Module): OutputDevice[] {
  const named = audio.devices.filter((device) => device.type === "playback" && device.name);
  return [SYSTEM_DEFAULT, ...named.map((device) => ({ name: device.name!, label: sanitize(device.name!) }))];
}

export interface AudioOutput {
  /** The device open now; one that closed is an error. */
  device(): Sdl.Audio.AudioPlaybackInstance;
  /** Open the device unless it is open. */
  ensureOpen(audio: Sdl.Audio.Module): void;
  /** Close the device and open the one picked now. */
  reopen(audio: Sdl.Audio.Module): Sdl.Audio.AudioPlaybackInstance;
  /** Drop what the open device has not played yet. */
  clearQueue(): void;
  close(): void;
  /** Whether the music plays on `device`, or will. */
  playsOn(device: OutputDevice): boolean;
  /** Pick `device` for what is opened next; returns whether it is another device than the one picked. */
  pick(device: OutputDevice): boolean;
  /** List the output devices again in `data.outputs`. */
  list(): void;
}

export function createOutput(core: RadioCore): AudioOutput {
  const { data, changed } = core;
  /** The device the source plays on, from its first track until it stops or another device is picked. */
  let output: Sdl.Audio.AudioPlaybackInstance | undefined;
  /** The device picked on the OUTPUT page; null plays on the system's default. */
  let picked: string | null = null;

  /** Open the picked device, or the default when the picked one is gone, for 48 kHz stereo 16-bit PCM. */
  const open = (audio: Sdl.Audio.Module): Sdl.Audio.AudioPlaybackInstance => {
    if (picked !== null && !outputDevices(audio).some((device) => device.name === picked)) {
      picked = null;
      // OUTPUT's ♪ moves to SYSTEM DEFAULT.
      changed();
    }
    const device: Sdl.Audio.PlaybackDevice = picked === null ? { type: "playback" } : { type: "playback", name: picked };
    const opened = audio.openDevice(device, { channels: CHANNELS, frequency: SAMPLE_RATE, format: "s16" });
    opened.play();
    return opened;
  };

  const device = () => {
    if (!output || output.closed) throw new Error("audio device: closed");
    return output;
  };

  return {
    device,
    ensureOpen: (audio) => {
      if (!output || output.closed) output = open(audio);
    },
    reopen: (audio) => {
      device().close();
      output = open(audio);
      return output;
    },
    clearQueue: () => {
      if (output && !output.closed) output.clearQueue();
    },
    close: () => {
      if (output && !output.closed) output.close();
      output = undefined;
    },
    playsOn: (device) => device.name === picked,
    pick: (device) => {
      if (device.name === picked) return false;
      picked = device.name;
      return true;
    },
    list: () => {
      data.outputs = { ...data.outputs, loading: true, error: undefined };
      changed();
      void (async () => {
        try {
          data.outputs = { devices: outputDevices((await loadPackages()).audio), loading: false };
        } catch (error) {
          data.outputs = { devices: data.outputs.devices, loading: false, error: messageOf(error) };
        }
        changed();
      })();
    },
  };
}
