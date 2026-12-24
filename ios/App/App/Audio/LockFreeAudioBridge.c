#include "LockFreeAudioBridge.h"

#include <math.h>
#include <stdatomic.h>
#include <stdlib.h>
#include <string.h>

#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

static const uint32_t kFlagPlaying    = 1u << 0;
static const uint32_t kFlagScratching = 1u << 1;
static const uint32_t kFlagTouching   = 1u << 2;

static inline uint64_t double_to_bits(double value) {
    uint64_t bits = 0;
    memcpy(&bits, &value, sizeof(bits));
    return bits;
}

static inline double bits_to_double(uint64_t bits) {
    double value = 0.0;
    memcpy(&value, &bits, sizeof(value));
    return value;
}

static inline uint32_t float_to_bits(float value) {
    uint32_t bits = 0;
    memcpy(&bits, &value, sizeof(bits));
    return bits;
}

static inline float bits_to_float(uint32_t bits) {
    float value = 0.0f;
    memcpy(&value, &bits, sizeof(value));
    return value;
}

static inline double sanitize_double(double v, double fallback) {
    return isfinite(v) ? v : fallback;
}

static inline float sanitize_float(float v, float fallback) {
    return isfinite(v) ? v : fallback;
}

static inline double clamp_double(double v, double lo, double hi) {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
}

static inline float clamp_float(float v, float lo, float hi) {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
}

static inline double wrap_playhead(double pos, uint32_t frameCount) {
    if (frameCount == 0u || !isfinite(pos)) {
        return 0.0;
    }
    double len = (double)frameCount;
    double wrapped = fmod(pos, len);
    if (wrapped < 0.0) {
        wrapped += len;
    }
    if (wrapped >= len) {
        wrapped = 0.0;
    }
    return wrapped;
}

static inline uint32_t wrap_index(int64_t index, uint32_t frameCount) {
    int64_t n = (int64_t)frameCount;
    int64_t m = index % n;
    if (m < 0) {
        m += n;
    }
    return (uint32_t)m;
}

/// 4-point Cubic Hermite (Catmull-Rom) interpolation.
static inline float hermite4(float ym1, float y0, float y1, float y2, float t) {
    float c0 = y0;
    float c1 = 0.5f * (y1 - ym1);
    float c2 = ym1 - 2.5f * y0 + 2.0f * y1 - 0.5f * y2;
    float c3 = 0.5f * (y2 - ym1) + 1.5f * (y0 - y1);
    return ((c3 * t + c2) * t + c1) * t + c0;
}

/// Soft ceiling limiter guaranteeing [-1.0, 1.0] and zero NaN/Inf.
static inline float sanitize_and_limit(float sample) {
    if (!isfinite(sample)) {
        return 0.0f;
    }
    if (sample > 0.92f || sample < -0.92f) {
        sample = tanhf(sample);
    }
    return clamp_float(sample, -1.0f, 1.0f);
}

typedef struct ArtssPcmBufferSlot {
    const float *left;
    const float *right;
    uint32_t frameCount;
    double sampleRate;
} ArtssPcmBufferSlot;

struct ArtssLockFreeAudioDeck {
    // Double-buffered PCM slots swapped atomically by control thread.
    ArtssPcmBufferSlot bufferSlots[2];
    _Atomic uint32_t activeSlotIndex;
    _Atomic uint32_t audioObservedSlot;
    _Atomic uint64_t audioRenderEpoch;

    // Session timing atomics.
    _Atomic uint64_t outputSampleRateBits;
    _Atomic uint64_t ioBufferDurationBits;
    _Atomic uint64_t outputLatencyBits;
    _Atomic uint64_t bluetoothOffsetBits;

    // Lock-free UI/Physics -> Audio input atomics.
    _Atomic uint64_t targetRateBits;
    _Atomic uint64_t targetPlatterAngleBits;
    _Atomic uint32_t gainBits;
    _Atomic uint32_t flags;
    _Atomic uint64_t pendingSeekSampleBits;
    _Atomic uint32_t seekGeneration;

    // Audio-thread private DSP state (touched ONLY inside artss_deck_render_frames).
    double playheadSample;
    double currentRate;
    int32_t prevRateSign;
    uint32_t lastProcessedSeekGen;
    uint32_t deClickRemaining;
    float deClickStartL;
    float deClickStartR;
    float lastOutL;
    float lastOutR;
    uint32_t waveformWriteCursor;
    float waveformRingLocal[ARTSS_WAVEFORM_RING_COUNT];

    // Lock-free Audio -> Metal/UI telemetry seqlock.
    _Atomic uint64_t telemetrySeq;
    ArtssAudioDeckTelemetry telemetrySnapshot;
};

ArtssLockFreeAudioDeck *artss_deck_create(double initialOutputSampleRate) {
    ArtssLockFreeAudioDeck *deck = (ArtssLockFreeAudioDeck *)calloc(1, sizeof(ArtssLockFreeAudioDeck));
    if (deck == NULL) {
        return NULL;
    }

    double safeRate = clamp_double(sanitize_double(initialOutputSampleRate, 48000.0), 8000.0, 192000.0);

    atomic_init(&deck->activeSlotIndex, 0u);
    atomic_init(&deck->audioObservedSlot, 0u);
    atomic_init(&deck->audioRenderEpoch, 0ull);

    atomic_init(&deck->outputSampleRateBits, double_to_bits(safeRate));
    atomic_init(&deck->ioBufferDurationBits, double_to_bits(0.0029));
    atomic_init(&deck->outputLatencyBits, double_to_bits(0.006));
    atomic_init(&deck->bluetoothOffsetBits, double_to_bits(0.0));

    atomic_init(&deck->targetRateBits, double_to_bits(0.0));
    atomic_init(&deck->targetPlatterAngleBits, double_to_bits(0.0));
    atomic_init(&deck->gainBits, float_to_bits(1.0f));
    atomic_init(&deck->flags, 0u);
    atomic_init(&deck->pendingSeekSampleBits, double_to_bits(0.0));
    atomic_init(&deck->seekGeneration, 0u);
    atomic_init(&deck->telemetrySeq, 0ull);

    deck->playheadSample = 0.0;
    deck->currentRate = 0.0;
    deck->prevRateSign = 0;
    deck->lastProcessedSeekGen = 0u;
    deck->deClickRemaining = 0u;
    deck->deClickStartL = 0.0f;
    deck->deClickStartR = 0.0f;
    deck->lastOutL = 0.0f;
    deck->lastOutR = 0.0f;
    deck->waveformWriteCursor = 0u;

    return deck;
}

void artss_deck_destroy(ArtssLockFreeAudioDeck *deck) {
    if (deck == NULL) {
        return;
    }
    free(deck);
}

void artss_deck_install_buffer(
    ArtssLockFreeAudioDeck *deck,
    const float *leftChannel,
    const float *rightChannel,
    uint32_t frameCount,
    double bufferSampleRate,
    const float **outRetiredLeft,
    const float **outRetiredRight
) {
    if (outRetiredLeft != NULL) *outRetiredLeft = NULL;
    if (outRetiredRight != NULL) *outRetiredRight = NULL;
    if (deck == NULL || leftChannel == NULL || rightChannel == NULL || frameCount < 4u) {
        return;
    }

    uint32_t currentIdx = atomic_load_explicit(&deck->activeSlotIndex, memory_order_relaxed);
    uint32_t nextIdx = currentIdx ^ 1u;

    // Any buffer sitting in nextIdx was already retired at least one swap ago.
    if (outRetiredLeft != NULL) *outRetiredLeft = deck->bufferSlots[nextIdx].left;
    if (outRetiredRight != NULL) *outRetiredRight = deck->bufferSlots[nextIdx].right;

    deck->bufferSlots[nextIdx].left = leftChannel;
    deck->bufferSlots[nextIdx].right = rightChannel;
    deck->bufferSlots[nextIdx].frameCount = frameCount;
    deck->bufferSlots[nextIdx].sampleRate = clamp_double(
        sanitize_double(bufferSampleRate, 48000.0),
        8000.0,
        192000.0
    );

    // Publish new slot atomically for audio thread.
    atomic_store_explicit(&deck->activeSlotIndex, nextIdx, memory_order_release);
}

void artss_deck_set_session_timing(
    ArtssLockFreeAudioDeck *deck,
    ArtssAudioSessionTiming timing
) {
    if (deck == NULL) return;
    double safeSr = clamp_double(sanitize_double(timing.outputSampleRate, 48000.0), 8000.0, 192000.0);
    double safeBuf = clamp_double(sanitize_double(timing.ioBufferDuration, 0.0029), 0.0005, 0.1);
    double safeLat = clamp_double(sanitize_double(timing.outputLatency, 0.006), 0.0, 0.5);
    double safeBt = clamp_double(sanitize_double(timing.bluetoothA2DPOffsetSeconds, 0.0), 0.0, 0.35);

    atomic_store_explicit(&deck->outputSampleRateBits, double_to_bits(safeSr), memory_order_relaxed);
    atomic_store_explicit(&deck->ioBufferDurationBits, double_to_bits(safeBuf), memory_order_relaxed);
    atomic_store_explicit(&deck->outputLatencyBits, double_to_bits(safeLat), memory_order_relaxed);
    atomic_store_explicit(&deck->bluetoothOffsetBits, double_to_bits(safeBt), memory_order_relaxed);
}

ArtssAudioSessionTiming artss_deck_get_session_timing(const ArtssLockFreeAudioDeck *deck) {
    ArtssAudioSessionTiming t;
    if (deck == NULL) {
        t.outputSampleRate = 48000.0;
        t.ioBufferDuration = 0.0029;
        t.outputLatency = 0.006;
        t.bluetoothA2DPOffsetSeconds = 0.0;
        return t;
    }
    t.outputSampleRate = bits_to_double(atomic_load_explicit(&deck->outputSampleRateBits, memory_order_relaxed));
    t.ioBufferDuration = bits_to_double(atomic_load_explicit(&deck->ioBufferDurationBits, memory_order_relaxed));
    t.outputLatency = bits_to_double(atomic_load_explicit(&deck->outputLatencyBits, memory_order_relaxed));
    t.bluetoothA2DPOffsetSeconds = bits_to_double(atomic_load_explicit(&deck->bluetoothOffsetBits, memory_order_relaxed));
    return t;
}

void artss_deck_publish_command(
    ArtssLockFreeAudioDeck *deck,
    ArtssAudioInputCommand command
) {
    if (deck == NULL) return;
    double safeRate = clamp_double(sanitize_double(command.targetRate, 0.0), -25.0, 25.0);
    double safeAngle = sanitize_double(command.targetPlatterAngle, 0.0);
    float safeGain = clamp_float(sanitize_float(command.gain, 1.0f), 0.0f, 1.5f);
    uint32_t packedFlags = (command.isPlaying ? kFlagPlaying : 0u)
        | (command.isScratching ? kFlagScratching : 0u)
        | (command.isTouching ? kFlagTouching : 0u);

    atomic_store_explicit(&deck->targetRateBits, double_to_bits(safeRate), memory_order_relaxed);
    atomic_store_explicit(&deck->targetPlatterAngleBits, double_to_bits(safeAngle), memory_order_relaxed);
    atomic_store_explicit(&deck->gainBits, float_to_bits(safeGain), memory_order_relaxed);
    atomic_store_explicit(&deck->flags, packedFlags, memory_order_release);
}

void artss_deck_request_seek(
    ArtssLockFreeAudioDeck *deck,
    double targetSample
) {
    if (deck == NULL) return;
    double safeSample = sanitize_double(targetSample, 0.0);
    atomic_store_explicit(&deck->pendingSeekSampleBits, double_to_bits(safeSample), memory_order_relaxed);
    atomic_fetch_add_explicit(&deck->seekGeneration, 1u, memory_order_release);
}

bool artss_deck_read_telemetry(
    const ArtssLockFreeAudioDeck *deck,
    ArtssAudioDeckTelemetry *outTelemetry
) {
    if (deck == NULL || outTelemetry == NULL) {
        return false;
    }

    // Bounded seqlock read (wait-free for audio writer, never stalls reader).
    for (int attempt = 0; attempt < 4; ++attempt) {
        uint64_t seq1 = atomic_load_explicit(&deck->telemetrySeq, memory_order_acquire);
        if ((seq1 & 1ull) != 0ull) {
            continue;
        }
        ArtssAudioDeckTelemetry copy = deck->telemetrySnapshot;
        atomic_thread_fence(memory_order_acquire);
        uint64_t seq2 = atomic_load_explicit(&deck->telemetrySeq, memory_order_relaxed);
        if (seq1 == seq2) {
            *outTelemetry = copy;
            return seq1 > 0ull;
        }
    }
    return false;
}

void artss_deck_render_frames(
    ArtssLockFreeAudioDeck *deck,
    uint32_t frameCount,
    uint64_t hostTimeAnchor,
    float *outLeft,
    float *outRight
) {
    if (frameCount == 0u || outLeft == NULL || outRight == NULL) {
        return;
    }
    if (deck == NULL) {
        memset(outLeft, 0, frameCount * sizeof(float));
        memset(outRight, 0, frameCount * sizeof(float));
        return;
    }

    // Mark render epoch odd (audio-thread active).
    atomic_fetch_add_explicit(&deck->audioRenderEpoch, 1ull, memory_order_acquire);

    uint32_t slotIdx = atomic_load_explicit(&deck->activeSlotIndex, memory_order_acquire);
    atomic_store_explicit(&deck->audioObservedSlot, slotIdx, memory_order_relaxed);
    const ArtssPcmBufferSlot slot = deck->bufferSlots[slotIdx];

    if (slot.left == NULL || slot.right == NULL || slot.frameCount < 4u) {
        memset(outLeft, 0, frameCount * sizeof(float));
        memset(outRight, 0, frameCount * sizeof(float));
        deck->lastOutL = 0.0f;
        deck->lastOutR = 0.0f;
        atomic_fetch_add_explicit(&deck->audioRenderEpoch, 1ull, memory_order_release);
        return;
    }

    // Load lock-free inputs from UI/Physics thread.
    const uint32_t flags = atomic_load_explicit(&deck->flags, memory_order_acquire);
    (void)flags;
    const double targetRate = clamp_double(
        sanitize_double(bits_to_double(atomic_load_explicit(&deck->targetRateBits, memory_order_relaxed)), 0.0),
        -25.0,
        25.0
    );
    const float gain = clamp_float(
        sanitize_float(bits_to_float(atomic_load_explicit(&deck->gainBits, memory_order_relaxed)), 1.0f),
        0.0f,
        1.5f
    );
    const double outputSr = clamp_double(
        sanitize_double(bits_to_double(atomic_load_explicit(&deck->outputSampleRateBits, memory_order_relaxed)), 48000.0),
        8000.0,
        192000.0
    );
    const double srRatio = slot.sampleRate / outputSr;

    // Check atomic seek generation -> trigger 64-sample cosine de-click ramp.
    const uint32_t seekGen = atomic_load_explicit(&deck->seekGeneration, memory_order_acquire);
    if (seekGen != deck->lastProcessedSeekGen) {
        deck->lastProcessedSeekGen = seekGen;
        double seekPos = bits_to_double(atomic_load_explicit(&deck->pendingSeekSampleBits, memory_order_relaxed));
        deck->playheadSample = wrap_playhead(seekPos, slot.frameCount);
        deck->deClickStartL = deck->lastOutL;
        deck->deClickStartR = deck->lastOutR;
        deck->deClickRemaining = (uint32_t)ARTSS_DECLICK_RAMP_SAMPLES;
    }

    // ~1.5 ms 1-pole sample-level rate smoothing (eliminates aliasing discontinuities without adding visual lag).
    const double rateTauSamples = fmax(outputSr * 0.0015, 1.0);
    const double rateAlpha = 1.0 - exp(-1.0 / rateTauSamples);

    const float *srcL = slot.left;
    const float *srcR = slot.right;
    const uint32_t bufFrames = slot.frameCount;

    double playhead = wrap_playhead(deck->playheadSample, bufFrames);
    double curRate = sanitize_double(deck->currentRate, 0.0);
    int32_t prevSign = deck->prevRateSign;
    uint32_t deClickRem = deck->deClickRemaining;
    float deClickStartL = deck->deClickStartL;
    float deClickStartR = deck->deClickStartR;
    float prevOutL = deck->lastOutL;
    float prevOutR = deck->lastOutR;

    double sumSquares = 0.0;
    float blockPeak = 0.0f;

    for (uint32_t i = 0u; i < frameCount; ++i) {
        curRate += rateAlpha * (targetRate - curRate);
        if (!isfinite(curRate)) {
            curRate = 0.0;
        }

        // Detect start / stop / instantaneous direction reversal -> trigger 64-sample de-click ramp.
        int32_t curSign = 0;
        if (curRate > 1e-4) {
            curSign = 1;
        } else if (curRate < -1e-4) {
            curSign = -1;
        }
        if (curSign != prevSign) {
            deClickStartL = prevOutL;
            deClickStartR = prevOutR;
            deClickRem = (uint32_t)ARTSS_DECLICK_RAMP_SAMPLES;
            prevSign = curSign;
        }

        float sampleL = 0.0f;
        float sampleR = 0.0f;

        if (curSign != 0) {
            double floorPos = floor(playhead);
            int64_t i0 = (int64_t)floorPos;
            float frac = (float)(playhead - floorPos);

            uint32_t im1 = wrap_index(i0 - 1, bufFrames);
            uint32_t idx0 = wrap_index(i0, bufFrames);
            uint32_t i1 = wrap_index(i0 + 1, bufFrames);
            uint32_t i2 = wrap_index(i0 + 2, bufFrames);

            sampleL = hermite4(srcL[im1], srcL[idx0], srcL[i1], srcL[i2], frac);
            sampleR = hermite4(srcR[im1], srcR[idx0], srcR[i1], srcR[i2], frac);

            // Smooth near-zero velocity gain taper to prevent DC step at stop boundary.
            double absRate = fabs(curRate);
            if (absRate < 0.015) {
                float taper = (float)(absRate / 0.015);
                sampleL *= taper;
                sampleR *= taper;
            }

            playhead = wrap_playhead(playhead + curRate * srRatio, bufFrames);
        }

        sampleL *= gain;
        sampleR *= gain;

        // 64-sample cosine de-click crossfade ramp on start/stop/reversal/seek.
        if (deClickRem > 0u) {
            float progress = (float)((uint32_t)ARTSS_DECLICK_RAMP_SAMPLES - deClickRem + 1u)
                / (float)ARTSS_DECLICK_RAMP_SAMPLES;
            float blend = 0.5f - 0.5f * cosf(progress * (float)M_PI);
            sampleL = deClickStartL * (1.0f - blend) + sampleL * blend;
            sampleR = deClickStartR * (1.0f - blend) + sampleR * blend;
            deClickRem--;
        }

        sampleL = sanitize_and_limit(sampleL);
        sampleR = sanitize_and_limit(sampleR);

        outLeft[i] = sampleL;
        outRight[i] = sampleR;
        prevOutL = sampleL;
        prevOutR = sampleR;

        double mono = 0.5 * ((double)sampleL + (double)sampleR);
        sumSquares += mono * mono;
        float absPeak = fmaxf(fabsf(sampleL), fabsf(sampleR));
        if (absPeak > blockPeak) {
            blockPeak = absPeak;
        }
    }

    deck->playheadSample = playhead;
    deck->currentRate = curRate;
    deck->prevRateSign = prevSign;
    deck->deClickRemaining = deClickRem;
    deck->deClickStartL = deClickStartL;
    deck->deClickStartR = deClickStartR;
    deck->lastOutL = prevOutL;
    deck->lastOutR = prevOutR;

    float rms = (float)sqrt(sumSquares / (double)frameCount);
    rms = clamp_float(sanitize_float(rms, 0.0f), 0.0f, 1.0f);

    // Push block envelope into 64-sample circular waveform ring (zero allocations).
    uint32_t cursor = deck->waveformWriteCursor;
    deck->waveformRingLocal[cursor] = clamp_float(blockPeak * 0.85f + rms * 0.35f, 0.0f, 1.0f);
    deck->waveformWriteCursor = (cursor + 1u) % (uint32_t)ARTSS_WAVEFORM_RING_COUNT;

    // Publish telemetry snapshot via wait-free seqlock.
    uint64_t seq = atomic_load_explicit(&deck->telemetrySeq, memory_order_relaxed);
    atomic_store_explicit(&deck->telemetrySeq, seq + 1ull, memory_order_release);

    deck->telemetrySnapshot.playheadSample = playhead;
    deck->telemetrySnapshot.instantAngularVelocity = curRate * ARTSS_OMEGA0_RAD_PER_SEC;
    deck->telemetrySnapshot.bufferSampleRate = slot.sampleRate;
    deck->telemetrySnapshot.hostTimeAnchor = hostTimeAnchor;
    deck->telemetrySnapshot.bufferFrameCount = bufFrames;
    deck->telemetrySnapshot.rmsEnergy = rms;
    for (uint32_t k = 0u; k < (uint32_t)ARTSS_WAVEFORM_RING_COUNT; ++k) {
        uint32_t ringIdx = (deck->waveformWriteCursor + k) % (uint32_t)ARTSS_WAVEFORM_RING_COUNT;
        deck->telemetrySnapshot.waveformRing[k] = deck->waveformRingLocal[ringIdx];
    }

    atomic_store_explicit(&deck->telemetrySeq, seq + 2ull, memory_order_release);
    atomic_fetch_add_explicit(&deck->audioRenderEpoch, 1ull, memory_order_release);
}
