#import "ArtssCoreBridgeV4.h"
#include "../CoreEngineCPP/Audio/ArtssAudioEngineV4.hpp"
#include "../CoreEngineCPP/Phase/ArtssPhaseEngineV4.hpp"
#include "../CoreEngineCPP/Physics/ArtssPhysicsEngineV4.hpp"
#include "../CoreEngineCPP/FX/ArtssFxRackV4.hpp"

namespace {
artss::v4::audio::RealTimeAudioEngineV4 gAudioV4;
artss::v4::phase::PhaseEngineV4 gPhaseV4;
artss::v4::fx::FxRackProcessorV4 gFxV4;
}

extern "C" {

void artss_v4_init_engine(float sampleRate) {
    gAudioV4.init(sampleRate);
    gFxV4.init(sampleRate);
}

const char *artss_v4_engine_signature(void) {
    return "ARTSS_CPP20_CORE_ENGINE_V4";
}

void artss_v4_trigger_transition(uint32_t transitionKind) {
    gAudioV4.triggerTransitionRamp(static_cast<artss::v4::audio::TransitionKind>(transitionKind));
}

void artss_v4_set_fx(uint32_t fxMode, float x, float y, float bpm, bool freeze, bool hold, bool active) {
    gFxV4.setParams(static_cast<artss::v4::fx::FxModeV4>(fxMode), x, y, bpm, freeze, hold, active);
}

void artss_v4_set_roll(float rollBeats, bool slipMode, bool hold, bool active) {
    gFxV4.setRollParams(rollBeats, slipMode, hold, active);
}

void artss_v4_set_stems(float drums, float harmonic, float vocals, bool stemzPlus) {
    gFxV4.setStemParams(drums, harmonic, vocals, stemzPlus);
}

void artss_v4_release_all_fx(void) {
    gFxV4.releaseAll();
}

void artss_v4_process_master(float *left, float *right, uint32_t frameCount, float autoGainDb) {
    if (!left || !right || frameCount == 0u) return;
    gFxV4.process(left, right, frameCount);
    gAudioV4.processMasterChain(left, right, frameCount, autoGainDb);
}

void artss_v4_render_master_mix(
    const float *deckAL,
    const float *deckAR,
    float gainA,
    const float *deckBL,
    const float *deckBR,
    float gainB,
    float *outL,
    float *outR,
    uint32_t frameCount,
    float masterVolume,
    float autoGainDb
) {
    if (!outL || !outR || frameCount == 0u) return;
    const float clampedMaster = masterVolume < 0.0f ? 0.0f : (masterVolume > 1.5f ? 1.5f : masterVolume);
    gAudioV4.mixDecksVectorized(
        deckAL, deckAR, gainA * clampedMaster,
        deckBL, deckBR, gainB * clampedMaster,
        outL, outR, frameCount
    );
    gFxV4.process(outL, outR, frameCount);
    gAudioV4.processMasterChain(outL, outR, frameCount, autoGainDb);
}

float artss_v4_compute_autogain_db(const float *left, const float *right, uint32_t frameCount) {
    return gAudioV4.computeAutoGainDb(left, right, frameCount);
}

double artss_v4_phase_error(double beatPosA, double beatPosB) {
    return gPhaseV4.computePhaseError(beatPosA, beatPosB);
}

double artss_v4_quantize_beat(double beatPos, double quantizeBeats) {
    return gPhaseV4.quantizeToGrid(beatPos, quantizeBeats);
}

double artss_v4_step_jog_state(ArtssJogStateV4 *state, double dtSeconds) {
    if (!state) return 0.0;
    artss::v4::physics::JogStateV4 cppState;
    cppState.angleRad = state->angleRad;
    cppState.angularVelocity = state->angularVelocity;
    cppState.pitchDelta = state->pitchDelta;
    cppState.accumulator = state->accumulator;
    cppState.brakeDurationSec = state->brakeDurationSec;
    cppState.isPlaying = state->isPlaying;
    cppState.isScratching = state->isScratching;
    cppState.isBraking = state->isBraking;
    artss::v4::physics::stepJog240HzV4(cppState, dtSeconds);
    state->angleRad = cppState.angleRad;
    state->angularVelocity = cppState.angularVelocity;
    state->accumulator = cppState.accumulator;
    state->isBraking = cppState.isBraking;
    return artss::v4::physics::interpolateSubframeAngleV4(cppState);
}

double artss_v4_step_jog_240hz(double currentAngle, double angularVelocity, double dtSeconds, bool isPlaying, bool isBraking, double brakeDur) {
    ArtssJogStateV4 st{currentAngle, angularVelocity, 0.0, 0.0, brakeDur, isPlaying, false, isBraking};
    return artss_v4_step_jog_state(&st, dtSeconds);
}

float artss_v4_master_ceiling(void) {
    return artss::v4::audio::kMasterCeilingLinearV4;
}

uint32_t artss_v4_deck_state(uint32_t deckIndex) {
    return static_cast<uint32_t>(gAudioV4.deckFsm(deckIndex).state());
}

void artss_v4_deck_set_playing(uint32_t deckIndex, bool playing) {
    gAudioV4.deckFsm(deckIndex).setPlaying(playing);
    gAudioV4.triggerTransitionRamp(playing ? artss::v4::audio::TransitionKind::Play : artss::v4::audio::TransitionKind::Pause);
}

bool artss_v4_deck_set_loop(uint32_t deckIndex, float beats, double currentBeat) {
    auto& fsm = gAudioV4.deckFsm(deckIndex);
    if (fsm.isDropActive()) {
        (void)fsm.releaseDropAtomic(currentBeat);
        gFxV4.setRollParams(0.0f, false, false, false);
    }
    const bool ok = fsm.setLoop(beats, currentBeat);
    gAudioV4.triggerTransitionRamp(artss::v4::audio::TransitionKind::LoopToggle);
    return ok;
}

bool artss_v4_deck_trigger_drop_buildup(uint32_t deckIndex, double currentBeat, float rollBeats) {
    const bool ok = gAudioV4.deckFsm(deckIndex).triggerDropBuildup(currentBeat, rollBeats);
    gFxV4.setRollParams(rollBeats, true, true, true);
    gAudioV4.triggerTransitionRamp(artss::v4::audio::TransitionKind::FxToggle);
    return ok;
}

double artss_v4_deck_release_drop_atomic(uint32_t deckIndex, double currentBeat) {
    const double snappedBeat = gAudioV4.deckFsm(deckIndex).releaseDropAtomic(currentBeat);
    // Dry return on roll/input while allowing parallel delay/reverb tails to decay cleanly.
    gFxV4.setRollParams(0.0f, false, false, false);
    gAudioV4.triggerTransitionRamp(artss::v4::audio::TransitionKind::LoopToggle);
    return snappedBeat;
}

float artss_v4_deck_active_loop_beats(uint32_t deckIndex) {
    return gAudioV4.deckFsm(deckIndex).activeLoopBeats();
}

uint32_t artss_v4_deck_unlock_epoch(uint32_t deckIndex) {
    return gAudioV4.deckFsm(deckIndex).unlockEpoch();
}

}
