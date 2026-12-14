#pragma once

#include "../dsp/BiquadFilter.hpp"
#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>

namespace artss::effects {

enum class FxType : uint8_t {
  None = 0,
  Echo = 1,
  Flanger = 2,
  Phaser = 3,
  Bitcrusher = 4,
};

/**
 * Realtime-safe DJ Effects Rack (zero heap allocations in audio callback):
 * - Tempo-synced Stereo Ping-Pong Echo (fixed 2s ring buffer)
 * - BBD Stereo Flanger
 * - 4-Stage All-Pass Phaser
 * - Bitcrusher + Sample-Rate Decimator
 */
class DjEffectsRack {
public:
  static constexpr std::size_t kMaxDelaySamples = 96000; // 2s @ 48kHz

  void prepare(double sampleRate) noexcept {
    sampleRate_ = std::max(8000.0, sampleRate);
    delayL_.fill(0.0f);
    delayR_.fill(0.0f);
    writeIdx_ = 0;
    lfoPhase_ = 0.0;
    apL_.fill(0.0f);
    apR_.fill(0.0f);
    crushHoldL_ = crushHoldR_ = 0.0f;
    crushCounter_ = 0;
  }

  void setFx(FxType type, float wet01, float paramX01, float bpm) noexcept {
    type_ = type;
    targetWet_ = (type == FxType::None) ? 0.0f : std::clamp(wet01, 0.0f, 1.0f);
    paramX_ = std::clamp(paramX01, 0.0f, 1.0f);
    bpm_ = std::clamp(bpm, 60.0f, 200.0f);
  }

  void processStereo(float& l, float& r) noexcept {
    // Click-free wet smoothing
    wetSmoothed_ += (targetWet_ - wetSmoothed_) * 0.005f;
    if (wetSmoothed_ < 1e-4f && type_ == FxType::None) {
      return;
    }

    const float dryL = l;
    const float dryR = r;
    float fxL = dryL;
    float fxR = dryR;

    switch (type_) {
      case FxType::Echo: {
        // Tempo-synced 3/4 beat dotted delay (classic DJ club echo)
        const double beatSec = 60.0 / static_cast<double>(bpm_);
        const double delaySec = beatSec * (0.25 + paramX_ * 0.75);
        const std::size_t delaySamp = std::clamp<std::size_t>(
            static_cast<std::size_t>(delaySec * sampleRate_), 64, kMaxDelaySamples - 2);
        const std::size_t readIdx = (writeIdx_ + kMaxDelaySamples - delaySamp) % kMaxDelaySamples;
        const float tapL = delayL_[readIdx];
        const float tapR = delayR_[readIdx];
        const float fb = 0.48f;
        delayL_[writeIdx_] = dsp::flushDenormal(dryL + tapR * fb);
        delayR_[writeIdx_] = dsp::flushDenormal(dryR + tapL * fb);
        writeIdx_ = (writeIdx_ + 1) % kMaxDelaySamples;
        fxL = dryL + tapL * 0.85f;
        fxR = dryR + tapR * 0.85f;
        break;
      }

      case FxType::Flanger: {
        const double rateHz = 0.15 + paramX_ * 2.2;
        lfoPhase_ += (2.0 * dsp::kPi * rateHz) / sampleRate_;
        if (lfoPhase_ > 2.0 * dsp::kPi) lfoPhase_ -= 2.0 * dsp::kPi;
        const double lfo = 0.5 + 0.5 * std::sin(lfoPhase_);
        const std::size_t delaySamp = std::clamp<std::size_t>(
            static_cast<std::size_t>((0.0008 + lfo * 0.0065) * sampleRate_), 8, kMaxDelaySamples - 2);
        const std::size_t readIdx = (writeIdx_ + kMaxDelaySamples - delaySamp) % kMaxDelaySamples;
        const float tapL = delayL_[readIdx];
        const float tapR = delayR_[readIdx];
        delayL_[writeIdx_] = dsp::flushDenormal(dryL + tapL * 0.55f);
        delayR_[writeIdx_] = dsp::flushDenormal(dryR + tapR * 0.55f);
        writeIdx_ = (writeIdx_ + 1) % kMaxDelaySamples;
        fxL = 0.65f * dryL + 0.65f * tapL;
        fxR = 0.65f * dryR + 0.65f * tapR;
        break;
      }

      case FxType::Phaser: {
        const double rateHz = 0.2 + paramX_ * 3.0;
        lfoPhase_ += (2.0 * dsp::kPi * rateHz) / sampleRate_;
        if (lfoPhase_ > 2.0 * dsp::kPi) lfoPhase_ -= 2.0 * dsp::kPi;
        const float a = static_cast<float>(0.25 + 0.55 * (0.5 + 0.5 * std::sin(lfoPhase_)));
        float sL = dryL;
        float sR = dryR;
        for (int i = 0; i < 4; ++i) {
          const float yL = -a * sL + apL_[i];
          apL_[i] = dsp::flushDenormal(sL + a * yL);
          sL = yL;
          const float yR = -a * sR + apR_[i];
          apR_[i] = dsp::flushDenormal(sR + a * yR);
          sR = yR;
        }
        fxL = 0.6f * dryL + 0.6f * sL;
        fxR = 0.6f * dryR + 0.6f * sR;
        break;
      }

      case FxType::Bitcrusher: {
        const int decim = 1 + static_cast<int>(paramX_ * 14.0f);
        const float steps = std::pow(2.0f, 10.0f - paramX_ * 6.5f);
        if (++crushCounter_ >= decim) {
          crushCounter_ = 0;
          crushHoldL_ = std::round(dryL * steps) / steps;
          crushHoldR_ = std::round(dryR * steps) / steps;
        }
        fxL = crushHoldL_;
        fxR = crushHoldR_;
        break;
      }

      case FxType::None:
      default:
        break;
    }

    l = dryL * (1.0f - wetSmoothed_) + fxL * wetSmoothed_;
    r = dryR * (1.0f - wetSmoothed_) + fxR * wetSmoothed_;
  }

private:
  double sampleRate_{48000.0};
  FxType type_{FxType::None};
  float targetWet_{0.0f};
  float wetSmoothed_{0.0f};
  float paramX_{0.5f};
  float bpm_{125.0f};

  std::array<float, kMaxDelaySamples> delayL_{};
  std::array<float, kMaxDelaySamples> delayR_{};
  std::size_t writeIdx_{0};
  double lfoPhase_{0.0};
  std::array<float, 4> apL_{};
  std::array<float, 4> apR_{};
  float crushHoldL_{0.0f}, crushHoldR_{0.0f};
  int crushCounter_{0};
};

} // namespace artss::effects
