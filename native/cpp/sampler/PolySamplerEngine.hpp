#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>

namespace artss::sampler {

struct SampleBufferView {
  const float* left{nullptr};
  const float* right{nullptr};
  std::size_t length{0};
};

struct SamplerVoice {
  bool active{false};
  bool loop{false};
  bool reverse{false};
  uint8_t chokeGroup{0};
  SampleBufferView sample{};
  double playhead{0.0};
  double pitchRatio{1.0};
  float velocity{1.0f};
  float env{0.0f};
  bool releasing{false};
  float attackStep{0.02f};
  float releaseStep{0.002f};
};

/**
 * 8-Voice Polyphonic Realtime Sampler Engine:
 * - One-shot & Loop playback
 * - Linear-interpolated pitch shift
 * - Reverse playback
 * - Choke groups & voice stealing
 * - Zero dynamic allocations in processStereo()
 */
class PolySamplerEngine {
public:
  static constexpr std::size_t kMaxVoices = 8;

  void prepare(double sampleRate) noexcept {
    sampleRate_ = std::max(8000.0, sampleRate);
    for (auto& v : voices_) v.active = false;
  }

  void trigger(SampleBufferView sample,
               float velocity = 0.9f,
               double pitchRatio = 1.0,
               bool loop = false,
               bool reverse = false,
               uint8_t chokeGroup = 0) noexcept {
    if (!sample.left || sample.length < 2) return;

    // Enforce choke group (e.g. closed hat cuts open hat)
    if (chokeGroup > 0) {
      for (auto& v : voices_) {
        if (v.active && v.chokeGroup == chokeGroup) {
          v.releasing = true;
        }
      }
    }

    // Find free voice or steal quietest voice
    SamplerVoice* slot = nullptr;
    float lowestEnv = 999.0f;
    for (auto& v : voices_) {
      if (!v.active) {
        slot = &v;
        break;
      }
      if (v.env < lowestEnv) {
        lowestEnv = v.env;
        slot = &v;
      }
    }
    if (!slot) return;

    slot->active = true;
    slot->loop = loop;
    slot->reverse = reverse;
    slot->chokeGroup = chokeGroup;
    slot->sample = sample;
    slot->playhead = reverse ? static_cast<double>(sample.length - 1) : 0.0;
    slot->pitchRatio = std::clamp(pitchRatio, 0.25, 4.0);
    slot->velocity = std::clamp(velocity, 0.0f, 1.5f);
    slot->env = 0.0f;
    slot->releasing = false;
    slot->attackStep = static_cast<float>(1.0 / std::max(16.0, 0.003 * sampleRate_));
    slot->releaseStep = static_cast<float>(1.0 / std::max(64.0, 0.025 * sampleRate_));
  }

  void stopAll() noexcept {
    for (auto& v : voices_) {
      if (v.active) v.releasing = true;
    }
  }

  std::size_t activeVoiceCount() const noexcept {
    std::size_t count = 0;
    for (const auto& v : voices_) {
      if (v.active) ++count;
    }
    return count;
  }

  void processStereo(float& mixL, float& mixR) noexcept {
    for (auto& v : voices_) {
      if (!v.active || !v.sample.left || v.sample.length < 2) continue;

      if (v.releasing) {
        v.env -= v.releaseStep;
        if (v.env <= 0.0f) {
          v.active = false;
          continue;
        }
      } else {
        v.env = std::min(1.0f, v.env + v.attackStep);
      }

      const std::size_t idx0 = static_cast<std::size_t>(
          std::clamp(v.playhead, 0.0, static_cast<double>(v.sample.length - 2)));
      const std::size_t idx1 = idx0 + 1;
      const float frac = static_cast<float>(v.playhead - static_cast<double>(idx0));

      const float sL = v.sample.left[idx0] + frac * (v.sample.left[idx1] - v.sample.left[idx0]);
      const float* rPtr = v.sample.right ? v.sample.right : v.sample.left;
      const float sR = rPtr[idx0] + frac * (rPtr[idx1] - rPtr[idx0]);

      const float gain = v.env * v.velocity;
      mixL += sL * gain;
      mixR += sR * gain;

      if (v.reverse) {
        v.playhead -= v.pitchRatio;
        if (v.playhead <= 0.0) {
          if (v.loop) v.playhead = static_cast<double>(v.sample.length - 1);
          else v.active = false;
        }
      } else {
        v.playhead += v.pitchRatio;
        if (v.playhead >= static_cast<double>(v.sample.length - 1)) {
          if (v.loop) v.playhead = 0.0;
          else v.active = false;
        }
      }
    }
  }

private:
  double sampleRate_{48000.0};
  std::array<SamplerVoice, kMaxVoices> voices_{};
};

} // namespace artss::sampler
