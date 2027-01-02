#ifndef ARTSS_CORE_BRIDGE_V4_H
#define ARTSS_CORE_BRIDGE_V4_H

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

void artss_v4_init_engine(float sampleRate);
const char * _Nonnull artss_v4_engine_signature(void);
void artss_v4_trigger_transition(uint32_t transitionKind);
void artss_v4_set_fx(uint32_t fxMode, float x, float y, float bpm, bool freeze, bool hold, bool active);
void artss_v4_set_roll(float rollBeats, bool slipMode, bool hold, bool active);
void artss_v4_set_stems(float drums, float harmonic, float vocals, bool stemzPlus);
void artss_v4_release_all_fx(void);
void artss_v4_process_master(float * _Nonnull left, float * _Nonnull right, uint32_t frameCount, float autoGainDb);
void artss_v4_render_master_mix(
    const float * _Nonnull deckAL,
    const float * _Nonnull deckAR,
    float gainA,
    const float * _Nonnull deckBL,
    const float * _Nonnull deckBR,
    float gainB,
    float * _Nonnull outL,
    float * _Nonnull outR,
    uint32_t frameCount,
    float masterVolume,
    float autoGainDb
);
float artss_v4_compute_autogain_db(const float * _Nonnull left, const float * _Nonnull right, uint32_t frameCount);
double artss_v4_phase_error(double beatPosA, double beatPosB);
double artss_v4_quantize_beat(double beatPos, double quantizeBeats);
typedef struct ArtssJogStateV4 {
    double angleRad;
    double angularVelocity;
    double pitchDelta;
    double accumulator;
    double brakeDurationSec;
    bool isPlaying;
    bool isScratching;
    bool isBraking;
} ArtssJogStateV4;

double artss_v4_step_jog_state(ArtssJogStateV4 * _Nonnull state, double dtSeconds);
double artss_v4_step_jog_240hz(double currentAngle, double angularVelocity, double dtSeconds, bool isPlaying, bool isBraking, double brakeDur);
float artss_v4_master_ceiling(void);
uint32_t artss_v4_deck_state(uint32_t deckIndex);
void artss_v4_deck_set_playing(uint32_t deckIndex, bool playing);
bool artss_v4_deck_set_loop(uint32_t deckIndex, float beats, double currentBeat);
bool artss_v4_deck_trigger_drop_buildup(uint32_t deckIndex, double currentBeat, float rollBeats);
double artss_v4_deck_release_drop_atomic(uint32_t deckIndex, double currentBeat);
float artss_v4_deck_active_loop_beats(uint32_t deckIndex);
uint32_t artss_v4_deck_unlock_epoch(uint32_t deckIndex);

#ifdef __cplusplus
}
#endif

#endif
