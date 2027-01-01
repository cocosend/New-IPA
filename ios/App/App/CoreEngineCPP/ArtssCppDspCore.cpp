#include "ArtssCppDspCore.hpp"
#include <algorithm>

namespace artss::dsp {

namespace {
inline float clampf(float v, float lo, float hi) noexcept {
    return v < lo ? lo : (v > hi ? hi : v);
}

inline float sanitize(float v) noexcept {
    return std::isfinite(v) ? v : 0.0f;
}
} // namespace

void DeckFilterAndIsolator::setFilter(float normalized, float resonanceQ) noexcept {
    filterNorm_ = clampf(sanitize(normalized), -1.0f, 1.0f);
    resonance_ = clampf(sanitize(resonanceQ), 0.5f, 8.0f);
}

void DeckFilterAndIsolator::setEq(float low, float mid, float high) noexcept {
    lowGain_ = clampf(sanitize(low), 0.0f, 2.0f);
    midGain_ = clampf(sanitize(mid), 0.0f, 2.0f);
    highGain_ = clampf(sanitize(high), 0.0f, 2.0f);
}

void DeckFilterAndIsolator::process(float& left, float& right) noexcept {
    // 3-band isolator crossover (250 Hz & 2.5 kHz)
    const float alphaLow = 1.0f - std::exp(-6.2831853f * 250.0f / sampleRate_);
    const float alphaHigh = 1.0f - std::exp(-6.2831853f * 2500.0f / sampleRate_);

    lpLowL_ += alphaLow * (left - lpLowL_);
    lpHighL_ += alphaHigh * (left - lpHighL_);
    const float midL = lpHighL_ - lpLowL_;
    const float highL = left - lpHighL_;
    left = lpLowL_ * lowGain_ + midL * midGain_ + highL * highGain_;

    lpLowR_ += alphaLow * (right - lpLowR_);
    lpHighR_ += alphaHigh * (right - lpHighR_);
    const float midR = lpHighR_ - lpLowR_;
    const float highR = right - lpHighR_;
    right = lpLowR_ * lowGain_ + midR * midGain_ + highR * highGain_;

    // Dual-mode resonant SVF filter
    if (std::abs(filterNorm_) > 0.015f) {
        const bool isHpf = filterNorm_ > 0.0f;
        const float t = std::abs(filterNorm_);
        const float cutoffHz = isHpf
            ? 28.0f * std::pow(18000.0f / 28.0f, t * 0.88f)
            : 20000.0f * std::pow(80.0f / 20000.0f, t * 0.92f);
        const float g = std::tan(3.14159265f * clampf(cutoffHz, 20.0f, sampleRate_ * 0.44f) / sampleRate_);
        const float k = 1.0f / resonance_;
        const float a1 = 1.0f / (1.0f + g * (g + k));
        const float a2 = g * a1;
        const float a3 = g * a2;

        // Left
        const float v3L = left - svfBandL_;
        const float v1L = a1 * svfLowL_ + a2 * v3L;
        const float v2L = svfBandL_ + a2 * svfLowL_ + a3 * v3L;
        svfLowL_ = 2.0f * v1L - svfLowL_;
        svfBandL_ = 2.0f * v2L - svfBandL_;
        left = isHpf ? (left - k * v1L - v2L) : v2L;

        // Right
        const float v3R = right - svfBandR_;
        const float v1R = a1 * svfLowR_ + a2 * v3R;
        const float v2R = svfBandR_ + a2 * svfLowR_ + a3 * v3R;
        svfLowR_ = 2.0f * v1R - svfLowR_;
        svfBandR_ = 2.0f * v2R - svfBandR_;
        right = isHpf ? (right - k * v1R - v2R) : v2R;
    }
}

void MasterLookaheadLimiter::reset() noexcept {
    delayL_.fill(0.0f);
    delayR_.fill(0.0f);
    writeIdx_ = 0u;
    envelope_ = 1.0f;
}

void MasterLookaheadLimiter::processBlock(float* left, float* right, uint32_t frameCount, float autoGainDb) noexcept {
    const float autoGainLin = std::pow(10.0f, clampf(autoGainDb, -12.0f, 12.0f) / 20.0f);
    const float releaseCoeff = 0.9992f;

    for (uint32_t i = 0; i < frameCount; ++i) {
        float inL = sanitize(left[i]) * autoGainLin;
        float inR = sanitize(right[i]) * autoGainLin;

        // Warm soft-clip stage before brickwall lookahead
        if (std::abs(inL) > 0.85f) inL = std::tanh(inL);
        if (std::abs(inR) > 0.85f) inR = std::tanh(inR);

        const float peak = std::max(std::abs(inL), std::abs(inR));
        const float targetGain = peak > kMasterCeilingLinear ? (kMasterCeilingLinear / peak) : 1.0f;
        if (targetGain < envelope_) {
            envelope_ = targetGain; // Instant lookahead attack
        } else {
            envelope_ = envelope_ * releaseCoeff + targetGain * (1.0f - releaseCoeff);
        }

        const uint32_t readIdx = (writeIdx_ + 1u) & (kLookaheadSamples - 1u);
        const float outL = delayL_[readIdx] * envelope_;
        const float outR = delayR_[readIdx] * envelope_;

        delayL_[writeIdx_] = inL;
        delayR_[writeIdx_] = inR;
        writeIdx_ = readIdx;

        left[i] = clampf(outL, -kMasterCeilingLinear, kMasterCeilingLinear);
        right[i] = clampf(outR, -kMasterCeilingLinear, kMasterCeilingLinear);
    }
}

void BeatSyncedFxProcessor::reset() noexcept {
    delayBufL_.fill(0.0f);
    delayBufR_.fill(0.0f);
    apStateL_.fill(0.0f);
    apStateR_.fill(0.0f);
    wetMix_ = 0.0f;
    phase_ = 0.0f;
    gatePhase_ = 0.0f;
    delayWriteIdx_ = 0u;
    rollWriteIdx_ = 0u;
    rollReadIdx_ = 0u;
}

void BeatSyncedFxProcessor::configure(FxType type, float x, float y, float bpm, bool freeze, bool active) noexcept {
    activeType_ = type;
    paramX_ = clampf(sanitize(x), 0.0f, 1.0f);
    paramY_ = clampf(sanitize(y), 0.0f, 1.0f);
    bpm_ = clampf(sanitize(bpm), 40.0f, 220.0f);
    freeze_ = freeze;
    active_ = active;
}

void BeatSyncedFxProcessor::processBlock(float* left, float* right, uint32_t frameCount) noexcept {
    const float targetWet = active_ ? clampf(0.15f + 0.85f * paramY_, 0.0f, 1.0f) : 0.0f;
    const float beatSamples = (60.0f / bpm_) * sampleRate_;
    const float delayTimeSamples = clampf(beatSamples * (paramX_ < 0.33f ? 0.25f : (paramX_ < 0.66f ? 0.5f : 0.75f)), 64.0f, static_cast<float>(kMaxDelaySamples - 2));
    const uint32_t dSamples = static_cast<uint32_t>(delayTimeSamples);

    for (uint32_t i = 0; i < frameCount; ++i) {
        // 5ms smooth wet/dry anti-click ramp
        wetMix_ += (targetWet - wetMix_) * 0.008f;
        const float inL = sanitize(left[i]);
        const float inR = sanitize(right[i]);
        float fxL = inL;
        float fxR = inR;

        switch (activeType_) {
            case FxType::EchoTapeDelay: {
                const uint32_t rIdx = (delayWriteIdx_ + kMaxDelaySamples - dSamples) % kMaxDelaySamples;
                const float tapL = delayBufL_[rIdx];
                const float tapR = delayBufR_[rIdx];
                const float fb = freeze_ ? 0.96f : (0.30f + 0.52f * paramX_);
                delayBufL_[delayWriteIdx_] = (freeze_ ? 0.0f : inL) + tapR * fb;
                delayBufR_[delayWriteIdx_] = (freeze_ ? 0.0f : inR) + tapL * fb;
                fxL = tapL;
                fxR = tapR;
                break;
            }
            case FxType::Flanger: {
                phase_ += 0.35f / sampleRate_;
                if (phase_ >= 1.0f) phase_ -= 1.0f;
                const float lfo = 0.5f + 0.5f * std::sin(6.2831853f * phase_);
                const uint32_t flDelay = static_cast<uint32_t>(24.0f + lfo * (48.0f + 180.0f * paramX_));
                const uint32_t rIdx = (delayWriteIdx_ + kMaxDelaySamples - flDelay) % kMaxDelaySamples;
                delayBufL_[delayWriteIdx_] = inL + delayBufL_[rIdx] * 0.45f;
                delayBufR_[delayWriteIdx_] = inR + delayBufR_[rIdx] * 0.45f;
                fxL = 0.5f * (inL + delayBufL_[rIdx]);
                fxR = 0.5f * (inR + delayBufR_[rIdx]);
                break;
            }
            case FxType::Phaser: {
                phase_ += (0.4f + 2.5f * paramX_) / sampleRate_;
                if (phase_ >= 1.0f) phase_ -= 1.0f;
                const float coeff = -0.6f + 0.45f * std::sin(6.2831853f * phase_);
                float sL = inL, sR = inR;
                for (int st = 0; st < 4; ++st) {
                    const float yL = coeff * sL + apStateL_[st];
                    apStateL_[st] = sL - coeff * yL;
                    sL = yL;
                    const float yR = coeff * sR + apStateR_[st];
                    apStateR_[st] = sR - coeff * yR;
                    sR = yR;
                }
                fxL = 0.5f * (inL + sL);
                fxR = 0.5f * (inR + sR);
                break;
            }
            case FxType::WashOutReverb: {
                const uint32_t r1 = (delayWriteIdx_ + kMaxDelaySamples - 1553u) % kMaxDelaySamples;
                const uint32_t r2 = (delayWriteIdx_ + kMaxDelaySamples - 2311u) % kMaxDelaySamples;
                const float fb = freeze_ ? 0.94f : (0.55f + 0.30f * paramX_);
                const float verbL = 0.5f * (delayBufL_[r1] + delayBufR_[r2]);
                const float verbR = 0.5f * (delayBufR_[r1] + delayBufL_[r2]);
                delayBufL_[delayWriteIdx_] = (freeze_ ? 0.0f : inL * 0.5f) + verbL * fb;
                delayBufR_[delayWriteIdx_] = (freeze_ ? 0.0f : inR * 0.5f) + verbR * fb;
                fxL = verbL;
                fxR = verbR;
                break;
            }
            case FxType::Bitcrusher: {
                const uint32_t holdN = 1u + static_cast<uint32_t>(paramX_ * 14.0f);
                if (crushCounter_ % holdN == 0u) {
                    const float levels = 4.0f + (1.0f - paramX_) * 60.0f;
                    crushHoldL_ = std::round(inL * levels) / levels;
                    crushHoldR_ = std::round(inR * levels) / levels;
                }
                ++crushCounter_;
                fxL = crushHoldL_;
                fxR = crushHoldR_;
                break;
            }
            case FxType::GateTrans: {
                gatePhase_ += (bpm_ / 60.0f) * 4.0f / sampleRate_;
                if (gatePhase_ >= 1.0f) gatePhase_ -= 1.0f;
                const float env = gatePhase_ < (0.25f + 0.55f * paramX_) ? 1.0f : 0.08f;
                fxL = inL * env;
                fxR = inR * env;
                break;
            }
            case FxType::SlipRoll: {
                const uint32_t rollLen = std::max(512u, dSamples / 2u);
                const uint32_t rIdx = (rollReadIdx_ % rollLen);
                if (!active_) {
                    delayBufL_[rollWriteIdx_ % rollLen] = inL;
                    delayBufR_[rollWriteIdx_ % rollLen] = inR;
                }
                fxL = delayBufL_[rIdx];
                fxR = delayBufR_[rIdx];
                ++rollWriteIdx_;
                ++rollReadIdx_;
                break;
            }
            case FxType::VinylBrake:
            case FxType::None:
            default:
                break;
        }

        delayWriteIdx_ = (delayWriteIdx_ + 1u) % kMaxDelaySamples;
        left[i] = inL * (1.0f - wetMix_) + fxL * wetMix_;
        right[i] = inR * (1.0f - wetMix_) + fxR * wetMix_;
    }
}

namespace {
BeatSyncedFxProcessor gFxProcessor;
MasterLookaheadLimiter gMasterLimiter;
} // namespace

} // namespace artss::dsp

extern "C" {

void artss_cpp_init_dsp(float sampleRate) {
    artss::dsp::gFxProcessor.setSampleRate(sampleRate);
    artss::dsp::gFxProcessor.reset();
    artss::dsp::gMasterLimiter.reset();
}

void artss_cpp_set_fx(uint32_t fxType, float x, float y, float bpm, bool freeze, bool active) {
    artss::dsp::gFxProcessor.configure(static_cast<artss::dsp::FxType>(fxType), x, y, bpm, freeze, active);
}

void artss_cpp_process_master_block(float* left, float* right, uint32_t frameCount, float autoGainDb) {
    if (!left || !right || frameCount == 0u) return;
    artss::dsp::gFxProcessor.processBlock(left, right, frameCount);
    artss::dsp::gMasterLimiter.processBlock(left, right, frameCount, autoGainDb);
}

double artss_cpp_compute_phase_error(double beatPosA, double beatPosB) {
    const double fracA = beatPosA - std::floor(beatPosA);
    const double fracB = beatPosB - std::floor(beatPosB);
    double diff = fracA - fracB;
    if (diff > 0.5) diff -= 1.0;
    if (diff < -0.5) diff += 1.0;
    return diff;
}

float artss_cpp_master_ceiling_linear(void) {
    return artss::dsp::kMasterCeilingLinear;
}

}
