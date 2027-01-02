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

void artss_v4_trigger_transition(uint32_t transitionKind) {
    gAudioV4.triggerTransitionRamp(static_cast<artss::v4::audio::TransitionKind>(transitionKind));
}

void artss_v4_set_fx(uint32_t fxMode, float x, float y, float bpm, bool freeze, bool hold, bool active) {
    gFxV4.setParams(static_cast<artss::v4::fx::FxModeV4>(fxMode), x, y, bpm, freeze, hold, active);
}

void artss_v4_process_master(float *left, float *right, uint32_t frameCount, float autoGainDb) {
    if (!left || !right || frameCount == 0u) return;
    gFxV4.process(left, right, frameCount);
    gAudioV4.processMasterChain(left, right, frameCount, autoGainDb);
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

double artss_v4_step_jog_240hz(double currentAngle, double angularVelocity, double dtSeconds, bool isPlaying, bool isBraking, double brakeDur) {
    artss::v4::physics::JogStateV4 st;
    st.angleRad = currentAngle;
    st.angularVelocity = angularVelocity;
    st.isPlaying = isPlaying;
    st.isBraking = isBraking;
    st.brakeDurationSec = brakeDur;
    artss::v4::physics::stepJog240HzV4(st, dtSeconds);
    return artss::v4::physics::interpolateSubframeAngleV4(st);
}

float artss_v4_master_ceiling(void) {
    return artss::v4::audio::kMasterCeilingLinearV4;
}

}
