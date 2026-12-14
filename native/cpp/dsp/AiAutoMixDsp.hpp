#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>

namespace artss::dsp {

constexpr double kAutoMixPi = 3.14159265358979323846;

enum class AutoMixStyle : uint8_t {
  BassSwap = 0,
  FilterSweep = 1,
  EchoOut = 2,
  Cut = 3,
};

struct AutoMixFrameGains {
  float crossfader{0.5f};
  float outBassDb{0.0f};
  float inBassDb{0.0f};
  float outMidDb{0.0f};
  float inMidDb{0.0f};
  float outFilterPos{0.5f};
  float inFilterPos{0.5f};
  float currentBpm{124.0f};
  float bassEnergySum{1.0f};
};

/**
 * ARTSS DJ CREATOR — Realtime-Safe C++20 AI AutoMix DSP Trajectory Engine.
 * Computes click-free cosine crossfade curves, anti-clash complementary sub-bass
 * handovers (energy sum strictly <= 1.0), gentle vocal pocket dipping, and smooth
 * BPM tempo glide without allocations or locks on the audio thread.
 */
class AiAutoMixDsp {
public:
  void start(uint8_t sourceDeck,
             AutoMixStyle style,
             float startCrossfader,
             float startBpm,
             float targetBpm,
             float durationSec,
             float bassSwapPoint = 0.5f,
             float filterArc = 0.25f) noexcept {
    sourceDeck_ = sourceDeck & 1u;
    style_ = style;
    startXf_ = std::clamp(startCrossfader, 0.0f, 1.0f);
    targetXf_ = sourceDeck_ == 0 ? 1.0f : 0.0f;
    startBpm_ = std::clamp(startBpm, 60.0f, 200.0f);
    targetBpm_ = std::clamp(targetBpm, 60.0f, 200.0f);
    durationSec_ = std::max(0.5, static_cast<double>(durationSec));
    bassSwapPoint_ = std::clamp(bassSwapPoint, 0.35f, 0.65f);
    filterArc_ = std::clamp(filterArc, 0.0f, 1.0f);
    elapsedSec_ = 0.0;
    progress_ = 0.0f;
    active_ = true;
  }

  void cancel() noexcept { active_ = false; }

  bool isActive() const noexcept { return active_; }
  float progress() const noexcept { return progress_; }
  uint8_t sourceDeck() const noexcept { return sourceDeck_; }
  uint8_t targetDeck() const noexcept { return static_cast<uint8_t>(1u - sourceDeck_); }

  AutoMixFrameGains advance(float deltaSec) noexcept {
    AutoMixFrameGains out{};
    if (!active_) {
      out.crossfader = targetXf_;
      out.currentBpm = targetBpm_;
      return out;
    }

    elapsedSec_ += std::max(0.0, static_cast<double>(deltaSec));
    const double rawProg = elapsedSec_ / durationSec_;
    progress_ = static_cast<float>(std::min(1.0, rawProg));
    const float p = progress_;
    const float smooth = 0.5f - 0.5f * static_cast<float>(std::cos(kAutoMixPi * p));
    const float curve = (style_ == AutoMixStyle::Cut) ? (p >= 0.5f ? 1.0f : 0.0f) : smooth;

    out.crossfader = std::clamp(startXf_ + (targetXf_ - startXf_) * curve, 0.0f, 1.0f);
    out.currentBpm = startBpm_ + (targetBpm_ - startBpm_) * smooth;

    // Complementary anti-clash sub-bass handover centered at bassSwapPoint_
    constexpr float kWin = 0.14f;
    const float outBassEnv =
        (p < bassSwapPoint_ - kWin)
            ? 1.0f
            : (p < bassSwapPoint_ ? 1.0f - (p - (bassSwapPoint_ - kWin)) / kWin : 0.0f);
    const float inBassEnv =
        (p < bassSwapPoint_)
            ? 0.0f
            : (p < bassSwapPoint_ + kWin ? (p - bassSwapPoint_) / kWin : 1.0f);

    if (style_ == AutoMixStyle::BassSwap) {
      out.outBassDb = -12.0f * (1.0f - outBassEnv);
      out.inBassDb = -12.0f * (1.0f - inBassEnv);
      const float pocket = static_cast<float>(std::sin(kAutoMixPi * p));
      out.outMidDb = -2.4f * pocket * (p > bassSwapPoint_ - 0.05f ? 1.0f : 0.4f);
      out.inMidDb = -2.0f * pocket * (p < bassSwapPoint_ + 0.05f ? 1.0f : 0.35f);
      out.outFilterPos = 0.5f + p * 0.22f * filterArc_;
      out.inFilterPos = 0.5f;
    } else if (style_ == AutoMixStyle::FilterSweep) {
      out.outBassDb = -9.0f * p;
      out.inBassDb = -6.0f * (1.0f - p);
      out.outFilterPos = 0.5f + p * 0.34f;
      out.inFilterPos = 0.20f + p * 0.30f;
    } else if (style_ == AutoMixStyle::EchoOut) {
      out.outBassDb = -12.0f * std::min(1.0f, p * 1.4f);
      out.outFilterPos = 0.5f + p * 0.28f;
      out.inFilterPos = 0.5f;
    }

    // Verify bass energy conservation (strictly <= 1.0 because envelopes never overlap > 0)
    out.bassEnergySum = outBassEnv + inBassEnv;

    if (rawProg >= 1.0 - 1e-6) {
      progress_ = 1.0f;
      out.crossfader = targetXf_;
      out.currentBpm = targetBpm_;
      active_ = false;
    }
    return out;
  }

private:
  bool active_{false};
  uint8_t sourceDeck_{0};
  AutoMixStyle style_{AutoMixStyle::BassSwap};
  float startXf_{0.0f};
  float targetXf_{1.0f};
  float startBpm_{124.0f};
  float targetBpm_{124.0f};
  double durationSec_{16.0};
  double elapsedSec_{0.0};
  float bassSwapPoint_{0.5f};
  float filterArc_{0.25f};
  float progress_{0.0f};
};

} // namespace artss::dsp
