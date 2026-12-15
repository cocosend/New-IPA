#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>

namespace artss::dsp {

constexpr double kPi = 3.14159265358979323846;

inline float flushDenormal(float x) noexcept {
  return (std::fabs(x) < 1e-20f) ? 0.0f : x;
}

/**
 * Stereo Direct-Form II Transposed Biquad Filter.
 * Zero allocations, click-safe coefficient updates, denormal protection.
 */
class StereoBiquad {
public:
  void reset() noexcept {
    z1L_ = z2L_ = z1R_ = z2R_ = 0.0f;
  }

  void setBypass() noexcept {
    b0_ = 1.0f; b1_ = 0.0f; b2_ = 0.0f;
    a1_ = 0.0f; a2_ = 0.0f;
  }

  void setLowShelf(double sampleRate, double freqHz, double gainDb, double slope = 0.707) noexcept {
    const double a = std::pow(10.0, gainDb / 40.0);
    const double w0 = 2.0 * kPi * std::clamp(freqHz, 20.0, sampleRate * 0.45) / sampleRate;
    const double cosW0 = std::cos(w0);
    const double sinW0 = std::sin(w0);
    const double alpha = sinW0 / 2.0 * std::sqrt((a + 1.0 / a) * (1.0 / slope - 1.0) + 2.0);
    const double twoSqrtAAlpha = 2.0 * std::sqrt(a) * alpha;

    const double b0 = a * ((a + 1.0) - (a - 1.0) * cosW0 + twoSqrtAAlpha);
    const double b1 = 2.0 * a * ((a - 1.0) - (a + 1.0) * cosW0);
    const double b2 = a * ((a + 1.0) - (a - 1.0) * cosW0 - twoSqrtAAlpha);
    const double a0 = (a + 1.0) + (a - 1.0) * cosW0 + twoSqrtAAlpha;
    const double a1 = -2.0 * ((a - 1.0) + (a + 1.0) * cosW0);
    const double a2 = (a + 1.0) + (a - 1.0) * cosW0 - twoSqrtAAlpha;
    assignNormalized(b0, b1, b2, a0, a1, a2);
  }

  void setHighShelf(double sampleRate, double freqHz, double gainDb, double slope = 0.707) noexcept {
    const double a = std::pow(10.0, gainDb / 40.0);
    const double w0 = 2.0 * kPi * std::clamp(freqHz, 40.0, sampleRate * 0.45) / sampleRate;
    const double cosW0 = std::cos(w0);
    const double sinW0 = std::sin(w0);
    const double alpha = sinW0 / 2.0 * std::sqrt((a + 1.0 / a) * (1.0 / slope - 1.0) + 2.0);
    const double twoSqrtAAlpha = 2.0 * std::sqrt(a) * alpha;

    const double b0 = a * ((a + 1.0) + (a - 1.0) * cosW0 + twoSqrtAAlpha);
    const double b1 = -2.0 * a * ((a - 1.0) + (a + 1.0) * cosW0);
    const double b2 = a * ((a + 1.0) + (a - 1.0) * cosW0 - twoSqrtAAlpha);
    const double a0 = (a + 1.0) - (a - 1.0) * cosW0 + twoSqrtAAlpha;
    const double a1 = 2.0 * ((a - 1.0) - (a + 1.0) * cosW0);
    const double a2 = (a + 1.0) - (a - 1.0) * cosW0 - twoSqrtAAlpha;
    assignNormalized(b0, b1, b2, a0, a1, a2);
  }

  void setPeaking(double sampleRate, double freqHz, double q, double gainDb) noexcept {
    const double a = std::pow(10.0, gainDb / 40.0);
    const double w0 = 2.0 * kPi * std::clamp(freqHz, 30.0, sampleRate * 0.45) / sampleRate;
    const double cosW0 = std::cos(w0);
    const double alpha = std::sin(w0) / (2.0 * std::max(0.1, q));

    const double b0 = 1.0 + alpha * a;
    const double b1 = -2.0 * cosW0;
    const double b2 = 1.0 - alpha * a;
    const double a0 = 1.0 + alpha / a;
    const double a1 = -2.0 * cosW0;
    const double a2 = 1.0 - alpha / a;
    assignNormalized(b0, b1, b2, a0, a1, a2);
  }

  void setLowPass(double sampleRate, double freqHz, double q = 0.707) noexcept {
    const double w0 = 2.0 * kPi * std::clamp(freqHz, 25.0, sampleRate * 0.46) / sampleRate;
    const double cosW0 = std::cos(w0);
    const double alpha = std::sin(w0) / (2.0 * std::max(0.2, q));

    const double b0 = (1.0 - cosW0) * 0.5;
    const double b1 = 1.0 - cosW0;
    const double b2 = (1.0 - cosW0) * 0.5;
    const double a0 = 1.0 + alpha;
    const double a1 = -2.0 * cosW0;
    const double a2 = 1.0 - alpha;
    assignNormalized(b0, b1, b2, a0, a1, a2);
  }

  void setHighPass(double sampleRate, double freqHz, double q = 0.707) noexcept {
    const double w0 = 2.0 * kPi * std::clamp(freqHz, 20.0, sampleRate * 0.45) / sampleRate;
    const double cosW0 = std::cos(w0);
    const double alpha = std::sin(w0) / (2.0 * std::max(0.2, q));

    const double b0 = (1.0 + cosW0) * 0.5;
    const double b1 = -(1.0 + cosW0);
    const double b2 = (1.0 + cosW0) * 0.5;
    const double a0 = 1.0 + alpha;
    const double a1 = -2.0 * cosW0;
    const double a2 = 1.0 - alpha;
    assignNormalized(b0, b1, b2, a0, a1, a2);
  }

  void processStereo(float& l, float& r) noexcept {
    const float outL = b0_ * l + z1L_;
    z1L_ = flushDenormal(b1_ * l - a1_ * outL + z2L_);
    z2L_ = flushDenormal(b2_ * l - a2_ * outL);

    const float outR = b0_ * r + z1R_;
    z1R_ = flushDenormal(b1_ * r - a1_ * outR + z2R_);
    z2R_ = flushDenormal(b2_ * r - a2_ * outR);

    l = outL;
    r = outR;
  }

private:
  void assignNormalized(double b0, double b1, double b2, double a0, double a1, double a2) noexcept {
    const double invA0 = 1.0 / a0;
    b0_ = static_cast<float>(b0 * invA0);
    b1_ = static_cast<float>(b1 * invA0);
    b2_ = static_cast<float>(b2 * invA0);
    a1_ = static_cast<float>(a1 * invA0);
    a2_ = static_cast<float>(a2 * invA0);
  }

  float b0_{1.0f}, b1_{0.0f}, b2_{0.0f};
  float a1_{0.0f}, a2_{0.0f};
  float z1L_{0.0f}, z2L_{0.0f};
  float z1R_{0.0f}, z2R_{0.0f};
};

/**
 * 3-Band DJ Isolator EQ + Bipolar LPF/HPF Color Filter.
 */
class DjChannelStrip {
public:
  void prepare(double sampleRate) noexcept {
    sampleRate_ = sampleRate;
    low_.reset();
    mid_.reset();
    high_.reset();
    colorFilter_.reset();
    updateEq(0.0f, 0.0f, 0.0f, false, false, false);
    updateColorFilter(0.5f);
  }

  void updateEq(float lowDb, float midDb, float highDb,
                bool killLow, bool killMid, bool killHigh) noexcept {
    const double l = killLow ? -42.0 : std::clamp<double>(lowDb, -24.0, 12.0);
    const double m = killMid ? -42.0 : std::clamp<double>(midDb, -24.0, 12.0);
    const double h = killHigh ? -42.0 : std::clamp<double>(highDb, -24.0, 12.0);
    low_.setLowShelf(sampleRate_, 240.0, l, 0.72);
    mid_.setPeaking(sampleRate_, 1100.0, 0.9, m);
    high_.setHighShelf(sampleRate_, 4200.0, h, 0.72);
    fullKill_ = killLow && killMid && killHigh;
  }

  void updateColorFilter(float pos01) noexcept {
    const float p = std::clamp(pos01, 0.0f, 1.0f);
    if (std::fabs(p - 0.5f) < 0.015f) {
      colorFilter_.setBypass();
      return;
    }
    if (p < 0.5f) {
      const double norm = p / 0.5;
      const double hz = 70.0 * std::pow(240.0, norm);
      colorFilter_.setLowPass(sampleRate_, hz, 1.15);
    } else {
      const double norm = (p - 0.5) / 0.5;
      const double hz = 40.0 * std::pow(220.0, norm);
      colorFilter_.setHighPass(sampleRate_, hz, 1.15);
    }
  }

  void processStereo(float& l, float& r) noexcept {
    if (fullKill_) {
      l = 0.0f;
      r = 0.0f;
      return;
    }
    low_.processStereo(l, r);
    mid_.processStereo(l, r);
    high_.processStereo(l, r);
    colorFilter_.processStereo(l, r);
  }

private:
  double sampleRate_{48000.0};
  bool fullKill_{false};
  StereoBiquad low_;
  StereoBiquad mid_;
  StereoBiquad high_;
  StereoBiquad colorFilter_;
};

} // namespace artss::dsp
