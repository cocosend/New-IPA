#ifndef ARTSS_CORE_BRIDGE_V4_H
#define ARTSS_CORE_BRIDGE_V4_H

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

void artss_v4_init_engine(float sampleRate);
void artss_v4_trigger_transition(uint32_t transitionKind);
void artss_v4_set_fx(uint32_t fxMode, float x, float y, float bpm, bool freeze, bool hold, bool active);
void artss_v4_process_master(float * _Nonnull left, float * _Nonnull right, uint32_t frameCount, float autoGainDb);
float artss_v4_compute_autogain_db(const float * _Nonnull left, const float * _Nonnull right, uint32_t frameCount);
double artss_v4_phase_error(double beatPosA, double beatPosB);
double artss_v4_quantize_beat(double beatPos, double quantizeBeats);
double artss_v4_step_jog_240hz(double currentAngle, double angularVelocity, double dtSeconds, bool isPlaying, bool isBraking, double brakeDur);
float artss_v4_master_ceiling(void);

#ifdef __cplusplus
}
#endif

#endif
