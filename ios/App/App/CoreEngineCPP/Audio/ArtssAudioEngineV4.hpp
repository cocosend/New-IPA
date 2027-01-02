#ifndef ARTSS_AUDIO_ENGINE_V4_HPP
#define ARTSS_AUDIO_ENGINE_V4_HPP

#include <atomic>
#include <array>
#include <cmath>
#include <cstdint>

namespace artss::v4::audio {

inline constexpr float kMasterCeilingLinearV4 = 0.96605084f; // -0.3 dBFS
inline constexpr uint32_t kAntiClickSamplesV4 = 240u;       // 5 ms @ 48 kHz
inline constexpr uint32_t kLookaheadSamplesV4 = 64u;

enum class TransitionKind : uint32_t {
    Play = 0,
    Pause = 1,
    Cue = 2,
    HotCueJump = 3,
    LoopToggle = 4,
    EqKill = 5,
    FxToggle = 6,
    DeckLoad = 7
};

struct DspCommandV4 {
    uint32_t type{0};
    uint32_t deckIndex{0};
    float valueA{0.0f};
    float valueB{0.0f};
};

struct TelemetrySnapshotV4 {
    double playheadSample{0.0};
    double rmsLufs{0.0};
    float peakL{0.0f};
    float peakR{0.0f};
    float autoGainDb{0.0f};
};

template <typename T, std::size_t N>
class SpscQueueV4 {
    static_assert((N & (N - 1)) == 0, "N must be power of 2");
public:
    bool push(const T& item) noexcept {
        const auto h = head_.load(std::memory_order_relaxed);
        const auto next = (h + 1u) & (N - 1u);
        if (next == tail_.load(std::memory_order_acquire)) return false;
        ring_[h] = item;
        head_.store(next, std::memory_order_release);
        return true;
    }

    bool pop(T& out) noexcept {
        const auto t = tail_.load(std::memory_order_relaxed);
        if (t == head_.load(std::memory_order_acquire)) return false;
        out = ring_[t];
        tail_.store((t + 1u) & (N - 1u), std::memory_order_release);
        return true;
    }

private:
    alignas(64) std::atomic<std::size_t> head_{0};
    alignas(64) std::atomic<std::size_t> tail_{0};
    std::array<T, N> ring_{};
};

enum class DeckTransportStateV4 : uint32_t {
    Stopped = 0,
    Playing = 1,
    LoopActive = 2,
    SlipRollActive = 3,
    DropBuildup = 4,
    DropRelease = 5
};

class DeckTransportFsmV4 {
public:
    void reset() noexcept;
    void setPlaying(bool playing) noexcept;
    bool setLoop(float beats, double currentBeat) noexcept;
    bool triggerDropBuildup(double currentBeat, float rollBeats) noexcept;
    double releaseDropAtomic(double currentBeat) noexcept;

    DeckTransportStateV4 state() const noexcept {
        return static_cast<DeckTransportStateV4>(state_.load(std::memory_order_acquire));
    }
    float activeLoopBeats() const noexcept {
        return loopBeats_.load(std::memory_order_acquire);
    }
    bool isDropActive() const noexcept {
        return dropActive_.load(std::memory_order_acquire);
    }
    uint32_t unlockEpoch() const noexcept {
        return unlockEpoch_.load(std::memory_order_acquire);
    }

private:
    std::atomic<uint32_t> state_{static_cast<uint32_t>(DeckTransportStateV4::Stopped)};
    std::atomic<float> loopBeats_{0.0f};
    std::atomic<double> slipAnchorBeat_{0.0};
    std::atomic<bool> dropActive_{false};
    std::atomic<uint32_t> unlockEpoch_{0u};
};

class RealTimeAudioEngineV4 {
public:
    void init(float sampleRate) noexcept;
    void triggerTransitionRamp(TransitionKind kind) noexcept;
    DeckTransportFsmV4& deckFsm(uint32_t deckIndex) noexcept {
        return deckFsms_[deckIndex < 2u ? deckIndex : 0u];
    }
    float computeAutoGainDb(const float* left, const float* right, uint32_t frameCount, float targetRms = 0.25f) noexcept;
    void mixDecksVectorized(
        const float* deckAL, const float* deckAR, float gainA,
        const float* deckBL, const float* deckBR, float gainB,
        float* outL, float* outR, uint32_t frameCount
    ) noexcept;
    void processMasterChain(float* left, float* right, uint32_t frameCount, float autoGainDb) noexcept;

private:
    float sampleRate_{48000.0f};
    uint32_t rampRemaining_{0u};
    uint32_t rampTotal_{kAntiClickSamplesV4};
    std::array<float, kLookaheadSamplesV4> lookL_{};
    std::array<float, kLookaheadSamplesV4> lookR_{};
    uint32_t writeIdx_{0u};
    float limiterEnv_{1.0f};
    float slowLimiterEnv_{1.0f};
    std::array<DeckTransportFsmV4, 2> deckFsms_{};
};

void enableHardwareDenormalProtection() noexcept;

} // namespace artss::v4::audio

#endif
