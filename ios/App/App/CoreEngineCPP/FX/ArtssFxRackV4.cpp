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
    rollWetSmoothed_ = 0.0f;
    lfoPhase_ = 0.0f;
    gatePhase_ = 0.0f;
    writeIdx_ = 0u;
    rollIdx_ = 0u;
    lpL_ = lpR_ = bpL_ = bpR_ = 0.0f;
    stemLowL_ = stemLowR_ = stemMidLpL_ = stemMidLpR_ = stemPrevL_ = stemPrevR_ = 0.0f;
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

void FxRackProcessorV4::setRollParams(float rollBeats, bool slipMode, bool hold, bool active) noexcept {
    rollBeats_ = clampf(sanitizef(rollBeats), 0.03125f, 4.0f);
    rollSlip_ = slipMode;
    rollHold_ = hold;
    rollActive_ = active;
}

void FxRackProcessorV4::setStemParams(float drums, float harmonic, float vocals, bool stemzPlus) noexcept {
    stemDrums_ = clampf(sanitizef(drums), 0.0f, 1.5f);
    stemHarmonic_ = clampf(sanitizef(harmonic), 0.0f, 1.5f);
    stemVocals_ = clampf(sanitizef(vocals), 0.0f, 1.5f);
    stemzPlus_ = stemzPlus;
}

void FxRackProcessorV4::releaseAll() noexcept {
    active_ = false;
    hold_ = false;
    freeze_ = false;
    rollActive_ = false;
    rollHold_ = false;
}

void FxRackProcessorV4::process(float* left, float* right, uint32_t frameCount) noexcept {
    if (!left || !right || frameCount == 0u) return;
    const float targetWet = (active_ || hold_) ? clampf(0.15f + 0.85f * y_, 0.0f, 1.0f) : 0.0f;
    const float targetRollWet = (rollActive_ || rollHold_) ? 1.0f : 0.0f;
    const float beatSamples = (60.0f / bpm_) * sampleRate_;
    const float div = x_ < 0.33f ? 0.25f : (x_ < 0.66f ? 0.5f : 0.75f);
    const uint32_t dSamples = static_cast<uint32_t>(clampf(beatSamples * div, 64.0f, static_cast<float>(kMaxFxDelaySamplesV4 - 2u)));
    const uint32_t rollLen = static_cast<uint32_t>(clampf(beatSamples * rollBeats_, 128.0f, static_cast<float>(kMaxFxDelaySamplesV4 - 2u)));
    const bool stemsActive = (std::abs(stemDrums_ - 1.0f) > 0.005f) ||
                             (std::abs(stemHarmonic_ - 1.0f) > 0.005f) ||
                             (std::abs(stemVocals_ - 1.0f) > 0.005f);

    for (uint32_t i = 0; i < frameCount; ++i) {
        wetSmoothed_ += (targetWet - wetSmoothed_) * 0.008f;
        rollWetSmoothed_ += (targetRollWet - rollWetSmoothed_) * 0.010f;
        float inL = sanitizef(left[i]);
        float inR = sanitizef(right[i]);

        // Stemz / Stemz+ real-time separation (Drums, Harmonic, Vocals)
        if (stemsActive) {
            stemLowL_ += 0.032f * (inL - stemLowL_);
            stemLowR_ += 0.032f * (inR - stemLowR_);
            const float mid = 0.5f * (inL + inR);
            const float side = 0.5f * (inL - inR);
            stemMidLpL_ += 0.18f * (mid - stemMidLpL_);
            const float vocalBand = stemMidLpL_ - 0.5f * (stemLowL_ + stemLowR_);
            const float transientL = inL - stemPrevL_;
            const float transientR = inR - stemPrevR_;
            stemPrevL_ = inL;
            stemPrevR_ = inR;

            const float drumsL = stemLowL_ + transientL * (stemzPlus_ ? 0.55f : 0.35f);
            const float drumsR = stemLowR_ + transientR * (stemzPlus_ ? 0.55f : 0.35f);
            const float harmL = (inL - stemLowL_ - vocalBand * 0.65f) + side * (stemzPlus_ ? 0.35f : 0.15f);
            const float harmR = (inR - stemLowR_ - vocalBand * 0.65f) - side * (stemzPlus_ ? 0.35f : 0.15f);

            inL = drumsL * stemDrums_ + harmL * stemHarmonic_ + vocalBand * stemVocals_;
            inR = drumsR * stemDrums_ + harmR * stemHarmonic_ + vocalBand * stemVocals_;
        }

        float fxL = inL;
        float fxR = inR;

        switch (mode_) {
            case FxModeV4::DubTapeEcho:
            case FxModeV4::DubDelay: {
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
            case FxModeV4::SpiralPitchEcho: {
                const uint32_t modDelay = static_cast<uint32_t>(clampf(static_cast<float>(dSamples) * (0.6f + 0.4f * x_), 128.0f, static_cast<float>(kMaxFxDelaySamplesV4 - 2u)));
                const uint32_t r = (writeIdx_ + kMaxFxDelaySamplesV4 - modDelay) % kMaxFxDelaySamplesV4;
                const float tapL = bufL_[r];
                const float tapR = bufR_[r];
                bufL_[writeIdx_] = std::tanh(inL + tapR * 0.62f);
                bufR_[writeIdx_] = std::tanh(inR + tapL * 0.62f);
                fxL = 0.65f * tapL + 0.35f * inL;
                fxR = 0.65f * tapR + 0.35f * inR;
                break;
            }
            case FxModeV4::WashOutReverb:
            case FxModeV4::HallShimmer: {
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
            case FxModeV4::JetFlanger:
            case FxModeV4::ChorusDoubler: {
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
            case FxModeV4::DualResonantFilter:
            case FxModeV4::SweepFilter: {
                const float cutoff = clampf(0.04f + x_ * 0.65f, 0.02f, 0.85f);
                lpL_ += cutoff * (inL - lpL_);
                lpR_ += cutoff * (inR - lpR_);
                fxL = x_ < 0.5f ? lpL_ : (inL - lpL_);
                fxR = x_ < 0.5f ? lpR_ : (inR - lpR_);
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
            case FxModeV4::NoiseRiserSweep: {
                noiseRng_ = noiseRng_ * 1664525u + 1013904223u;
                const float n = (static_cast<float>(noiseRng_ & 0xFFFFu) / 32767.5f) - 1.0f;
                lpL_ += (0.04f + 0.45f * x_) * (n - lpL_);
                fxL = inL + lpL_ * (0.25f * y_);
                fxR = inR + lpL_ * (0.25f * y_);
                break;
            }
            case FxModeV4::PitchShifter: {
                lfoPhase_ += (1.0f + 6.0f * x_) / sampleRate_;
                if (lfoPhase_ >= 1.0f) lfoPhase_ -= 1.0f;
                const uint32_t pd = static_cast<uint32_t>(64.0f + lfoPhase_ * 420.0f);
                const uint32_t r = (writeIdx_ + kMaxFxDelaySamplesV4 - pd) % kMaxFxDelaySamplesV4;
                bufL_[writeIdx_] = inL;
                bufR_[writeIdx_] = inR;
                fxL = bufL_[r];
                fxR = bufR_[r];
                break;
            }
            case FxModeV4::SlipRoll: {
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
            case FxModeV4::Backspin:
            case FxModeV4::Bypass:
            default:
                break;
        }

        float mixedL = inL * (1.0f - wetSmoothed_) + fxL * wetSmoothed_;
        float mixedR = inR * (1.0f - wetSmoothed_) + fxR * wetSmoothed_;

        // Independent Beat Roll / Slip Roll overlay (1/32 .. 4 beats) with Hands-Free Hold
        if (rollWetSmoothed_ > 0.001f || rollActive_ || rollHold_) {
            const uint32_t rSlot = rollIdx_ % rollLen;
            if (!rollActive_ && !rollHold_) {
                bufL_[rSlot] = mixedL;
                bufR_[rSlot] = mixedR;
            }
            const float rL = bufL_[rSlot];
            const float rR = bufR_[rSlot];
            mixedL = mixedL * (1.0f - rollWetSmoothed_) + rL * rollWetSmoothed_;
            mixedR = mixedR * (1.0f - rollWetSmoothed_) + rR * rollWetSmoothed_;
            ++rollIdx_;
        }

        writeIdx_ = (writeIdx_ + 1u) % kMaxFxDelaySamplesV4;
        left[i] = mixedL;
        right[i] = mixedR;
    }
}

} // namespace artss::v4::fx
