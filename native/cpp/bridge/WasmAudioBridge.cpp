#include "../engine/RealtimeAudioEngine.hpp"
#include <cstddef>
#include <cstdint>

namespace {
artss::engine::RealtimeAudioEngine gEngine;
}

extern "C" {

void artss_prepare(double sampleRate, uint32_t maxBlockSize) {
  gEngine.prepare(sampleRate, static_cast<std::size_t>(maxBlockSize));
}

void artss_set_deck_play(uint8_t deckIndex, uint8_t playing) {
  gEngine.enqueueCommand({artss::engine::CommandType::SetDeckPlay, deckIndex, playing ? 1.0f : 0.0f});
}

void artss_set_deck_volume(uint8_t deckIndex, float vol) {
  gEngine.enqueueCommand({artss::engine::CommandType::SetDeckVolume, deckIndex, vol});
}

void artss_set_deck_loop(uint8_t deckIndex, float beats) {
  gEngine.enqueueCommand({artss::engine::CommandType::SetDeckLoop, deckIndex, beats});
}

void artss_scale_deck_loop(uint8_t deckIndex, float factor) {
  gEngine.enqueueCommand({artss::engine::CommandType::ScaleDeckLoop, deckIndex, factor});
}

void artss_set_crossfader(float pos01) {
  gEngine.enqueueCommand({artss::engine::CommandType::SetCrossfader, 0, pos01});
}

void artss_swap_bass() {
  gEngine.enqueueCommand({artss::engine::CommandType::SwapBass, 0});
}

void artss_process_block(float* outL, float* outR, uint32_t numFrames) {
  gEngine.processBlock(outL, outR, static_cast<std::size_t>(numFrames));
}

float artss_get_master_peak() {
  const auto tel = gEngine.readTelemetry();
  return (tel.master.peakL > tel.master.peakR) ? tel.master.peakL : tel.master.peakR;
}

} // extern "C"
