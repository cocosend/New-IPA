#include "ArtssFxRackV4.hpp"
#include <algorithm>
#include <cmath>

namespace artss::v4::fx {

namespace {
inline float clampf(float v, float lo, float hi) noexcept {
    return v < lo ? lo : (v > hi ? hi : v);
}
inline float sanitizef(float v) noexcept {
    return std::isfinite(v) ? v : 0.0f;
}
} // namespace

void FxRackProcessorV4::init(float sampleRate) noexcept {
    sampleRate_ = sampleRate > 8000.0f ? sampleRate : 48000.0f;
    bufL_.fill(0.0f);
    bufR_.fill(0.0f);
    apL_.fill(0.0f);
    apR_.fill(0.0f);
    wetSmoothed_ = 0.0f;
    lfoPhase_ = 0.0f;
    gatePhase_ = 0.0f;
    writeIdx_ = 0u;
    rollIdx_ = 0u;
}

void FxRackProcessorV4::setParams(FxModeV4 mode, float x, float y, float bpm, bool freeze, bool hold, bool active) noexcept {
    mode_ = mode;
    x_ = clampf(sanitizef(x), 0.0f, 1.0f);
    y_ = clampf(sanitizef(y), 0.0f, 1.0f);
    bpm_ = clampf(sanitizef(bpm), 40.0f, 220.0f);
    freeze_ = freeze;
    hold_ = hold;
    active_ = active;
}

void FxRackProcessorV4::process(float* left, float* right, uint32_t frameCount) noexcept {
    if (!left || !right || frameCount == 0u) return;
    const float targetWet = (active_ || hold_) ? clampf(0.15f + 0.85f * y_, 0.0f, 1.0f) : 0.0f;
    const float beatSamples = (60.0f / bpm_) * sampleRate_;
    const float div = x_ < 0.33f ? 0.25f : (x_ < 0.66f ? 0.5f : 0.75f);
    const uint32_t dSamples = static_cast<uint32_t>(clampf(beatSamples * div, 64.0f, static_cast<float>(kMaxFxDelaySamplesV4 - 2u)));

    for (uint32_t i = 0; i < frameCount; ++i) {
        wetSmoothed_ += (targetWet - wetSmoothed_) * 0.008f;
        const float inL = sanitizef(left[i]);
        const float inR = sanitizef(right[i]);
        float fxL = inL;
        float fxR = inR;

        switch (mode_) {
            case FxModeV4::DubTapeEcho: {
                const uint32_t r = (writeIdx_ + kMaxFxDelaySamplesV4 - dSamples) % kMaxFxDelaySamplesV4;
                const float tapL = bufL_[r];
                const float tapR = bufR_[r];
                const float fb = freeze_ ? 0.96f : (0.30f + 0.52f * x_);
                bufL_[writeIdx_] = std::tanh((freeze_ ? 0.0f : inL) + tapR * fb);
                bufR_[writeIdx_] = std::tanh((freeze_ ? 0.0f : inR) + tapL * fb);
                fxL = tapL;
                fxR = tapR;
                break;
            }
            case FxModeV4::WashOutReverb: {
                const uint32_t r1 = (writeIdx_ + kMaxFxDelaySamplesV4 - 1613u) % kMaxFxDelaySamplesV4;
                const uint32_t r2 = (writeIdx_ + kMaxFxDelaySamplesV4 - 2417u) % kMaxFxDelaySamplesV4;
                const float fb = freeze_ ? 0.95f : (0.58f + 0.28f * x_);
                const float vL = 0.5f * (bufL_[r1] + bufR_[r2]);
                const float vR = 0.5f * (bufR_[r1] + bufL_[r2]);
                bufL_[writeIdx_] = (freeze_ ? 0.0f : inL * 0.5f) + vL * fb;
                bufR_[writeIdx_] = (freeze_ ? 0.0f : inR * 0.5f) + vR * fb;
                fxL = vL;
                fxR = vR;
                break;
            }
            case FxModeV4::JetFlanger: {
                lfoPhase_ += (0.25f + 1.5f * x_) / sampleRate_;
                if (lfoPhase_ >= 1.0f) lfoPhase_ -= 1.0f;
                const float lfo = 0.5f + 0.5f * std::sin(6.2831853f * lfoPhase_);
                const uint32_t flD = static_cast<uint32_t>(20.0f + lfo * (60.0f + 180.0f * x_));
                const uint32_t r = (writeIdx_ + kMaxFxDelaySamplesV4 - flD) % kMaxFxDelaySamplesV4;
                bufL_[writeIdx_] = inL + bufL_[r] * 0.48f;
                bufR_[writeIdx_] = inR + bufR_[r] * 0.48f;
                fxL = 0.5f * (inL + bufL_[r]);
                fxR = 0.5f * (inR + bufR_[r]);
                break;
            }
            case FxModeV4::StereoPhaser: {
                lfoPhase_ += (0.35f + 2.2f * x_) / sampleRate_;
                if (lfoPhase_ >= 1.0f) lfoPhase_ -= 1.0f;
                const float c = -0.62f + 0.42f * std::sin(6.2831853f * lfoPhase_);
                float sL = inL, sR = inR;
                for (int k = 0; k < 4; ++k) {
                    const float yL = c * sL + apL_[k];
                    apL_[k] = sL - c * yL;
                    sL = yL;
                    const float yR = c * sR + apR_[k];
                    apR_[k] = sR - c * yR;
                    sR = yR;
                }
                fxL = 0.5f * (inL + sL);
                fxR = 0.5f * (inR + sR);
                break;
            }
            case FxModeV4::Bitcrusher: {
                const uint32_t holdN = 1u + static_cast<uint32_t>(x_ * 14.0f);
                if (crushCount_ % holdN == 0u) {
                    const float levels = 4.0f + (1.0f - x_) * 60.0f;
                    holdL_ = std::round(inL * levels) / levels;
                    holdR_ = std::round(inR * levels) / levels;
                }
                ++crushCount_;
                fxL = holdL_;
                fxR = holdR_;
                break;
            }
            case FxModeV4::RhythmicGate: {
                gatePhase_ += (bpm_ / 60.0f) * 4.0f / sampleRate_;
                if (gatePhase_ >= 1.0f) gatePhase_ -= 1.0f;
                const float env = gatePhase_ < (0.25f + 0.55f * x_) ? 1.0f : 0.06f;
                fxL = inL * env;
                fxR = inR * env;
                break;
            }
            case FxModeV4::SlipRoll: {
                const uint32_t rollLen = std::max(512u, dSamples / 2u);
                const uint32_t r = rollIdx_ % rollLen;
                if (!active_ && !hold_) {
                    bufL_[r] = inL;
                    bufR_[r] = inR;
                }
                fxL = bufL_[r];
                fxR = bufR_[r];
                ++rollIdx_;
                break;
            }
            case FxModeV4::VinylBrakeMacro:
            case FxModeV4::Bypass:
            default:
                break;
        }

        writeIdx_ = (writeIdx_ + 1u) % kMaxFxDelaySamplesV4;
        left[i] = inL * (1.0f - wetSmoothed_) + fxL * wetSmoothed_;
        right[i] = inR * (1.0f - wetSmoothed_) + fxR * wetSmoothed_;
    }
}

} // namespace artss::v4::fx
