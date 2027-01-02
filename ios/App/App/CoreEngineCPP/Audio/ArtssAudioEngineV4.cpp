#include "ArtssAudioEngineV4.hpp"
#include <algorithm>

#ifdef __APPLE__
#include <Accelerate/Accelerate.h>
#endif

namespace artss::v4::audio {

namespace {
inline float clampf(float v, float lo, float hi) noexcept {
    return v < lo ? lo : (v > hi ? hi : v);
}
inline float sanitizef(float v) noexcept {
    return std::isfinite(v) ? v : 0.0f;
}
} // namespace

void enableHardwareDenormalProtection() noexcept {
#if defined(__aarch64__) || defined(_M_ARM64)
    uint64_t fpcr = 0;
    __asm__ __volatile__("mrs %0, fpcr" : "=r"(fpcr));
    fpcr |= (1ULL << 24); // FZ (Flush-to-Zero)
    __asm__ __volatile__("msr fpcr, %0" : : "r"(fpcr));
#endif
}

void DeckTransportFsmV4::reset() noexcept {
    dropActive_.store(false, std::memory_order_release);
    loopBeats_.store(0.0f, std::memory_order_release);
    slipAnchorBeat_.store(0.0, std::memory_order_release);
    state_.store(static_cast<uint32_t>(DeckTransportStateV4::Stopped), std::memory_order_release);
    unlockEpoch_.fetch_add(1u, std::memory_order_acq_rel);
}

void DeckTransportFsmV4::setPlaying(bool playing) noexcept {
    if (!playing) {
        dropActive_.store(false, std::memory_order_release);
        loopBeats_.store(0.0f, std::memory_order_release);
        state_.store(static_cast<uint32_t>(DeckTransportStateV4::Stopped), std::memory_order_release);
        unlockEpoch_.fetch_add(1u, std::memory_order_acq_rel);
        return;
    }
    const auto cur = state();
    if (cur == DeckTransportStateV4::Stopped || cur == DeckTransportStateV4::DropRelease) {
        state_.store(static_cast<uint32_t>(DeckTransportStateV4::Playing), std::memory_order_release);
    }
}

bool DeckTransportFsmV4::setLoop(float beats, double currentBeat) noexcept {
    const float safeBeats = std::isfinite(beats) ? clampf(beats, 0.0f, 32.0f) : 0.0f;
    // Always clear any residual DROP latch atomically before updating loop state.
    dropActive_.store(false, std::memory_order_release);
    if (std::isfinite(currentBeat)) {
        slipAnchorBeat_.store(currentBeat, std::memory_order_release);
    }
    if (safeBeats <= 0.0f) {
        loopBeats_.store(0.0f, std::memory_order_release);
        const auto cur = state();
        if (cur != DeckTransportStateV4::Stopped) {
            state_.store(static_cast<uint32_t>(DeckTransportStateV4::Playing), std::memory_order_release);
        }
        unlockEpoch_.fetch_add(1u, std::memory_order_acq_rel);
        return true;
    }
    loopBeats_.store(safeBeats, std::memory_order_release);
    state_.store(static_cast<uint32_t>(DeckTransportStateV4::LoopActive), std::memory_order_release);
    unlockEpoch_.fetch_add(1u, std::memory_order_acq_rel);
    return true;
}

bool DeckTransportFsmV4::triggerDropBuildup(double currentBeat, float rollBeats) noexcept {
    const float safeRoll = std::isfinite(rollBeats) ? clampf(rollBeats, 0.03125f, 4.0f) : 0.5f;
    slipAnchorBeat_.store(std::isfinite(currentBeat) ? currentBeat : 0.0, std::memory_order_release);
    loopBeats_.store(safeRoll, std::memory_order_release);
    dropActive_.store(true, std::memory_order_release);
    state_.store(static_cast<uint32_t>(DeckTransportStateV4::DropBuildup), std::memory_order_release);
    return true;
}

double DeckTransportFsmV4::releaseDropAtomic(double currentBeat) noexcept {
    // Atomic single-quantum transition: DropBuildup -> DropRelease -> Playing.
    state_.store(static_cast<uint32_t>(DeckTransportStateV4::DropRelease), std::memory_order_release);
    const double anchor = slipAnchorBeat_.load(std::memory_order_acquire);
    const double target = std::isfinite(currentBeat) && currentBeat >= anchor ? currentBeat : anchor;
    const double snappedBeat = std::round(target * 4.0) / 4.0;
    loopBeats_.store(0.0f, std::memory_order_release);
    dropActive_.store(false, std::memory_order_release);
    slipAnchorBeat_.store(snappedBeat, std::memory_order_release);
    state_.store(static_cast<uint32_t>(DeckTransportStateV4::Playing), std::memory_order_release);
    unlockEpoch_.fetch_add(1u, std::memory_order_acq_rel);
    return snappedBeat;
}

void RealTimeAudioEngineV4::init(float sampleRate) noexcept {
    sampleRate_ = sampleRate > 8000.0f ? sampleRate : 48000.0f;
    rampRemaining_ = 0u;
    rampTotal_ = static_cast<uint32_t>(0.005f * sampleRate_);
    if (rampTotal_ < 64u) rampTotal_ = 64u;
    lookL_.fill(0.0f);
    lookR_.fill(0.0f);
    writeIdx_ = 0u;
    limiterEnv_ = 1.0f;
    slowLimiterEnv_ = 1.0f;
    deckFsms_[0].reset();
    deckFsms_[1].reset();
}

void RealTimeAudioEngineV4::triggerTransitionRamp(TransitionKind kind) noexcept {
    (void)kind;
    rampRemaining_ = rampTotal_;
}

float RealTimeAudioEngineV4::computeAutoGainDb(const float* left, const float* right, uint32_t frameCount, float targetRms) noexcept {
    if (!left || !right || frameCount == 0u) return 0.0f;
    double sumSq = 0.0;
#ifdef __APPLE__
    float sumSqL = 0.0f, sumSqR = 0.0f;
    vDSP_svesq(left, 1, &sumSqL, static_cast<vDSP_Length>(frameCount));
    vDSP_svesq(right, 1, &sumSqR, static_cast<vDSP_Length>(frameCount));
    sumSq = static_cast<double>(sumSqL) + static_cast<double>(sumSqR);
#else
    for (uint32_t i = 0; i < frameCount; ++i) {
        const float l = sanitizef(left[i]);
        const float r = sanitizef(right[i]);
        sumSq += static_cast<double>(l * l + r * r);
    }
#endif
    const double rms = std::sqrt(sumSq / (2.0 * static_cast<double>(frameCount)));
    if (rms < 1e-4) return 0.0f;
    const float db = static_cast<float>(20.0 * std::log10(static_cast<double>(targetRms) / rms));
    return clampf(db, -9.0f, 9.0f);
}

void RealTimeAudioEngineV4::mixDecksVectorized(
    const float* deckAL, const float* deckAR, float gainA,
    const float* deckBL, const float* deckBR, float gainB,
    float* outL, float* outR, uint32_t frameCount
) noexcept {
    if (!outL || !outR || frameCount == 0u) return;
#ifdef __APPLE__
    float gA = clampf(sanitizef(gainA), 0.0f, 2.0f);
    float gB = clampf(sanitizef(gainB), 0.0f, 2.0f);
    if (deckAL && deckBL) {
        vDSP_vsmsma(deckAL, 1, &gA, deckBL, 1, &gB, outL, 1, static_cast<vDSP_Length>(frameCount));
    }
    if (deckAR && deckBR) {
        vDSP_vsmsma(deckAR, 1, &gA, deckBR, 1, &gB, outR, 1, static_cast<vDSP_Length>(frameCount));
    }
#else
    for (uint32_t i = 0; i < frameCount; ++i) {
        outL[i] = sanitizef(deckAL[i]) * gainA + sanitizef(deckBL[i]) * gainB;
        outR[i] = sanitizef(deckAR[i]) * gainA + sanitizef(deckBR[i]) * gainB;
    }
#endif
}

void RealTimeAudioEngineV4::processMasterChain(float* left, float* right, uint32_t frameCount, float autoGainDb) noexcept {
    if (!left || !right || frameCount == 0u) return;
    enableHardwareDenormalProtection();
    const float autoGain = std::pow(10.0f, clampf(sanitizef(autoGainDb), -12.0f, 12.0f) / 20.0f);
    const float fastRel = 0.9965f;
    const float slowRel = 0.9996f;

    for (uint32_t i = 0; i < frameCount; ++i) {
        float ramp = 1.0f;
        if (rampRemaining_ > 0u) {
            const float p = 1.0f - static_cast<float>(rampRemaining_) / static_cast<float>(rampTotal_);
            ramp = 0.5f * (1.0f - std::cos(3.14159265f * p));
            --rampRemaining_;
        }

        float inL = sanitizef(left[i]) * autoGain * ramp;
        float inR = sanitizef(right[i]) * autoGain * ramp;

        // Soft clipper knee at 0.85
        if (std::abs(inL) > 0.85f) inL = std::tanh(inL);
        if (std::abs(inR) > 0.85f) inR = std::tanh(inR);

        // Inter-sample safe lookahead brickwall limiter (-0.3 dBFS) with dual-stage anti-pumping release
        const float peak = std::max(std::abs(inL), std::abs(inR));
        const float tgt = peak > kMasterCeilingLinearV4 ? (kMasterCeilingLinearV4 / peak) : 1.0f;
        slowLimiterEnv_ = (tgt < slowLimiterEnv_) ? tgt : (slowLimiterEnv_ * slowRel + tgt * (1.0f - slowRel));
        const float fastEnv = (tgt < limiterEnv_) ? tgt : (limiterEnv_ * fastRel + tgt * (1.0f - fastRel));
        limiterEnv_ = std::min(fastEnv, slowLimiterEnv_);

        const uint32_t rIdx = (writeIdx_ + 1u) & (kLookaheadSamplesV4 - 1u);
        const float outL = lookL_[rIdx] * limiterEnv_;
        const float outR = lookR_[rIdx] * limiterEnv_;

        lookL_[writeIdx_] = inL;
        lookR_[writeIdx_] = inR;
        writeIdx_ = rIdx;

        left[i] = clampf(outL, -kMasterCeilingLinearV4, kMasterCeilingLinearV4);
        right[i] = clampf(outR, -kMasterCeilingLinearV4, kMasterCeilingLinearV4);
    }
}

} // namespace artss::v4::audio
