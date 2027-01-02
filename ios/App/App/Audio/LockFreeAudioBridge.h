#ifndef ARTSS_LOCK_FREE_AUDIO_BRIDGE_H
#define ARTSS_LOCK_FREE_AUDIO_BRIDGE_H

#include <stdbool.h>
#include <stdint.h>
#include "../CoreBridgeObjCPP/ArtssCoreBridgeV4.h"

#ifdef __cplusplus
extern "C" {
#endif

/// Exact 64-sample cosine de-click ramp on start/stop/reverse/seek transitions.
#define ARTSS_DECLICK_RAMP_SAMPLES 64
/// Compact 64-sample radial waveform envelope ring shared with Metal `buffer(1)`.
#define ARTSS_WAVEFORM_RING_COUNT 64
/// Nominal 33 1/3 RPM angular velocity (rad/s) mirrored from JogPhysicsEngine.
#define ARTSS_OMEGA0_RAD_PER_SEC 3.490658503988659

/// Opaque lock-free per-deck audio state backed by C11 stdatomic fields.
typedef struct ArtssLockFreeAudioDeck ArtssLockFreeAudioDeck;

/// Input physics command published lock-free from UI/Physics thread into audio thread.
typedef struct ArtssAudioInputCommand {
    double targetRate;          // Effective playback rate (angularVelocity / omega0); negative = reverse, 0 = stop
    double targetPlatterAngle;  // Current continuous platter angle (rad)
    float gain;                 // Linear deck output gain [0.0, 1.5]
    uint32_t isPlaying;         // 1 if direct-drive motor energized
    uint32_t isScratching;      // 1 if finger holds inner vinyl platter
    uint32_t isTouching;        // 1 if finger touches platter or pitch rim
} ArtssAudioInputCommand;

/// Lock-free telemetry snapshot published by the real-time audio thread for Metal & UI.
typedef struct ArtssAudioDeckTelemetry {
    double playheadSample;                        // Fractional PCM frame index [0, frameCount)
    double instantAngularVelocity;                // Effective rad/s actually rendered by audio DSP
    double bufferSampleRate;                      // Source PCM sample rate (Hz)
    uint64_t hostTimeAnchor;                      // AudioTimeStamp.mHostTime from render callback
    uint32_t bufferFrameCount;                    // Active PCM buffer length in frames
    float rmsEnergy;                              // Block RMS energy [0.0, 1.0]
    float waveformRing[ARTSS_WAVEFORM_RING_COUNT];// 64-sample radial audio envelope for Metal
} ArtssAudioDeckTelemetry;

/// Session timing metadata stored atomically for phase-locked Metal synchronization.
typedef struct ArtssAudioSessionTiming {
    double outputSampleRate;
    double ioBufferDuration;
    double outputLatency;
    double bluetoothA2DPOffsetSeconds;
} ArtssAudioSessionTiming;

// MARK: - Lifecycle (Control Thread Only — Never Call from Audio Render Thread)

ArtssLockFreeAudioDeck * _Nullable artss_deck_create(double initialOutputSampleRate);
void artss_deck_destroy(ArtssLockFreeAudioDeck * _Nullable deck);

/// Installs a new pre-allocated non-interleaved stereo PCM buffer (L & R).
/// Returns the previous retired left/right pointers via outRetiredLeft/outRetiredRight once safe to free.
void artss_deck_install_buffer(
    ArtssLockFreeAudioDeck * _Nonnull deck,
    const float * _Nonnull leftChannel,
    const float * _Nonnull rightChannel,
    uint32_t frameCount,
    double bufferSampleRate,
    const float * _Nullable * _Nullable outRetiredLeft,
    const float * _Nullable * _Nullable outRetiredRight
);

/// Updates hardware session timing atomically (sampleRate, ioBufferDuration, outputLatency, A2DP offset).
void artss_deck_set_session_timing(
    ArtssLockFreeAudioDeck * _Nonnull deck,
    ArtssAudioSessionTiming timing
);

/// Reads current hardware session timing atomically.
ArtssAudioSessionTiming artss_deck_get_session_timing(
    const ArtssLockFreeAudioDeck * _Nonnull deck
);

// MARK: - Lock-Free Input & Seek (UI / Physics Thread)

/// Publishes the latest physics command atomically (zero locks, zero allocations).
void artss_deck_publish_command(
    ArtssLockFreeAudioDeck * _Nonnull deck,
    ArtssAudioInputCommand command
);

/// Requests an atomic playhead seek (triggers 64-sample de-click ramp in audio thread).
void artss_deck_request_seek(
    ArtssLockFreeAudioDeck * _Nonnull deck,
    double targetSample
);

/// Atomically configures a seamless sample-accurate auto loop `[startSample, startSample + lengthSamples)`.
void artss_deck_set_loop(
    ArtssLockFreeAudioDeck * _Nonnull deck,
    bool enabled,
    double startSample,
    double lengthSamples
);

/// Atomically requests a relative sample jump (Beat Jump) with a 64-sample cosine de-click ramp.
void artss_deck_jump_samples(
    ArtssLockFreeAudioDeck * _Nonnull deck,
    double deltaSamples
);

/// Atomically sets the bipolar deck tone filter (`-1.0` = LPF, `0.0` = bypass, `+1.0` = HPF).
void artss_deck_set_tone_filter(
    ArtssLockFreeAudioDeck * _Nonnull deck,
    float filterNormalized
);

/// Atomically sets 3-band DJ isolator/EQ linear gains (`[0.0, 2.0]`, unity `1.0`).
void artss_deck_set_eq_gains(
    ArtssLockFreeAudioDeck * _Nonnull deck,
    float lowGain,
    float midGain,
    float highGain
);

// MARK: - Lock-Free Telemetry Read (Metal Render / UI Thread)

/// Reads the latest audio-thread telemetry snapshot without blocking the audio thread.
bool artss_deck_read_telemetry(
    const ArtssLockFreeAudioDeck * _Nonnull deck,
    ArtssAudioDeckTelemetry * _Nonnull outTelemetry
);

// MARK: - Real-Time Audio Render Kernel (Audio Thread & Offline Stress Tests)

/// Strictly lock-free, allocation-free stereo scratch render kernel:
/// - 4-point Cubic Hermite (Catmull-Rom) fractional interpolation
/// - Bidirectional wrap across [0, bufferFrameCount)
/// - 64-sample cosine de-click ramp on start/stop/reversal/seek
/// - NaN/Inf sanitizer + soft tanh ceiling clamp [-1.0, 1.0]
void artss_deck_render_frames(
    ArtssLockFreeAudioDeck * _Nonnull deck,
    uint32_t frameCount,
    uint64_t hostTimeAnchor,
    float * _Nonnull outLeft,
    float * _Nonnull outRight
);

// MARK: - C++20 DSP Core & 240Hz Physics Bridge (CoreEngineCPP)

void artss_cpp_init_dsp(float sampleRate);
void artss_cpp_set_fx(uint32_t fxType, float x, float y, float bpm, bool freeze, bool active);
void artss_cpp_process_master_block(
    float * _Nonnull left,
    float * _Nonnull right,
    uint32_t frameCount,
    float autoGainDb
);
double artss_cpp_compute_phase_error(double beatPosA, double beatPosB);
float artss_cpp_master_ceiling_linear(void);
double artss_cpp_step_jog_angle(
    double currentAngle,
    double angularVelocity,
    double dtSeconds,
    bool isPlaying
);

#ifdef __cplusplus
}
#endif

#endif /* ARTSS_LOCK_FREE_AUDIO_BRIDGE_H */
