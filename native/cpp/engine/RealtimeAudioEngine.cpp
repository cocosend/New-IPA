#include "RealtimeAudioEngine.hpp"
#include <algorithm>
#include <cmath>

namespace artss::engine {

void RealtimeAudioEngine::prepare(double sampleRate, std::size_t maxBlockSize) noexcept {
  sampleRate_ = std::max(8000.0, sampleRate);
  maxBlockSize_ = std::max<std::size_t>(32, maxBlockSize);

  for (auto& d : decks_) {
    d.strip.prepare(sampleRate_);
    d.vuPeak = 0.0f;
  }
  fxRack_.prepare(sampleRate_);
  master_.prepare(sampleRate_);
  master_.setParameters(0.0f, 1.0f, 0.0f, -1.0f, -0.1f, true);
  sampler_.prepare(sampleRate_);
  cmdQueue_.clear();
  processedFrames_.store(0, std::memory_order_relaxed);
}

void RealtimeAudioEngine::attachDeckBuffer(uint8_t deckIndex,
                                           const float* left,
                                           const float* right,
                                           std::size_t numFrames,
                                           float baseBpm) noexcept {
  if (deckIndex > 1) return;
  auto& d = decks_[deckIndex];
  d.left = left;
  d.right = right ? right : left;
  d.length = numFrames;
  d.playhead = 0.0;
  d.baseBpm = std::clamp(baseBpm, 60.0f, 200.0f);
}

bool RealtimeAudioEngine::enqueueCommand(const EngineCommand& cmd) noexcept {
  return cmdQueue_.push(cmd);
}

void RealtimeAudioEngine::triggerSample(sampler::SampleBufferView sample,
                                        float velocity,
                                        double pitchRatio,
                                        bool loop,
                                        bool reverse,
                                        uint8_t chokeGroup) noexcept {
  sampler_.trigger(sample, velocity, pitchRatio, loop, reverse, chokeGroup);
}

void RealtimeAudioEngine::drainCommands() noexcept {
  EngineCommand cmd{};
  while (cmdQueue_.pop(cmd)) {
    applyCommand(cmd);
  }
}

void RealtimeAudioEngine::applyCommand(const EngineCommand& cmd) noexcept {
  const uint8_t idx = (cmd.deckIndex <= 1) ? cmd.deckIndex : 0;
  auto& d = decks_[idx];

  switch (cmd.type) {
    case CommandType::SetDeckPlay:
      d.isPlaying = (cmd.a > 0.5f);
      break;
    case CommandType::SetDeckVolume:
      d.volume = std::clamp(cmd.a, 0.0f, 1.25f);
      break;
    case CommandType::SetDeckPitch:
      d.pitchPercent = std::clamp(cmd.a, -16.0f, 16.0f);
      break;
    case CommandType::SetDeckEq: {
      const bool kL = (cmd.flags & 1u) != 0;
      const bool kM = (cmd.flags & 2u) != 0;
      const bool kH = (cmd.flags & 4u) != 0;
      d.strip.updateEq(cmd.a, cmd.b, cmd.c, kL, kM, kH);
      break;
    }
    case CommandType::SetDeckFilter:
      d.strip.updateColorFilter(cmd.a);
      break;
    case CommandType::SetCrossfader:
      crossfader_ = std::clamp(cmd.a, 0.0f, 1.0f);
      break;
    case CommandType::SetFx: {
      const auto fxType = static_cast<effects::FxType>(cmd.flags);
      const float masterBpm = decks_[0].baseBpm * (1.0f + decks_[0].pitchPercent * 0.01f);
      fxRack_.setFx(fxType, cmd.a, cmd.b, masterBpm);
      break;
    }
    case CommandType::SetMasterDynamics: {
      const bool limiterOn = (cmd.flags & 1u) != 0;
      master_.setParameters(cmd.a, cmd.b, cmd.c, -1.0f, -0.1f, limiterOn);
      break;
    }
    case CommandType::SyncDecks: {
      const uint8_t srcIdx = (idx == 0) ? 1 : 0;
      const float targetBpm = decks_[srcIdx].baseBpm * (1.0f + decks_[srcIdx].pitchPercent * 0.01f);
      if (d.baseBpm > 1.0f) {
        d.pitchPercent = std::clamp(((targetBpm / d.baseBpm) - 1.0f) * 100.0f, -16.0f, 16.0f);
      }
      break;
    }
    case CommandType::StartAiAutoMix: {
      // a = durationSec, b = targetBpm, c = bassSwapPoint, flags = AutoMixStyle
      const uint8_t tgtIdx = (idx == 0) ? 1 : 0;
      const float startBpm = decks_[idx].baseBpm * (1.0f + decks_[idx].pitchPercent * 0.01f);
      const float targetBpm = cmd.b > 60.0f ? cmd.b : decks_[tgtIdx].baseBpm;
      const float swapPt = (cmd.c >= 0.35f && cmd.c <= 0.65f) ? cmd.c : 0.5f;
      decks_[idx].isPlaying = true;
      decks_[tgtIdx].isPlaying = true;
      aiAutoMix_.start(
          idx,
          static_cast<dsp::AutoMixStyle>(cmd.flags & 3u),
          crossfader_,
          startBpm,
          targetBpm,
          std::max(1.0f, cmd.a),
          swapPt,
          0.25f);
      break;
    }
  }
}

void RealtimeAudioEngine::processBlock(float* outLeft, float* outRight, std::size_t numFrames) noexcept {
  if (!outLeft || !outRight || numFrames == 0) return;

  drainCommands();

  // Advance realtime AI AutoMix envelope per audio block (zero heap alloc, zero locks)
  if (aiAutoMix_.isActive()) {
    const float blockSec = static_cast<float>(numFrames) / static_cast<float>(sampleRate_);
    const auto gains = aiAutoMix_.advance(blockSec);
    crossfader_ = gains.crossfader;
    const uint8_t src = aiAutoMix_.sourceDeck();
    const uint8_t tgt = aiAutoMix_.targetDeck();
    decks_[src].strip.updateEq(gains.outBassDb, gains.outMidDb, 0.0f, false, false, false);
    decks_[tgt].strip.updateEq(gains.inBassDb, gains.inBassDb < -11.5f ? 0.0f : gains.inMidDb, 0.0f, false, false, false);
    decks_[src].strip.updateColorFilter(gains.outFilterPos);
    decks_[tgt].strip.updateColorFilter(gains.inFilterPos);
    for (auto& d : decks_) {
      if (d.baseBpm > 1.0f) {
        d.pitchPercent = std::clamp(((gains.currentBpm / d.baseBpm) - 1.0f) * 100.0f, -16.0f, 16.0f);
      }
    }
  }

  // Equal-power crossfader law (constant loudness across center mix)
  const float xfAngle = crossfader_ * static_cast<float>(dsp::kPi * 0.5);
  const float xfGainA = std::cos(xfAngle);
  const float xfGainB = std::sin(xfAngle);

  float blockPeakA = 0.0f;
  float blockPeakB = 0.0f;

  for (std::size_t i = 0; i < numFrames; ++i) {
    float mixL = 0.0f;
    float mixR = 0.0f;

    for (std::size_t dIdx = 0; dIdx < 2; ++dIdx) {
      auto& d = decks_[dIdx];
      float sL = 0.0f;
      float sR = 0.0f;

      if (d.isPlaying && d.left && d.length >= 2) {
        const std::size_t idx0 = static_cast<std::size_t>(
            std::clamp(d.playhead, 0.0, static_cast<double>(d.length - 2)));
        const std::size_t idx1 = idx0 + 1;
        const float frac = static_cast<float>(d.playhead - static_cast<double>(idx0));

        sL = d.left[idx0] + frac * (d.left[idx1] - d.left[idx0]);
        sR = d.right[idx0] + frac * (d.right[idx1] - d.right[idx0]);

        const double rate = std::max(0.25, 1.0 + static_cast<double>(d.pitchPercent) * 0.01);
        d.playhead += rate;
        if (d.playhead >= static_cast<double>(d.length - 1)) {
          d.playhead = 0.0; // seamless loop wrap
        }
      }

      d.strip.processStereo(sL, sR);
      const float gain = d.volume * ((dIdx == 0) ? xfGainA : xfGainB);
      sL *= gain;
      sR *= gain;

      const float pk = std::max(std::fabs(sL), std::fabs(sR));
      if (dIdx == 0) blockPeakA = std::max(blockPeakA, pk);
      else blockPeakB = std::max(blockPeakB, pk);

      mixL += sL;
      mixR += sR;
    }

    // Sum 8-voice polyphonic sampler directly into pre-FX bus
    sampler_.processStereo(mixL, mixR);

    // Master DJ Effects Rack + Brickwall Master Dynamics
    fxRack_.processStereo(mixL, mixR);
    master_.processStereo(mixL, mixR);

    outLeft[i] = mixL;
    outRight[i] = mixR;
  }

  decks_[0].vuPeak = blockPeakA;
  decks_[1].vuPeak = blockPeakB;
  telPlayheadA_.store(static_cast<float>(decks_[0].playhead / sampleRate_), std::memory_order_relaxed);
  telPlayheadB_.store(static_cast<float>(decks_[1].playhead / sampleRate_), std::memory_order_relaxed);
  telVuA_.store(blockPeakA, std::memory_order_relaxed);
  telVuB_.store(blockPeakB, std::memory_order_relaxed);
  telCrossfader_.store(crossfader_, std::memory_order_relaxed);
  telAiMixActive_.store(aiAutoMix_.isActive(), std::memory_order_relaxed);
  processedFrames_.fetch_add(numFrames, std::memory_order_relaxed);
}

EngineTelemetry RealtimeAudioEngine::readTelemetry() const noexcept {
  EngineTelemetry tel{};
  for (std::size_t i = 0; i < 2; ++i) {
    const auto& d = decks_[i];
    const float sec = (i == 0) ? telPlayheadA_.load(std::memory_order_relaxed)
                               : telPlayheadB_.load(std::memory_order_relaxed);
    const float effBpm = d.baseBpm * (1.0f + d.pitchPercent * 0.01f);
    const float beatsPerSec = effBpm / 60.0f;
    tel.decks[i].playheadSec = sec;
    tel.decks[i].bpm = effBpm;
    tel.decks[i].beatPhase = std::fmod(sec * beatsPerSec, 1.0f);
    tel.decks[i].vuPeak = (i == 0) ? telVuA_.load(std::memory_order_relaxed)
                                   : telVuB_.load(std::memory_order_relaxed);
    tel.decks[i].isPlaying = d.isPlaying;
  }
  tel.master = master_.readMeters();
  tel.crossfader = telCrossfader_.load(std::memory_order_relaxed);
  tel.aiMixActive = telAiMixActive_.load(std::memory_order_relaxed);
  tel.processedFrames = processedFrames_.load(std::memory_order_relaxed);
  return tel;
}

} // namespace artss::engine
