#pragma once

#include "LockFreeRingBuffer.hpp"
#include "../dsp/AiAutoMixDsp.hpp"
#include "../dsp/BiquadFilter.hpp"
#include "../dsp/MasterDynamics.hpp"
#include "../effects/DjEffectsRack.hpp"
#include "../sampler/PolySamplerEngine.hpp"
#include <array>
#include <atomic>
#include <cstddef>
#include <cstdint>

namespace artss::engine {

enum class CommandType : uint8_t {
  SetDeckPlay = 1,
  SetDeckVolume = 2,
  SetDeckPitch = 3,
  SetDeckEq = 4,
  SetDeckFilter = 5,
  SetCrossfader = 6,
  SetFx = 7,
  SetMasterDynamics = 8,
  SyncDecks = 9,
  StartAiAutoMix = 10,
};

struct EngineCommand {
  CommandType type{CommandType::SetDeckPlay};
  uint8_t deckIndex{0}; // 0 = A, 1 = B
  float a{0.0f};
  float b{0.0f};
  float c{0.0f};
  uint8_t flags{0};
};

struct DeckTelemetry {
  float playheadSec{0.0f};
  float bpm{125.0f};
  float beatPhase{0.0f};
  float vuPeak{0.0f};
  bool isPlaying{false};
};

struct EngineTelemetry {
  DeckTelemetry decks[2]{};
  dsp::MasterMeterSnapshot master{};
  float crossfader{0.5f};
  bool aiMixActive{false};
  uint64_t processedFrames{0};
};

/**
 * ARTSS DJ CREATOR — Realtime-Safe C++20 Audio Engine.
 * Designed for Apple Core Audio / AVAudioEngine and Emscripten WebAssembly.
 * Strict guarantees inside processBlock():
 * - Zero heap allocations
 * - Zero mutex locks
 * - Zero file I/O or logging
 * - Denormal suppression on all IIR filters
 */
class RealtimeAudioEngine {
public:
  RealtimeAudioEngine() noexcept = default;

  void prepare(double sampleRate, std::size_t maxBlockSize) noexcept;

  // Non-realtime thread: attach pre-decoded stereo PCM buffers
  void attachDeckBuffer(uint8_t deckIndex,
                        const float* left,
                        const float* right,
                        std::size_t numFrames,
                        float baseBpm) noexcept;

  // Lock-free UI -> Audio command dispatch
  bool enqueueCommand(const EngineCommand& cmd) noexcept;

  // Trigger a one-shot/loop voice directly on the embedded 8-voice sampler
  void triggerSample(sampler::SampleBufferView sample,
                     float velocity = 0.9f,
                     double pitchRatio = 1.0,
                     bool loop = false,
                     bool reverse = false,
                     uint8_t chokeGroup = 0) noexcept;

  // Strictly realtime-safe audio callback entry point
  void processBlock(float* outLeft, float* outRight, std::size_t numFrames) noexcept;

  // Lock-free Audio -> UI telemetry snapshot
  EngineTelemetry readTelemetry() const noexcept;

  double sampleRate() const noexcept { return sampleRate_; }
  std::size_t maxBlockSize() const noexcept { return maxBlockSize_; }

private:
  struct DeckSlot {
    const float* left{nullptr};
    const float* right{nullptr};
    std::size_t length{0};
    double playhead{0.0};
    float baseBpm{125.0f};
    float pitchPercent{0.0f};
    float volume{0.85f};
    bool isPlaying{false};
    float vuPeak{0.0f};
    dsp::DjChannelStrip strip{};
  };

  void drainCommands() noexcept;
  void applyCommand(const EngineCommand& cmd) noexcept;

  double sampleRate_{48000.0};
  std::size_t maxBlockSize_{512};
  float crossfader_{0.5f};

  std::array<DeckSlot, 2> decks_{};
  effects::DjEffectsRack fxRack_{};
  dsp::MasterDynamics master_{};
  dsp::AiAutoMixDsp aiAutoMix_{};
  sampler::PolySamplerEngine sampler_{};

  LockFreeRingBuffer<EngineCommand, 256> cmdQueue_{};
  std::atomic<uint64_t> processedFrames_{0};
  std::atomic<float> telPlayheadA_{0.0f};
  std::atomic<float> telPlayheadB_{0.0f};
  std::atomic<float> telVuA_{0.0f};
  std::atomic<float> telVuB_{0.0f};
  std::atomic<float> telCrossfader_{0.5f};
  std::atomic<bool> telAiMixActive_{false};
};

} // namespace artss::engine
