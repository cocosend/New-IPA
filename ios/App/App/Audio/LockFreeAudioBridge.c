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

    // Part 3 lock-free Performance Pad & Mixer atomics.
    _Atomic uint32_t loopEnabled;
    _Atomic uint64_t loopStartBits;
    _Atomic uint64_t loopLengthBits;
    _Atomic uint64_t pendingJumpDeltaBits;
    _Atomic uint32_t jumpGeneration;
    _Atomic uint32_t toneFilterBits;
    _Atomic uint32_t eqLowBits;
    _Atomic uint32_t eqMidBits;
    _Atomic uint32_t eqHighBits;

    // Audio-thread private DSP state (touched ONLY inside artss_deck_render_frames).
    double playheadSample;
    double currentRate;
    int32_t prevRateSign;
    uint32_t lastProcessedSeekGen;
    uint32_t lastProcessedJumpGen;
    uint32_t deClickRemaining;
    float deClickStartL;
    float deClickStartR;
    float lastOutL;
    float lastOutR;
    float smoothedFilter;
    float smoothedEqLow;
    float smoothedEqMid;
    float smoothedEqHigh;
    float toneLpL;
    float toneLpR;
    float eqLowStateL;
    float eqLowStateR;
    float eqHighStateL;
    float eqHighStateR;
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
    atomic_init(&deck->loopEnabled, 0u);
    atomic_init(&deck->loopStartBits, double_to_bits(0.0));
    atomic_init(&deck->loopLengthBits, double_to_bits(0.0));
    atomic_init(&deck->pendingJumpDeltaBits, double_to_bits(0.0));
    atomic_init(&deck->jumpGeneration, 0u);
    atomic_init(&deck->toneFilterBits, float_to_bits(0.0f));
    atomic_init(&deck->eqLowBits, float_to_bits(1.0f));
    atomic_init(&deck->eqMidBits, float_to_bits(1.0f));
    atomic_init(&deck->eqHighBits, float_to_bits(1.0f));
    atomic_init(&deck->telemetrySeq, 0ull);

    deck->playheadSample = 0.0;
    deck->currentRate = 0.0;
    deck->prevRateSign = 0;
    deck->lastProcessedSeekGen = 0u;
    deck->lastProcessedJumpGen = 0u;
    deck->deClickRemaining = 0u;
    deck->deClickStartL = 0.0f;
    deck->deClickStartR = 0.0f;
    deck->lastOutL = 0.0f;
    deck->lastOutR = 0.0f;
    deck->smoothedFilter = 0.0f;
    deck->smoothedEqLow = 1.0f;
    deck->smoothedEqMid = 1.0f;
    deck->smoothedEqHigh = 1.0f;
    deck->toneLpL = 0.0f;
    deck->toneLpR = 0.0f;
    deck->eqLowStateL = 0.0f;
    deck->eqLowStateR = 0.0f;
    deck->eqHighStateL = 0.0f;
    deck->eqHighStateR = 0.0f;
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

void artss_deck_set_loop(
    ArtssLockFreeAudioDeck *deck,
    bool enabled,
    double startSample,
    double lengthSamples
) {
    if (deck == NULL) return;
    double safeStart = sanitize_double(startSample, 0.0);
    double safeLength = clamp_double(sanitize_double(lengthSamples, 0.0), 0.0, 48000000.0);
    atomic_store_explicit(&deck->loopStartBits, double_to_bits(safeStart), memory_order_relaxed);
    atomic_store_explicit(&deck->loopLengthBits, double_to_bits(safeLength), memory_order_relaxed);
    atomic_store_explicit(&deck->loopEnabled, (enabled && safeLength >= 64.0) ? 1u : 0u, memory_order_release);
}

void artss_deck_jump_samples(
    ArtssLockFreeAudioDeck *deck,
    double deltaSamples
) {
    if (deck == NULL) return;
    double safeDelta = clamp_double(sanitize_double(deltaSamples, 0.0), -48000000.0, 48000000.0);
    atomic_store_explicit(&deck->pendingJumpDeltaBits, double_to_bits(safeDelta), memory_order_relaxed);
    atomic_fetch_add_explicit(&deck->jumpGeneration, 1u, memory_order_release);
}

void artss_deck_set_tone_filter(
    ArtssLockFreeAudioDeck *deck,
    float filterNormalized
) {
    if (deck == NULL) return;
    float safeFilter = clamp_float(sanitize_float(filterNormalized, 0.0f), -1.0f, 1.0f);
    atomic_store_explicit(&deck->toneFilterBits, float_to_bits(safeFilter), memory_order_release);
}

void artss_deck_set_eq_gains(
    ArtssLockFreeAudioDeck *deck,
    float lowGain,
    float midGain,
    float highGain
) {
    if (deck == NULL) return;
    float safeLow = clamp_float(sanitize_float(lowGain, 1.0f), 0.0f, 2.0f);
    float safeMid = clamp_float(sanitize_float(midGain, 1.0f), 0.0f, 2.0f);
    float safeHigh = clamp_float(sanitize_float(highGain, 1.0f), 0.0f, 2.0f);
    atomic_store_explicit(&deck->eqLowBits, float_to_bits(safeLow), memory_order_relaxed);
    atomic_store_explicit(&deck->eqMidBits, float_to_bits(safeMid), memory_order_relaxed);
    atomic_store_explicit(&deck->eqHighBits, float_to_bits(safeHigh), memory_order_release);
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

    // Check atomic relative Beat Jump generation -> trigger 64-sample cosine de-click ramp.
    const uint32_t jumpGen = atomic_load_explicit(&deck->jumpGeneration, memory_order_acquire);
    if (jumpGen != deck->lastProcessedJumpGen) {
        deck->lastProcessedJumpGen = jumpGen;
        double jumpDelta = sanitize_double(
            bits_to_double(atomic_load_explicit(&deck->pendingJumpDeltaBits, memory_order_relaxed)),
            0.0
        );
        deck->playheadSample = wrap_playhead(deck->playheadSample + jumpDelta, slot.frameCount);
        deck->deClickStartL = deck->lastOutL;
        deck->deClickStartR = deck->lastOutR;
        deck->deClickRemaining = (uint32_t)ARTSS_DECLICK_RAMP_SAMPLES;
    }

    // Load lock-free loop, tone filter & 3-band EQ targets.
    const uint32_t loopOn = atomic_load_explicit(&deck->loopEnabled, memory_order_acquire);
    const double loopStart = wrap_playhead(
        bits_to_double(atomic_load_explicit(&deck->loopStartBits, memory_order_relaxed)),
        slot.frameCount
    );
    const double rawLoopLen = sanitize_double(
        bits_to_double(atomic_load_explicit(&deck->loopLengthBits, memory_order_relaxed)),
        0.0
    );
    const bool hasActiveLoop = (loopOn != 0u) && (rawLoopLen >= 64.0) && (slot.frameCount >= 64u);
    const double loopLen = hasActiveLoop ? clamp_double(rawLoopLen, 64.0, (double)slot.frameCount) : 0.0;

    const float targetFilter = clamp_float(
        sanitize_float(bits_to_float(atomic_load_explicit(&deck->toneFilterBits, memory_order_acquire)), 0.0f),
        -1.0f,
        1.0f
    );
    const float targetEqHigh = clamp_float(
        sanitize_float(bits_to_float(atomic_load_explicit(&deck->eqHighBits, memory_order_acquire)), 1.0f),
        0.0f,
        2.0f
    );
    const float targetEqLow = clamp_float(
        sanitize_float(bits_to_float(atomic_load_explicit(&deck->eqLowBits, memory_order_relaxed)), 1.0f),
        0.0f,
        2.0f
    );
    const float targetEqMid = clamp_float(
        sanitize_float(bits_to_float(atomic_load_explicit(&deck->eqMidBits, memory_order_relaxed)), 1.0f),
        0.0f,
        2.0f
    );

    // ~1.5 ms 1-pole sample-level rate smoothing (eliminates aliasing discontinuities without adding visual lag).
    const double rateTauSamples = fmax(outputSr * 0.0015, 1.0);
    const double rateAlpha = 1.0 - exp(-1.0 / rateTauSamples);
    const float paramAlpha = (float)(1.0 - exp(-1.0 / fmax(outputSr * 0.0025, 1.0)));

    // 1-pole crossover coefficients for 3-band EQ (280 Hz low split, 3200 Hz high split).
    const float eqAlphaLow = clamp_float((float)(1.0 - exp(-2.0 * M_PI * 280.0 / outputSr)), 0.0005f, 0.5f);
    const float eqAlphaHigh = clamp_float((float)(1.0 - exp(-2.0 * M_PI * 3200.0 / outputSr)), 0.001f, 0.85f);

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

    float smFilter = clamp_float(sanitize_float(deck->smoothedFilter, 0.0f), -1.0f, 1.0f);
    float smEqLow = clamp_float(sanitize_float(deck->smoothedEqLow, 1.0f), 0.0f, 2.0f);
    float smEqMid = clamp_float(sanitize_float(deck->smoothedEqMid, 1.0f), 0.0f, 2.0f);
    float smEqHigh = clamp_float(sanitize_float(deck->smoothedEqHigh, 1.0f), 0.0f, 2.0f);
    float toneLpL = sanitize_float(deck->toneLpL, 0.0f);
    float toneLpR = sanitize_float(deck->toneLpR, 0.0f);
    float eqLowStL = sanitize_float(deck->eqLowStateL, 0.0f);
    float eqLowStR = sanitize_float(deck->eqLowStateR, 0.0f);
    float eqHighStL = sanitize_float(deck->eqHighStateL, 0.0f);
    float eqHighStR = sanitize_float(deck->eqHighStateR, 0.0f);

    double sumSquares = 0.0;
    float blockPeak = 0.0f;

    for (uint32_t i = 0u; i < frameCount; ++i) {
        curRate += rateAlpha * (targetRate - curRate);
        if (!isfinite(curRate)) {
            curRate = 0.0;
        }

        smFilter += paramAlpha * (targetFilter - smFilter);
        smEqLow += paramAlpha * (targetEqLow - smEqLow);
        smEqMid += paramAlpha * (targetEqMid - smEqMid);
        smEqHigh += paramAlpha * (targetEqHigh - smEqHigh);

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

            double nextPlayhead = wrap_playhead(playhead + curRate * srRatio, bufFrames);

            // Seamless Auto Loop boundary wrap with 64-sample cosine de-click.
            if (hasActiveLoop) {
                double rel = nextPlayhead - loopStart;
                if (rel < 0.0) {
                    rel += (double)bufFrames;
                }
                if (rel >= loopLen) {
                    if (curSign > 0) {
                        double wrappedRel = fmod(rel, loopLen);
                        nextPlayhead = wrap_playhead(loopStart + wrappedRel, bufFrames);
                    } else {
                        nextPlayhead = wrap_playhead(loopStart + loopLen - 1.0, bufFrames);
                    }
                    deClickStartL = prevOutL;
                    deClickStartR = prevOutR;
                    deClickRem = (uint32_t)ARTSS_DECLICK_RAMP_SAMPLES;
                }
            }
            playhead = nextPlayhead;
        }

        // 3-band unity-transparent DJ EQ (exact pass-through when low == mid == high == 1.0).
        eqLowStL += eqAlphaLow * (sampleL - eqLowStL);
        eqLowStR += eqAlphaLow * (sampleR - eqLowStR);
        eqHighStL += eqAlphaHigh * (sampleL - eqHighStL);
        eqHighStR += eqAlphaHigh * (sampleR - eqHighStR);
        if (!isfinite(eqLowStL)) eqLowStL = 0.0f;
        if (!isfinite(eqLowStR)) eqLowStR = 0.0f;
        if (!isfinite(eqHighStL)) eqHighStL = 0.0f;
        if (!isfinite(eqHighStR)) eqHighStR = 0.0f;

        if (fabsf(smEqLow - 1.0f) > 1e-4f || fabsf(smEqMid - 1.0f) > 1e-4f || fabsf(smEqHigh - 1.0f) > 1e-4f) {
            float highL = sampleL - eqHighStL;
            float midL = eqHighStL - eqLowStL;
            float highR = sampleR - eqHighStR;
            float midR = eqHighStR - eqLowStR;
            sampleL = eqLowStL * smEqLow + midL * smEqMid + highL * smEqHigh;
            sampleR = eqLowStR * smEqLow + midR * smEqMid + highR * smEqHigh;
        }

        // Bipolar 1-pole DJ Tone Filter (-1.0 = LPF, 0.0 = bypass, +1.0 = HPF).
        if (smFilter < -0.004f) {
            float amt = -smFilter;
            float fc = 18000.0f * powf(220.0f / 18000.0f, amt);
            float alpha = clamp_float((float)(1.0 - exp(-2.0 * M_PI * (double)fc / outputSr)), 0.001f, 0.99f);
            toneLpL += alpha * (sampleL - toneLpL);
            toneLpR += alpha * (sampleR - toneLpR);
            float wet = clamp_float(amt * 12.0f, 0.0f, 1.0f);
            sampleL = sampleL * (1.0f - wet) + toneLpL * wet;
            sampleR = sampleR * (1.0f - wet) + toneLpR * wet;
        } else if (smFilter > 0.004f) {
            float amt = smFilter;
            float fc = 35.0f * powf(6500.0f / 35.0f, amt);
            float alpha = clamp_float((float)(1.0 - exp(-2.0 * M_PI * (double)fc / outputSr)), 0.001f, 0.99f);
            toneLpL += alpha * (sampleL - toneLpL);
            toneLpR += alpha * (sampleR - toneLpR);
            float hpL = sampleL - toneLpL;
            float hpR = sampleR - toneLpR;
            float wet = clamp_float(amt * 12.0f, 0.0f, 1.0f);
            sampleL = sampleL * (1.0f - wet) + hpL * wet;
            sampleR = sampleR * (1.0f - wet) + hpR * wet;
        } else {
            toneLpL += 0.25f * (sampleL - toneLpL);
            toneLpR += 0.25f * (sampleR - toneLpR);
        }
        if (!isfinite(toneLpL)) toneLpL = 0.0f;
        if (!isfinite(toneLpR)) toneLpR = 0.0f;

        sampleL *= gain;
        sampleR *= gain;

        // 64-sample cosine de-click crossfade ramp on start/stop/reversal/seek/loop/jump.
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
    deck->smoothedFilter = smFilter;
    deck->smoothedEqLow = smEqLow;
    deck->smoothedEqMid = smEqMid;
    deck->smoothedEqHigh = smEqHigh;
    deck->toneLpL = toneLpL;
    deck->toneLpR = toneLpR;
    deck->eqLowStateL = eqLowStL;
    deck->eqLowStateR = eqLowStR;
    deck->eqHighStateL = eqHighStL;
    deck->eqHighStateR = eqHighStR;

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
