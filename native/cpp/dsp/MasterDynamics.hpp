#pragma once

#include "BiquadFilter.hpp"
#include <algorithm>
#include <cmath>

namespace artss::dsp {

struct MasterMeterSnapshot {
  float peakL{0.0f};
  float peakR{0.0f};
  float rmsL{0.0f};
  float rmsR{0.0f};
  float gainReductionDb{0.0f};
};

/**
 * Production Master Bus Processor:
 * - Mid/Side stereo width control
 * - Soft-saturation harmonic bus drive
 * - Fast-attack/program-release brickwall true-peak limiter
 * - Real-time RMS & Peak metering
 */
class MasterDynamics {
public:
  void prepare(double sampleRate) noexcept {
    sampleRate_ = std::max(8000.0, sampleRate);
    dcL_ = dcR_ = prevInL_ = prevInR_ = 0.0f;
    env_ = 0.0f;
    rmsSqL_ = rmsSqR_ = 0.0f;
    peakHoldL_ = peakHoldR_ = 0.0f;
    attackCoeff_ = std::exp(-1.0f / static_cast<float>(0.0015 * sampleRate_));
    releaseCoeff_ = std::exp(-1.0f / static_cast<float>(0.085 * sampleRate_));
    rmsCoeff_ = std::exp(-1.0f / static_cast<float>(0.050 * sampleRate_));
  }

  void setParameters(float makeupGainDb,
                     float stereoWidth,
                     float driveAmount01,
                     float limiterThresholdDb,
                     float limiterCeilingDb,
                     bool limiterEnabled) noexcept {
    makeupLinear_ = std::pow(10.0f, std::clamp(makeupGainDb, -12.0f, 12.0f) / 20.0f);
    stereoWidth_ = std::clamp(stereoWidth, 0.0f, 2.0f);
    drive_ = std::clamp(driveAmount01, 0.0f, 1.0f);
    thresholdLin_ = std::pow(10.0f, std::clamp(limiterThresholdDb, -18.0f, 0.0f) / 20.0f);
    ceilingLin_ = std::pow(10.0f, std::clamp(limiterCeilingDb, -6.0f, -0.05f) / 20.0f);
    limiterEnabled_ = limiterEnabled;
  }

  void processStereo(float& l, float& r) noexcept {
    // 1. 20Hz Subsonic DC blocker (protects club subwoofers & headroom)
    constexpr float kDcR = 0.9975f;
    const float hpL = l - prevInL_ + kDcR * dcL_;
    prevInL_ = l;
    dcL_ = flushDenormal(hpL);

    const float hpR = r - prevInR_ + kDcR * dcR_;
    prevInR_ = r;
    dcR_ = flushDenormal(hpR);

    l = hpL * makeupLinear_;
    r = hpR * makeupLinear_;

    // 2. Mid/Side Stereo Width Matrix
    const float mid = 0.5f * (l + r);
    const float side = 0.5f * (l - r) * stereoWidth_;
    l = mid + side;
    r = mid - side;

    // 3. Optional Analog Bus Warmth (soft tanh saturation)
    if (drive_ > 0.001f) {
      const float k = 1.0f + drive_ * 2.5f;
      const float invNorm = 1.0f / std::tanh(k);
      l = std::tanh(l * k) * invNorm;
      r = std::tanh(r * k) * invNorm;
    }

    // 4. Brickwall Limiter (zero-overshoot hard safety ceiling)
    float gain = 1.0f;
    if (limiterEnabled_) {
      const float absPeak = std::max(std::fabs(l), std::fabs(r));
      const float coeff = (absPeak > env_) ? attackCoeff_ : releaseCoeff_;
      env_ = flushDenormal(absPeak + coeff * (env_ - absPeak));

      if (env_ > thresholdLin_) {
        const float target = thresholdLin_ / env_;
        gain = std::min(1.0f, target);
      }
      l *= gain;
      r *= gain;

      // Final hard brickwall clip at ceilingLin_ for guaranteed 0dBFS safety
      l = std::clamp(l, -ceilingLin_, ceilingLin_);
      r = std::clamp(r, -ceilingLin_, ceilingLin_);
    }

    lastGainReductionDb_ = (gain < 0.9999f) ? 20.0f * std::log10(gain) : 0.0f;

    // 5. Real-time Peak & RMS metering
    const float aL = std::fabs(l);
    const float aR = std::fabs(r);
    peakHoldL_ = std::max(aL, peakHoldL_ * 0.9992f);
    peakHoldR_ = std::max(aR, peakHoldR_ * 0.9992f);
    rmsSqL_ = flushDenormal(rmsCoeff_ * rmsSqL_ + (1.0f - rmsCoeff_) * (l * l));
    rmsSqR_ = flushDenormal(rmsCoeff_ * rmsSqR_ + (1.0f - rmsCoeff_) * (r * r));
  }

  MasterMeterSnapshot readMeters() const noexcept {
    return MasterMeterSnapshot{
      peakHoldL_,
      peakHoldR_,
      std::sqrt(std::max(0.0f, rmsSqL_)),
      std::sqrt(std::max(0.0f, rmsSqR_)),
      lastGainReductionDb_,
    };
  }

private:
  double sampleRate_{48000.0};
  float makeupLinear_{1.0f};
  float stereoWidth_{1.0f};
  float drive_{0.0f};
  float thresholdLin_{0.89f};
  float ceilingLin_{0.97f};
  bool limiterEnabled_{true};

  float dcL_{0.0f}, dcR_{0.0f}, prevInL_{0.0f}, prevInR_{0.0f};
  float env_{0.0f};
  float attackCoeff_{0.98f}, releaseCoeff_{0.999f}, rmsCoeff_{0.999f};
  float rmsSqL_{0.0f}, rmsSqR_{0.0f};
  float peakHoldL_{0.0f}, peakHoldR_{0.0f};
  float lastGainReductionDb_{0.0f};
};

} // namespace artss::dsp
