#include "../dsp/WavDecoder.hpp"
#include "../engine/RealtimeAudioEngine.hpp"
#include <cassert>
#include <cmath>
#include <cstring>
#include <iostream>
#include <vector>

using namespace artss::engine;
using namespace artss::dsp;
using namespace artss::effects;

static std::vector<uint8_t> buildTestWav16Stereo(uint32_t sampleRate, std::size_t frames) {
  const uint32_t dataSize = static_cast<uint32_t>(frames * 4);
  const uint32_t riffSize = 36 + dataSize;
  std::vector<uint8_t> wav(44 + dataSize, 0);
  auto putBe = [&](std::size_t off, const char* s) { std::memcpy(&wav[off], s, 4); };
  auto putLe16 = [&](std::size_t off, uint16_t v) {
    wav[off] = static_cast<uint8_t>(v & 0xFF);
    wav[off + 1] = static_cast<uint8_t>((v >> 8) & 0xFF);
  };
  auto putLe32 = [&](std::size_t off, uint32_t v) {
    wav[off] = static_cast<uint8_t>(v & 0xFF);
    wav[off + 1] = static_cast<uint8_t>((v >> 8) & 0xFF);
    wav[off + 2] = static_cast<uint8_t>((v >> 16) & 0xFF);
    wav[off + 3] = static_cast<uint8_t>((v >> 24) & 0xFF);
  };
  putBe(0, "RIFF");
  putLe32(4, riffSize);
  putBe(8, "WAVE");
  putBe(12, "fmt ");
  putLe32(16, 16);
  putLe16(20, 1);
  putLe16(22, 2);
  putLe32(24, sampleRate);
  putLe32(28, sampleRate * 4);
  putLe16(32, 4);
  putLe16(34, 16);
  putBe(36, "data");
  putLe32(40, dataSize);
  for (std::size_t i = 0; i < frames; ++i) {
    const double s = std::sin(2.0 * kPi * 440.0 * static_cast<double>(i) / static_cast<double>(sampleRate));
    const auto q = static_cast<int16_t>(s * 16384.0);
    putLe16(44 + i * 4, static_cast<uint16_t>(q));
    putLe16(44 + i * 4 + 2, static_cast<uint16_t>(-q));
  }
  return wav;
}

int main() {
  constexpr double kSampleRate = 48000.0;
  constexpr std::size_t kBlock = 128;

  {
    LockFreeRingBuffer<int, 8> q;
    for (int i = 1; i <= 7; ++i) assert(q.push(i));
    assert(!q.push(99));
    for (int i = 1; i <= 7; ++i) {
      int out = 0;
      assert(q.pop(out));
      assert(out == i);
    }
    int dummy = 0;
    assert(!q.pop(dummy));
  }

  {
    const auto wavBytes = buildTestWav16Stereo(48000, 1024);
    const auto decoded = WavDecoder::decode(wavBytes.data(), wavBytes.size());
    assert(decoded.valid);
    assert(decoded.sampleRate == 48000);
    assert(decoded.sourceChannels == 2);
    assert(decoded.bitsPerSample == 16);
    assert(decoded.left.size() == 1024 && decoded.right.size() == 1024);
    assert(std::fabs(decoded.left[10] + decoded.right[10]) < 1e-4f);
  }

  {
    DjChannelStrip strip;
    strip.prepare(kSampleRate);
    strip.updateEq(0.0f, 0.0f, 0.0f, true, true, true);
    float l = 0.8f, r = -0.8f;
    strip.processStereo(l, r);
    assert(l == 0.0f && r == 0.0f);
    assert(flushDenormal(1e-30f) == 0.0f);
  }

  {
    RealtimeAudioEngine engine;
    engine.prepare(kSampleRate, kBlock);

    std::vector<float> hotBuf(48000 * 4);
    for (std::size_t i = 0; i < hotBuf.size(); ++i) {
      hotBuf[i] = 1.6f * std::sin(2.0 * kPi * 220.0 * static_cast<double>(i) / kSampleRate);
    }
    engine.attachDeckBuffer(0, hotBuf.data(), hotBuf.data(), hotBuf.size(), 128.0f);
    engine.attachDeckBuffer(1, hotBuf.data(), hotBuf.data(), hotBuf.size(), 124.0f);

    assert(engine.enqueueCommand({CommandType::SetDeckPlay, 0, 1.0f}));
    assert(engine.enqueueCommand({CommandType::SetDeckVolume, 0, 1.0f}));
    assert(engine.enqueueCommand({CommandType::SetCrossfader, 0, 0.0f}));
    assert(engine.enqueueCommand({CommandType::SyncDecks, 1}));
    assert(engine.enqueueCommand({CommandType::SetDeckLoop, 0, 1.0f}));
    assert(engine.enqueueCommand({CommandType::ScaleDeckLoop, 0, 0.5f}));
    assert(engine.enqueueCommand({CommandType::TriggerHotCue, 0, 0.0f, 0.0f, 0.0f, 0}));
    assert(engine.enqueueCommand({CommandType::SwapBass, 0}));
    assert(engine.enqueueCommand({CommandType::SetFx, 0, 0.35f, 0.5f, 0.0f, static_cast<uint8_t>(FxType::Echo)}));

    std::vector<float> outL(kBlock, 0.0f);
    std::vector<float> outR(kBlock, 0.0f);
    float maxAbs = 0.0f;
    for (int blk = 0; blk < 400; ++blk) {
      engine.processBlock(outL.data(), outR.data(), kBlock);
      for (std::size_t i = 0; i < kBlock; ++i) {
        assert(std::isfinite(outL[i]) && std::isfinite(outR[i]));
        maxAbs = std::max(maxAbs, std::max(std::fabs(outL[i]), std::fabs(outR[i])));
      }
    }

    assert(maxAbs > 0.05f);
    assert(maxAbs <= 0.995f);

    const auto tel = engine.readTelemetry();
    assert(tel.processedFrames == 400 * kBlock);
    assert(std::fabs(tel.decks[1].bpm - 128.0f) < 0.01f);
    assert(tel.decks[0].isPlaying);
    assert(tel.decks[0].loopActive);
    assert(std::fabs(tel.decks[0].loopBeats - 0.5f) < 0.01f);
    assert(tel.decks[0].playheadSec < 0.35f);

    AiAutoMixDsp autoMix;
    autoMix.start(0, AutoMixStyle::BassSwap, 0.25f, 124.0f, 128.0f, 4.0f, 0.5f, 0.3f);
    float prevXf = 0.25f;
    for (int step = 0; step < 40; ++step) {
      const auto g = autoMix.advance(0.1f);
      assert(g.crossfader >= prevXf - 1e-5f);
      assert(g.bassEnergySum <= 1.001f);
      prevXf = g.crossfader;
    }
    assert(!autoMix.isActive());
    assert(std::fabs(prevXf - 1.0f) < 0.01f);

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

  std::cout << "[ARTSS C++20 DSP] All DJ mixing core, WAV decoder, loop engine & AI AutoMix tests PASSED.\n";
  return 0;
}
