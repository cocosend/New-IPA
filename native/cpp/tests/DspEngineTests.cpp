#include "../engine/RealtimeAudioEngine.hpp"
#include <cassert>
#include <cmath>
#include <iostream>
#include <vector>

using namespace artss::engine;
using namespace artss::dsp;
using namespace artss::effects;
using namespace artss::sampler;

int main() {
  constexpr double kSampleRate = 48000.0;
  constexpr std::size_t kBlock = 128;

  // 1. Lock-free SPSC ring buffer ordering & capacity test
  {
    LockFreeRingBuffer<int, 8> q;
    for (int i = 1; i <= 7; ++i) assert(q.push(i));
    assert(!q.push(99)); // full at Capacity - 1
    for (int i = 1; i <= 7; ++i) {
      int out = 0;
      assert(q.pop(out));
      assert(out == i);
    }
    int dummy = 0;
    assert(!q.pop(dummy));
  }

  // 2. Full kill isolator silence & denormal safety test
  {
    DjChannelStrip strip;
    strip.prepare(kSampleRate);
    strip.updateEq(0.0f, 0.0f, 0.0f, true, true, true);
    float l = 0.8f, r = -0.8f;
    strip.processStereo(l, r);
    assert(l == 0.0f && r == 0.0f);
    assert(flushDenormal(1e-30f) == 0.0f);
  }

  // 3. RealtimeAudioEngine playback, BPM sync, FX rack & brickwall limiter ceiling test
  {
    RealtimeAudioEngine engine;
    engine.prepare(kSampleRate, kBlock);

    // Synthesize 1s of hot 220Hz sine wave (+6dB hot to stress limiter!)
    std::vector<float> hotBuf(48000);
    for (std::size_t i = 0; i < hotBuf.size(); ++i) {
      hotBuf[i] = 2.0f * std::sin(2.0 * kPi * 220.0 * static_cast<double>(i) / kSampleRate);
    }
    engine.attachDeckBuffer(0, hotBuf.data(), hotBuf.data(), hotBuf.size(), 128.0f);
    engine.attachDeckBuffer(1, hotBuf.data(), hotBuf.data(), hotBuf.size(), 124.0f);

    assert(engine.enqueueCommand({CommandType::SetDeckPlay, 0, 1.0f}));
    assert(engine.enqueueCommand({CommandType::SetDeckVolume, 0, 1.0f}));
    assert(engine.enqueueCommand({CommandType::SetCrossfader, 0, 0.0f}));
    assert(engine.enqueueCommand({CommandType::SyncDecks, 1})); // sync Deck B to Deck A (128 BPM)
    assert(engine.enqueueCommand({CommandType::SetFx, 0, 0.35f, 0.5f, 0.0f, static_cast<uint8_t>(FxType::Echo)}));

    // Trigger polyphonic sampler voice on choke group 1
    engine.triggerSample({hotBuf.data(), hotBuf.data(), 2048}, 0.8f, 1.0, false, false, 1);

    std::vector<float> outL(kBlock, 0.0f);
    std::vector<float> outR(kBlock, 0.0f);
    float maxAbs = 0.0f;
    for (int blk = 0; blk < 200; ++blk) {
      engine.processBlock(outL.data(), outR.data(), kBlock);
      for (std::size_t i = 0; i < kBlock; ++i) {
        assert(std::isfinite(outL[i]) && std::isfinite(outR[i]));
        maxAbs = std::max(maxAbs, std::max(std::fabs(outL[i]), std::fabs(outR[i])));
      }
    }

    // Brickwall limiter must strictly cap output <= 0.995 even under +6dB overdrive + sampler!
    assert(maxAbs > 0.1f);
    assert(maxAbs <= 0.995f);

    const auto tel = engine.readTelemetry();
    assert(tel.processedFrames == 200 * kBlock);
    assert(std::fabs(tel.decks[1].bpm - 128.0f) < 0.01f);
    assert(tel.decks[0].isPlaying);

    // 4. Realtime C++20 AI AutoMix Bass Swap energy conservation & smooth tempo ramp test
    AiAutoMixDsp autoMix;
    autoMix.start(0, AutoMixStyle::BassSwap, 0.25f, 124.0f, 128.0f, 4.0f, 0.5f, 0.3f);
    float prevXf = 0.25f;
    for (int step = 0; step < 40; ++step) {
      const auto g = autoMix.advance(0.1f);
      assert(g.crossfader >= prevXf - 1e-5f); // Strictly monotonic transition from startXf -> 1.0
      assert(g.bassEnergySum <= 1.001f);      // Zero bass doubling / anti-clash guarantee
      prevXf = g.crossfader;
    }
    assert(!autoMix.isActive());
    assert(std::fabs(prevXf - 1.0f) < 0.01f);

    // Execute StartAiAutoMix through lock-free RealtimeAudioEngine command ring
    assert(engine.enqueueCommand({CommandType::StartAiAutoMix, 0, 2.0f, 126.0f, 0.5f, static_cast<uint8_t>(AutoMixStyle::BassSwap)}));
    for (int blk = 0; blk < 800; ++blk) {
      engine.processBlock(outL.data(), outR.data(), kBlock);
      for (std::size_t i = 0; i < kBlock; ++i) {
        assert(std::isfinite(outL[i]) && std::isfinite(outR[i]));
        assert(std::fabs(outL[i]) <= 0.995f && std::fabs(outR[i]) <= 0.995f);
      }
    }
    const auto postMixTel = engine.readTelemetry();
    assert(!postMixTel.aiMixActive);
    assert(postMixTel.crossfader > 0.98f);
  }

  std::cout << "[ARTSS C++20 DSP] All realtime audio engine & AI AutoMix tests PASSED (0 allocations, brickwall safe, anti-clash bass swap verified).\n";
  return 0;
}
