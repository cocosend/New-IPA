#ifndef ARTSS_CPP_DSP_CORE_HPP
#define ARTSS_CPP_DSP_CORE_HPP

#include <atomic>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstring>

namespace artss::dsp {

/// Ceiling constant: -0.3 dBFS = 10^(-0.3 / 20)
inline constexpr float kMasterCeilingLinear = 0.96605084f;
/// 5 ms anti-click gain ramp at 48 kHz (240 samples)
inline constexpr uint32_t kAntiClickRampSamples = 240u;
/// Lookahead limiter buffer size (64 samples ~ 1.33 ms @ 48 kHz)
inline constexpr uint32_t kLookaheadSamples = 64u;
/// Maximum delay line samples (2.0 s @ 48 kHz)
inline constexpr uint32_t kMaxDelaySamples = 96000u;

enum class FxType : uint32_t {
    None = 0,
    EchoTapeDelay = 1,
    Flanger = 2,
    Phaser = 3,
    WashOutReverb = 4,
    Bitcrusher = 5,
    GateTrans = 6,
    SlipRoll = 7,
    VinylBrake = 8
};

/// Lock-free Single-Producer Single-Consumer ring buffer (C++20 std::atomic, zero heap allocs, zero mutexes).
template <typename T, std::size_t Capacity>
class SpscRingBuffer {
    static_assert((Capacity & (Capacity - 1)) == 0, "Capacity must be a power of 2");
public:
    bool push(const T& item) noexcept {
        const std::size_t head = head_.load(std::memory_order_relaxed);
        const std::size_t next = (head + 1u) & (Capacity - 1u);
        if (next == tail_.load(std::memory_order_acquire)) {
            return false;
        }
        buffer_[head] = item;
        head_.store(next, std::memory_order_release);
        return true;
    }

    bool pop(T& out) noexcept {
        const std::size_t tail = tail_.load(std::memory_order_relaxed);
        if (tail == head_.load(std::memory_order_acquire)) {
            return false;
        }
        out = buffer_[tail];
        tail_.store((tail + 1u) & (Capacity - 1u), std::memory_order_release);
        return true;
    }

    void reset() noexcept {
        head_.store(0u, std::memory_order_release);
        tail_.store(0u, std::memory_order_release);
    }

private:
    alignas(64) std::atomic<std::size_t> head_{0};
    alignas(64) std::atomic<std::size_t> tail_{0};
    std::array<T, Capacity> buffer_{};
};

/// Parameter command pushed lock-free from UI/Domain into the C++20 DSP thread.
struct DspControlEvent {
    uint32_t kind{0}; // 0=fx, 1=filter, 2=eq, 3=rampTrigger
    uint32_t paramA{0};
    float valueA{0.0f};
    float valueB{0.0f};
};

/// Sample-accurate beat-grid & phase sync state.
struct PhaseSyncState {
    double deckABpm{128.0};
    double deckBBpm{128.0};
    double deckABeatPos{0.0};
    double deckBBeatPos{0.0};
    double phaseErrorNormalized{0.0}; // [-0.5, +0.5]
    bool syncLocked{false};
};

/// 5 ms Anti-Click Gain Ramp processor (cosine S-curve).
class AntiClickRamp {
public:
    void trigger(uint32_t rampSamples = kAntiClickRampSamples) noexcept {
        totalSamples_ = rampSamples > 0u ? rampSamples : 1u;
        remaining_ = totalSamples_;
    }

    inline float nextGain() noexcept {
        if (remaining_ == 0u) {
            return 1.0f;
        }
        const float progress = 1.0f - (static_cast<float>(remaining_) / static_cast<float>(totalSamples_));
        --remaining_;
        // Smooth raised-cosine fade-in [0 -> 1]
        return 0.5f * (1.0f - std::cos(3.14159265f * progress));
    }

    bool isActive() const noexcept { return remaining_ > 0u; }

private:
    uint32_t totalSamples_{kAntiClickRampSamples};
    uint32_t remaining_{0u};
};

/// Dual-mode Resonant Filter (LPF/HPF) + 3-Band Isolator / Kill EQ.
class DeckFilterAndIsolator {
public:
    void setSampleRate(float sr) noexcept { sampleRate_ = sr > 8000.0f ? sr : 48000.0f; }
    void setFilter(float normalized, float resonanceQ = 0.707f) noexcept;
    void setEq(float low, float mid, float high) noexcept;
    void process(float& left, float& right) noexcept;

private:
    float sampleRate_{48000.0f};
    float filterNorm_{0.0f};
    float resonance_{0.707f};
    float lowGain_{1.0f};
    float midGain_{1.0f};
    float highGain_{1.0f};

    // State-variable filter states (L/R)
    float svfLowL_{0.0f}, svfBandL_{0.0f};
    float svfLowR_{0.0f}, svfBandR_{0.0f};
    // 3-band crossover states (L/R)
    float lpLowL_{0.0f}, lpHighL_{0.0f};
    float lpLowR_{0.0f}, lpHighR_{0.0f};
};

/// Master soft-clip + lookahead brickwall limiter (-0.3 dBFS ceiling) + auto-gain normalization.
class MasterLookaheadLimiter {
public:
    void reset() noexcept;
    void processBlock(float* left, float* right, uint32_t frameCount, float autoGainDb = 0.0f) noexcept;

private:
    std::array<float, kLookaheadSamples> delayL_{};
    std::array<float, kLookaheadSamples> delayR_{};
    uint32_t writeIdx_{0u};
    float envelope_{1.0f};
};

/// Next-gen beat-synced C++20 DSP FX processor (8 FX modes + XY modulation + freeze).
class BeatSyncedFxProcessor {
public:
    void reset() noexcept;
    void setSampleRate(float sr) noexcept { sampleRate_ = sr > 8000.0f ? sr : 48000.0f; }
    void configure(FxType type, float x, float y, float bpm, bool freeze, bool active) noexcept;
    void processBlock(float* left, float* right, uint32_t frameCount) noexcept;

private:
    float sampleRate_{48000.0f};
    FxType activeType_{FxType::None};
    float paramX_{0.5f};
    float paramY_{0.5f};
    float bpm_{128.0f};
    bool freeze_{false};
    bool active_{false};
    float wetMix_{0.0f};
    float phase_{0.0f};
    float gatePhase_{0.0f};
    float crushHoldL_{0.0f};
    float crushHoldR_{0.0f};
    uint32_t crushCounter_{0u};
    uint32_t delayWriteIdx_{0u};
    uint32_t rollWriteIdx_{0u};
    uint32_t rollReadIdx_{0u};
    std::array<float, kMaxDelaySamples> delayBufL_{};
    std::array<float, kMaxDelaySamples> delayBufR_{};
    std::array<float, 4> apStateL_{};
    std::array<float, 4> apStateR_{};
};

} // namespace artss::dsp

extern "C" {
    void artss_cpp_init_dsp(float sampleRate);
    void artss_cpp_set_fx(uint32_t fxType, float x, float y, float bpm, bool freeze, bool active);
    void artss_cpp_process_master_block(float* left, float* right, uint32_t frameCount, float autoGainDb);
    double artss_cpp_compute_phase_error(double beatPosA, double beatPosB);
    float artss_cpp_master_ceiling_linear(void);
}

#endif /* ARTSS_CPP_DSP_CORE_HPP */
