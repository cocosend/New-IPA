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
    d.loopActive = false;
    d.loopBeats = 0.0f;
    d.loopStartFrame = 0.0;
    d.loopEndFrame = 0.0;
    d.hotCues = {-1.0, -1.0, -1.0, -1.0};
  }
  fxRack_.prepare(sampleRate_);
  master_.prepare(sampleRate_);
  master_.setParameters(0.0f, 1.0f, 0.0f, -1.0f, -0.1f, true);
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
  d.loopActive = false;
  d.loopBeats = 0.0f;
  d.loopStartFrame = 0.0;
  d.loopEndFrame = 0.0;
  d.hotCues = {-1.0, -1.0, -1.0, -1.0};
}

bool RealtimeAudioEngine::enqueueCommand(const EngineCommand& cmd) noexcept {
  return cmdQueue_.push(cmd);
}

double RealtimeAudioEngine::beatsToFrames(const DeckSlot& d, float beats) const noexcept {
  const double safeBpm = std::max(60.0, static_cast<double>(d.baseBpm));
  const double secPerBeat = 60.0 / safeBpm;
  return std::max(128.0, secPerBeat * static_cast<double>(beats) * sampleRate_);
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
      d.eqLowDb = std::clamp(cmd.a, -24.0f, 12.0f);
      d.eqMidDb = std::clamp(cmd.b, -24.0f, 12.0f);
      d.eqHighDb = std::clamp(cmd.c, -24.0f, 12.0f);
      d.killLow = (cmd.flags & 1u) != 0;
      d.killMid = (cmd.flags & 2u) != 0;
      d.killHigh = (cmd.flags & 4u) != 0;
      d.strip.updateEq(d.eqLowDb, d.eqMidDb, d.eqHighDb, d.killLow, d.killMid, d.killHigh);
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
    case CommandType::SetDeckLoop: {
      if (cmd.a <= 0.01f || d.length < 256) {
        d.loopActive = false;
        d.loopBeats = 0.0f;
        break;
      }
      const float beats = std::clamp(cmd.a, 0.125f, 32.0f);
      const double span = beatsToFrames(d, beats);
      const double maxLen = static_cast<double>(d.length - 2);
      const double start = std::clamp(d.playhead, 0.0, std::max(0.0, maxLen - 128.0));
      const double end = std::min(maxLen, start + span);
      d.loopBeats = beats;
      d.loopStartFrame = start;
      d.loopEndFrame = std::max(start + 128.0, end);
      d.loopActive = true;
      break;
    }
    case CommandType::ScaleDeckLoop: {
      if (!d.loopActive || d.length < 256) break;
      const float factor = (cmd.a > 1.0f) ? 2.0f : 0.5f;
      const float nextBeats = std::clamp(d.loopBeats * factor, 0.125f, 32.0f);
      const double span = beatsToFrames(d, nextBeats);
      const double maxLen = static_cast<double>(d.length - 2);
      d.loopBeats = nextBeats;
      d.loopEndFrame = std::clamp(d.loopStartFrame + span, d.loopStartFrame + 128.0, maxLen);
      if (d.playhead >= d.loopEndFrame) {
        d.playhead = d.loopStartFrame;
      }
      break;
    }
    case CommandType::SeekDeck: {
      if (d.length < 2) break;
      d.playhead = std::clamp(
          static_cast<double>(cmd.a) * sampleRate_,
          0.0,
          static_cast<double>(d.length - 2));
      break;
    }
    case CommandType::TriggerHotCue: {
      const std::size_t slot = static_cast<std::size_t>(cmd.flags & 3u);
      if (cmd.a > 0.5f) {
        d.hotCues[slot] = -1.0;
      } else if (d.hotCues[slot] < 0.0) {
        d.hotCues[slot] = d.playhead;
      } else if (d.length >= 2) {
        d.playhead = std::clamp(d.hotCues[slot], 0.0, static_cast<double>(d.length - 2));
        d.isPlaying = true;
      }
      break;
    }
    case CommandType::SwapBass: {
      auto& a = decks_[0];
      auto& b = decks_[1];
      const bool aHasBass = !a.killLow && a.eqLowDb >= b.eqLowDb;
      if (aHasBass) {
        a.eqLowDb = -18.0f;
        a.killLow = true;
        b.eqLowDb = 0.0f;
        b.killLow = false;
      } else {
        a.eqLowDb = 0.0f;
        a.killLow = false;
        b.eqLowDb = -18.0f;
        b.killLow = true;
      }
      a.strip.updateEq(a.eqLowDb, a.eqMidDb, a.eqHighDb, a.killLow, a.killMid, a.killHigh);
      b.strip.updateEq(b.eqLowDb, b.eqMidDb, b.eqHighDb, b.killLow, b.killMid, b.killHigh);
      break;
    }
  }
}

void RealtimeAudioEngine::processBlock(float* outLeft, float* outRight, std::size_t numFrames) noexcept {
  if (!outLeft || !outRight || numFrames == 0) return;

  drainCommands();

  if (aiAutoMix_.isActive()) {
    const float blockSec = static_cast<float>(numFrames) / static_cast<float>(sampleRate_);
    const auto gains = aiAutoMix_.advance(blockSec);
    crossfader_ = gains.crossfader;
    const uint8_t src = aiAutoMix_.sourceDeck();
    const uint8_t tgt = aiAutoMix_.targetDeck();
    decks_[src].eqLowDb = gains.outBassDb;
    decks_[src].eqMidDb = gains.outMidDb;
    decks_[src].killLow = false;
    decks_[tgt].eqLowDb = gains.inBassDb;
    decks_[tgt].eqMidDb = gains.inMidDb;
    decks_[tgt].killLow = false;
    decks_[src].strip.updateEq(gains.outBassDb, gains.outMidDb, decks_[src].eqHighDb, false, false, false);
    decks_[tgt].strip.updateEq(gains.inBassDb, gains.inMidDb, decks_[tgt].eqHighDb, false, false, false);
    decks_[src].strip.updateColorFilter(gains.outFilterPos);
    decks_[tgt].strip.updateColorFilter(gains.inFilterPos);
    for (auto& d : decks_) {
      if (d.baseBpm > 1.0f) {
        d.pitchPercent = std::clamp(((gains.currentBpm / d.baseBpm) - 1.0f) * 100.0f, -16.0f, 16.0f);
      }
    }
  }

  const float xfAngle = crossfader_ * static_cast<float>(dsp::kPi * 0.5);
  const float xfGainA = std::cos(xfAngle);
  const float xfGainB = std::sin(xfAngle);

  float blockPeakA = 0.0f;
  float blockPeakB = 0.0f;
  constexpr double kLoopXfadeFrames = 64.0;

  for (std::size_t i = 0; i < numFrames; ++i) {
    float mixL = 0.0f;
    float mixR = 0.0f;

    for (std::size_t dIdx = 0; dIdx < 2; ++dIdx) {
      auto& d = decks_[dIdx];
      float sL = 0.0f;
      float sR = 0.0f;

      if (d.isPlaying && d.left && d.length >= 2) {
        const double maxPos = static_cast<double>(d.length - 2);
        const double pos = std::clamp(d.playhead, 0.0, maxPos);
        const std::size_t idx0 = static_cast<std::size_t>(pos);
        const std::size_t idx1 = idx0 + 1;
        const float frac = static_cast<float>(pos - static_cast<double>(idx0));

        sL = d.left[idx0] + frac * (d.left[idx1] - d.left[idx0]);
        sR = d.right[idx0] + frac * (d.right[idx1] - d.right[idx0]);

        if (d.loopActive && d.loopEndFrame > d.loopStartFrame + kLoopXfadeFrames) {
          const double distToEnd = d.loopEndFrame - pos;
          if (distToEnd > 0.0 && distToEnd < kLoopXfadeFrames) {
            const double alpha = (kLoopXfadeFrames - distToEnd) / kLoopXfadeFrames;
            const double wrapPos = std::clamp(d.loopStartFrame + (kLoopXfadeFrames - distToEnd), 0.0, maxPos);
            const std::size_t w0 = static_cast<std::size_t>(wrapPos);
            const std::size_t w1 = w0 + 1;
            const float wFrac = static_cast<float>(wrapPos - static_cast<double>(w0));
            const float wL = d.left[w0] + wFrac * (d.left[w1] - d.left[w0]);
            const float wR = d.right[w0] + wFrac * (d.right[w1] - d.right[w0]);
            const float mixIn = 0.5f - 0.5f * std::cos(static_cast<float>(alpha * dsp::kPi));
            const float mixOut = 1.0f - mixIn;
            sL = sL * mixOut + wL * mixIn;
            sR = sR * mixOut + wR * mixIn;
          }
        }

        const double rate = std::max(0.25, 1.0 + static_cast<double>(d.pitchPercent) * 0.01);
        d.playhead += rate;

        if (d.loopActive && d.loopEndFrame > d.loopStartFrame + 16.0) {
          if (d.playhead >= d.loopEndFrame) {
            const double loopLen = d.loopEndFrame - d.loopStartFrame;
            d.playhead = d.loopStartFrame + std::fmod(d.playhead - d.loopStartFrame, loopLen);
          }
        } else if (d.playhead >= static_cast<double>(d.length - 1)) {
          d.playhead = 0.0;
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
  telLoopBeatsA_.store(decks_[0].loopActive ? decks_[0].loopBeats : 0.0f, std::memory_order_relaxed);
  telLoopBeatsB_.store(decks_[1].loopActive ? decks_[1].loopBeats : 0.0f, std::memory_order_relaxed);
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
    const float loopB = (i == 0) ? telLoopBeatsA_.load(std::memory_order_relaxed)
                                 : telLoopBeatsB_.load(std::memory_order_relaxed);
    const float effBpm = d.baseBpm * (1.0f + d.pitchPercent * 0.01f);
    const float beatsPerSec = effBpm / 60.0f;
    tel.decks[i].playheadSec = sec;
    tel.decks[i].bpm = effBpm;
    tel.decks[i].beatPhase = std::fmod(sec * beatsPerSec, 1.0f);
    tel.decks[i].vuPeak = (i == 0) ? telVuA_.load(std::memory_order_relaxed)
                                   : telVuB_.load(std::memory_order_relaxed);
    tel.decks[i].loopBeats = loopB;
    tel.decks[i].loopActive = loopB > 0.01f;
    tel.decks[i].isPlaying = d.isPlaying;
  }
  tel.master = master_.readMeters();
  tel.crossfader = telCrossfader_.load(std::memory_order_relaxed);
  tel.aiMixActive = telAiMixActive_.load(std::memory_order_relaxed);
  tel.processedFrames = processedFrames_.load(std::memory_order_relaxed);
  return tel;
}

} // namespace artss::engine
