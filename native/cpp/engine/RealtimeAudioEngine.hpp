#pragma once

#include "LockFreeRingBuffer.hpp"
#include "../dsp/AiAutoMixDsp.hpp"
#include "../dsp/BiquadFilter.hpp"
#include "../dsp/MasterDynamics.hpp"
#include "../effects/DjEffectsRack.hpp"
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
  SetDeckLoop = 11,
  ScaleDeckLoop = 12,
  SeekDeck = 13,
  TriggerHotCue = 14,
  SwapBass = 15,
};

struct EngineCommand {
  CommandType type{CommandType::SetDeckPlay};
  uint8_t deckIndex{0};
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
  float loopBeats{0.0f};
  bool isPlaying{false};
  bool loopActive{false};
};

struct EngineTelemetry {
  DeckTelemetry decks[2]{};
  dsp::MasterMeterSnapshot master{};
  float crossfader{0.5f};
  bool aiMixActive{false};
  uint64_t processedFrames{0};
};

class RealtimeAudioEngine {
public:
  RealtimeAudioEngine() noexcept = default;

  void prepare(double sampleRate, std::size_t maxBlockSize) noexcept;

  void attachDeckBuffer(uint8_t deckIndex,
                        const float* left,
                        const float* right,
                        std::size_t numFrames,
                        float baseBpm) noexcept;

  bool enqueueCommand(const EngineCommand& cmd) noexcept;

  void processBlock(float* outLeft, float* outRight, std::size_t numFrames) noexcept;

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
    float volume{0.92f};
    bool isPlaying{false};
    float vuPeak{0.0f};

    bool loopActive{false};
    float loopBeats{0.0f};
    double loopStartFrame{0.0};
    double loopEndFrame{0.0};

    std::array<double, 4> hotCues{-1.0, -1.0, -1.0, -1.0};

    float eqLowDb{0.0f};
    float eqMidDb{0.0f};
    float eqHighDb{0.0f};
    bool killLow{false};
    bool killMid{false};
    bool killHigh{false};

    dsp::DjChannelStrip strip{};
  };

  void drainCommands() noexcept;
  void applyCommand(const EngineCommand& cmd) noexcept;
  double beatsToFrames(const DeckSlot& d, float beats) const noexcept;

  double sampleRate_{48000.0};
  std::size_t maxBlockSize_{512};
  float crossfader_{0.5f};

  std::array<DeckSlot, 2> decks_{};
  effects::DjEffectsRack fxRack_{};
  dsp::MasterDynamics master_{};
  dsp::AiAutoMixDsp aiAutoMix_{};

  LockFreeRingBuffer<EngineCommand, 256> cmdQueue_{};
  std::atomic<uint64_t> processedFrames_{0};
  std::atomic<float> telPlayheadA_{0.0f};
  std::atomic<float> telPlayheadB_{0.0f};
  std::atomic<float> telVuA_{0.0f};
  std::atomic<float> telVuB_{0.0f};
  std::atomic<float> telLoopBeatsA_{0.0f};
  std::atomic<float> telLoopBeatsB_{0.0f};
  std::atomic<float> telCrossfader_{0.5f};
  std::atomic<bool> telAiMixActive_{false};
};

} // namespace artss::engine
